import { allowRuleScope } from '../../../../authorization/gate.js'
import type { AuthorizationGate } from '../../../../authorization/index.js'
import { dangerousFindingFor } from '../../../../authorization/rules.js'
import { withShellSession } from '../../../../authorization/shell-session-state.js'
import {
	HAND_BACK_SIBLING_REFUSAL,
	HAND_BACK_TOOL_NAME,
	parseHandBack,
} from '../../../../tools/hand-back/index.js'
import { isTrustedReadOnly } from '../../../../tools/trusted-read-only.js'
import type { ToolSourceRef } from '../../../../toolsets/types.js'
import type {
	HITLResumeDecision,
	ToolCallDeclined,
	ToolCallSummary,
} from '../../../../types/hitl/index.js'
import { createRuntimeContextMessage } from '../../../../types/message/index.js'
import type { ChatCompletionResponse } from '../../../../types/provider/index.js'
import type { SessionEvent } from '../../../../types/session/index.js'
import type { ShellDialect } from '../../../../types/tool/index.js'
import { DECLINED_TOOL_CALL_FEEDBACK } from '../../declined.js'
import { type BatchDetach, DETACH_AFTER_MS, formatLateResults } from '../../detached-calls.js'
import type {
	PreparedToolBatch,
	ReviewedExecution,
	ToolCallDeclines,
	ToolCallDenials,
	ToolCallOutcome,
} from '../../executor.js'
import { applyLifecycleHookResults } from '../../plugin-hooks.js'
import {
	awaitProjectInstructionCallback,
	replaceProjectInstructionSnapshot,
} from '../../project-instructions.js'
import { attachRepeatNotice } from '../../repeat-call.js'
import { isReviewExempt } from '../../review-policy.js'
import {
	formatJobNote,
	formatMonitorNote,
	takeNoticeMessage,
	takeSteeringMessage,
	takeWithheldEnvNotice,
} from '../../steering.js'
import { type IterationContext, awaitDecisionDurably } from './context.js'
import { PerCallReview } from './per-call-review.js'

/** Added to a refusal a `permission_denied` hook said may be tried again. */
export const PERMISSION_DENIED_RETRY_NOTE =
	'The permission_denied hook indicated you may retry this tool call.'

interface VerificationAwareContext extends IterationContext {
	readonly verificationGate?: AuthorizationGate
}

/** Why an escalated call cannot be waved through by the rule that would otherwise allow it. */
function escalationReason(escalation: ToolCallSummary['escalation']): string {
	if (escalation?.unfinishedCheck !== undefined) {
		return `the safety checks on this call did not finish (${escalation.unfinishedCheck})`
	}
	if (escalation?.unknownProgram !== undefined) {
		return `this call's program cannot be verified ahead of time (${escalation.unknownProgram})`
	}
	if (escalation?.sandboxEscape) return "this call asks to run outside the turn's sandbox"
	if (escalation?.dangerousRemoval !== undefined) {
		return `this call removes something catastrophic (${escalation.dangerousRemoval})`
	}
	if (escalation?.protectedPaths?.length) {
		return `this call writes a protected ${escalation.protectedPaths.length === 1 ? 'path' : 'paths'} or changes a top-level entry of the home folder or the filesystem root (${escalation.protectedPaths.join(', ')})`
	}
	if (escalation?.outsidePaths?.length)
		return `this call reaches ${escalation.outsidePaths.length === 1 ? 'a path' : 'paths'} outside the turn's boundary`
	return "this call reaches past the turn's boundary, which a rule cannot approve on its own"
}

function hookAskedReason(reason: string | undefined): string {
	return reason
		? `a hook asked that a person approve this call: ${reason}`
		: 'a hook asked that a person approve this call'
}

/**
 * Watch for the operator writing while this batch runs.
 *
 * The batch is handed back once a message has arrived and the batch has run for
 * {@link DETACH_AFTER_MS}; a short call finishes first and nothing changes. The
 * arrival signal is the host's `waitForOperator`, which fires for operator text
 * only, so a host that supplies none never detaches a call and a notice from a
 * child or a peer never does.
 */
function watchForOperator(
	ctx: IterationContext,
	startedAt: number,
): { readonly detach: BatchDetach; stop(): void } | undefined {
	const calls = ctx.detachedCalls
	const wakes = calls?.waitForOperator ? [calls.waitForOperator] : []
	if (!calls || wakes.length === 0) return undefined
	const watching = new AbortController()
	let timer: ReturnType<typeof setTimeout> | undefined
	const requested = new Promise<void>((resolve) => {
		const settled = Promise.race(
			wakes.map((wake) => {
				try {
					return wake(watching.signal)
				} catch {
					return new Promise<void>(() => {})
				}
			}),
		)
		settled.then(
			() => {
				if (watching.signal.aborted) return
				const wait = Math.max(0, startedAt + DETACH_AFTER_MS - Date.now())
				timer = setTimeout(resolve, wait)
			},
			// An aborted wait is the batch ending, which is not a message.
			() => {},
		)
	})
	return {
		detach: { requested, calls },
		stop() {
			watching.abort()
			if (timer !== undefined) clearTimeout(timer)
		},
	}
}

/** The outcomes of calls that were handed back as still running and have since finished. */
function takeLateResults(ctx: IterationContext) {
	const outcomes = ctx.detachedCalls?.take()
	if (!outcomes || outcomes.length === 0) return undefined
	return createRuntimeContextMessage(formatLateResults(outcomes), 'job-exit')
}

export type ToolReviewDecision = 'executed' | 'rejected' | 'stop'

/**
 * What the review produced. The tool outcomes travel with the decision so
 * the loop can build a `StepResult` without re-deriving them from the
 * messages it just pushed.
 */
export interface ToolReviewOutcome {
	decision: ToolReviewDecision
	results: readonly import('../../executor.js').ToolCallOutcome[]
	/** Wall-clock spent executing tools in this review. */
	durationMs: number
}

/**
 * Run every tool call in `response` through the gate and (when the gate is
 * inconclusive) a human, then hand the whole batch — approved and refused
 * alike — to the executor.
 *
 * Two invariants this function is responsible for:
 *
 * 1. **Every `tool_use` is answered.** No branch may return without the
 *    executor having produced a `tool_result` for each call, because an
 *    unanswered `tool_use` makes the next provider request malformed. The
 *    refusal reason rides inside the `tool_result`, which is also what
 *    lets a rejection steer the model instead of just stopping it.
 * 2. **A gate denial is never overridable by an approval.** A human
 *    approving a batch approves the calls the gate left undecided — not
 *    the ones it refused. Gate denials are threaded into every downstream
 *    execution so no path can widen them.
 */
export async function* runToolReview(
	ctx: VerificationAwareContext,
	response: ChatCompletionResponse,
	iterationNum: number,
): AsyncGenerator<SessionEvent, ToolReviewOutcome> {
	let executed: readonly import('../../executor.js').ToolCallOutcome[] = []
	let toolMs = 0
	// The shell each call's command line will run in, for the rules and the
	// skill grants to read it the same way. A test double without the method
	// leaves it unset, which reads the line for any POSIX shell.
	const dialectFor = (toolName: string): { commandDialect?: ShellDialect } => {
		const executor = ctx.toolExecutor as {
			commandDialect?: (name: string) => ShellDialect
		}
		return typeof executor.commandDialect === 'function'
			? { commandDialect: executor.commandDialect(toolName) }
			: {}
	}

	// `allow_read_only` needs to know whether the tool's own `readOnlyHint`
	// is one the operator trusts (an MCP server they configured that way), so
	// it must not be told "host-defined" for a name the manager does not
	// have. `sourceOf` throws for an unknown name, so this checks first.
	const sourceFor = (toolName: string): { toolSource?: ToolSourceRef } =>
		ctx.tools.has(toolName) ? { toolSource: ctx.tools.sourceOf(toolName) } : {}

	const finish = (decision: ToolReviewDecision): ToolReviewOutcome => ({
		decision,
		results: executed,
		durationMs: toolMs,
	})

	const toolCalls = response.message.toolCalls
	if (!toolCalls || toolCalls.length === 0) {
		return finish('executed')
	}

	const prepareForReview = async (
		hostModifiedCallIds?: ReadonlySet<string>,
	): Promise<PreparedToolBatch | undefined> => {
		const prepare = ctx.toolExecutor.prepareBatchForReview
		return typeof prepare === 'function'
			? prepare.call(ctx.toolExecutor, response, hostModifiedCallIds)
			: undefined
	}
	let preparedBatch = await prepareForReview()
	const summariesFor = (prepared: PreparedToolBatch | undefined): ToolCallSummary[] => {
		const calls =
			prepared?.reviewCalls ??
			toolCalls.map((tc) => {
				let input: unknown
				try {
					input = JSON.parse(tc.function.arguments)
				} catch {
					input = tc.function.arguments
				}
				return { id: tc.id, name: tc.function.name, input }
			})
		return calls.map((tc) => {
			const tool = ctx.tools.get(tc.name)
			const isDestructive = tool?.isDestructive ? tool.isDestructive(tc.input) : false
			const requiresApproval = tool?.requiresApproval ? tool.requiresApproval(tc.input) : false
			const escalation = 'escalation' in tc ? tc.escalation : undefined
			const hookPermission = 'hookPermission' in tc ? tc.hookPermission : undefined

			return {
				id: tc.id,
				name: tc.name,
				input: tc.input,
				isDestructive,
				// A hook that asked for a person is an explicit review: a call the
				// tool declares read-only, or one a rule would allow, is still put
				// to one.
				authorization:
					hookPermission?.decision === 'ask'
						? {
								decision: 'review' as const,
								reason: hookAskedReason(hookPermission.reason),
								explicitReview: true as const,
								// Immune to a mode that auto-approves, as a rule's ask is.
								askRule: true as const,
							}
						: { decision: 'review' as const },
				...(requiresApproval ? { requiresApproval: true as const } : {}),
				...(escalation ? { escalation } : {}),
				...(hookPermission ? { hookPermission } : {}),
				...('scratchpadWrite' in tc && tc.scratchpadWrite
					? { scratchpadWrite: true as const }
					: {}),
				...('scratchpadWrite' in tc && tc.scratchpadWrite
					? { scratchpadWrite: true as const }
					: {}),
			}
		})
	}
	let toolCallSummaries = summariesFor(preparedBatch)
	const escalated = (): ToolCallSummary[] =>
		toolCallSummaries.filter((tc) => tc.escalation !== undefined)
	/** A call the tool itself declared always needs a person's approval. */
	const requiresApproval = (): ToolCallSummary[] =>
		toolCallSummaries.filter((tc) => tc.requiresApproval === true)

	/**
	 * A call that has failed identically too many times in a row is answered
	 * with the tracker's refusal instead of being run — the one denial the
	 * tracker makes, on top of whatever the caller already denied.
	 */
	const withRepeatRefusals = (given?: ToolCallDenials): ToolCallDenials | undefined => {
		// A step that hands the task back runs nothing else: the first hand-back
		// call is the step, every other call in it is refused.
		let denials = given
		if (ctx.turnConfig?.handBack === true) {
			const handBack = toolCallSummaries.find(
				(summary) =>
					summary.name === HAND_BACK_TOOL_NAME && parseHandBack(summary.input) !== undefined,
			)
			if (handBack) {
				let siblings: Map<string, string> | undefined
				for (const summary of toolCallSummaries) {
					if (summary.id === handBack.id || given?.has(summary.id)) continue
					siblings ??= new Map(given ?? [])
					siblings.set(summary.id, HAND_BACK_SIBLING_REFUSAL)
				}
				denials = siblings ?? given
			}
		}
		const tracker = ctx.repeatCalls
		if (!tracker) return denials
		let merged: Map<string, string> | undefined
		for (const summary of toolCallSummaries) {
			if (denials?.has(summary.id)) continue
			const refusal = tracker.refusal(summary.name, summary.input)
			if (!refusal) continue
			merged ??= new Map(denials ?? [])
			merged.set(summary.id, refusal)
		}
		return merged ?? denials
	}

	/** Set only where a person's No is known, so a policy refusal never lands in it. */
	let declines: ToolCallDeclines | undefined

	/**
	 * Tell `permission_denied` hooks about each call refused without a person's
	 * No: a rule, the mode's policy, a classifier or a hook. Observational, so
	 * a hook's answer changes nothing; one that throws is logged, not allowed to
	 * fail the step.
	 */
	const announceRefusals = async (
		denials?: ToolCallDenials,
	): Promise<ToolCallDenials | undefined> => {
		if (!ctx.pluginManager || !denials || denials.size === 0) return denials
		let told: Map<string, string> | undefined
		for (const summary of toolCallSummaries) {
			const reason = denials.get(summary.id)
			if (reason === undefined || declines?.has(summary.id)) continue
			if (ctx.abortController.signal.aborted) return told ?? denials
			try {
				const results = await ctx.pluginManager.executeHooks(
					'permission_denied',
					{
						sessionId: ctx.recorder.sessionId,
						turnId: ctx.recorder.turnId,
						toolName: summary.name,
						toolCallId: summary.id,
						toolInput: summary.input,
						reason,
						signal: ctx.abortController.signal,
					},
					ctx.emitEvent,
				)
				if (results.some((result) => result.action === 'continue' && result.retryable === true)) {
					told ??= new Map(denials)
					told.set(summary.id, `${reason}\n\n${PERMISSION_DENIED_RETRY_NOTE}`)
				}
			} catch (error) {
				if (ctx.abortController.signal.aborted) return told ?? denials
				ctx.log.warn('A permission_denied hook failed', {
					'exception.message': error instanceof Error ? error.message : String(error),
				})
			}
		}
		return told ?? denials
	}

	/**
	 * Tell `post_tool_batch` hooks that every call of this step has settled.
	 * Fires once per step, before the next model request. A hook may ask for the
	 * turn to stop once this step is done; an `error` fails the turn like any
	 * other lifecycle hook.
	 */
	const announceBatch = async (outcomes: readonly ToolCallOutcome[]): Promise<void> => {
		if (!ctx.pluginManager || ctx.abortController.signal.aborted) return
		const inputs = new Map(toolCallSummaries.map((summary) => [summary.id, summary.input]))
		const toolCalls = outcomes.map((outcome) => ({
			toolCallId: outcome.toolCallId,
			toolName: outcome.toolName,
			toolInput: inputs.get(outcome.toolCallId),
			output: outcome.output,
			isError: outcome.isError === true,
		}))
		if (toolCalls.length === 0) return
		const results = await ctx.pluginManager.executeHooks(
			'post_tool_batch',
			{
				sessionId: ctx.recorder.sessionId,
				turnId: ctx.recorder.turnId,
				toolCalls,
				signal: ctx.abortController.signal,
			},
			ctx.emitEvent,
		)
		applyLifecycleHookResults('post_tool_batch', results)
		for (const result of results) {
			if (result.action === 'continue' && result.halt) {
				ctx.toolExecutor.requestHalt?.(result.halt.reason)
			}
		}
	}

	/** Executes the batch, answering every call, and appends the results. */
	const settleBatch = async (
		denials?: ToolCallDenials,
		review?: ReviewedExecution,
	): Promise<void> => {
		const told = await announceRefusals(denials)
		const startedAt = Date.now()
		const watch = watchForOperator(ctx, startedAt)
		let batch: Awaited<ReturnType<typeof ctx.toolExecutor.executeBatch>>
		try {
			batch = await ctx.toolExecutor.executeBatch(
				response,
				withRepeatRefusals(told),
				undefined,
				preparedBatch,
				declines,
				review,
				watch?.detach,
			)
		} finally {
			watch?.stop()
		}
		toolMs += Date.now() - startedAt
		executed = batch.results
		await announceBatch(batch.results)
		// Registry receipts are ordered by actual completion, include nested
		// dispatches, and exclude denials/recovered results. A successful possible
		// mutation permits another experiment; unrelated reads cannot do so.
		for (const observation of batch.observations) {
			const tracker = ctx.repeatCalls
			if (!tracker) break
			if (
				observation.result.success &&
				!isTrustedReadOnly(
					ctx.tools.get(observation.toolName),
					observation.input,
					ctx.toolExecutor.toolSource(observation.toolName),
				)
			)
				tracker.stateMayHaveChanged()
			tracker.recordOutcome(observation.toolName, observation.input, {
				failed: !observation.result.success,
				result: {
					output: observation.result.output,
					error: observation.result.error,
					content: observation.result.content,
				},
			})
		}
		// Recorded AFTER execution, with the real result: the notice advises
		// on the call that already ran, and the failure count is what the
		// refusal above reads on the NEXT identical call.
		const notices = []
		for (const summary of toolCallSummaries) {
			const notice = ctx.repeatCalls?.record(summary.name, summary.input)
			if (notice) notices.push(notice)
		}
		// What the host or the kernel queued while this batch was running reaches
		// the model as messages of their own right after the batch. A tool result
		// stays what the tool returned: instructions written into it read as tool
		// output, and a `tool_use` block still gets its `tool_result` first.
		let jobNoticeDelivered = false
		let monitorNoticeDelivered = false
		for (const msg of attachRepeatNotice(batch.messages, notices)) {
			ctx.recorder.pushMessage(msg)
		}
		const steering = takeSteeringMessage(batch.messages, ctx.steering, ctx.onSteeringDelivered)
		if (steering) ctx.recorder.pushMessage(steering)
		const jobNotice = takeNoticeMessage(
			batch.messages,
			ctx.jobNotices,
			formatJobNote,
			// The exits that text accounts for have now been read, so the
			// record of them stops being pending work. Left standing, it
			// buys the model a turn the next time any job queues a notice.
			() => {
				ctx.awaitedJobs?.noticesDelivered()
				jobNoticeDelivered = true
			},
			'job-exit',
		)
		if (jobNotice) ctx.recorder.pushMessage(jobNotice)
		const monitorNotice = takeNoticeMessage(
			batch.messages,
			ctx.monitorNotices,
			formatMonitorNote,
			// Same rule for what a monitor said: read here, so a turn holding
			// itself open for the monitor does not spend a turn re-reading it.
			() => {
				ctx.awaitedJobs?.monitorNoticesDelivered()
				monitorNoticeDelivered = true
			},
			'job-event',
		)
		if (monitorNotice) ctx.recorder.pushMessage(monitorNotice)
		const lateResults = takeLateResults(ctx)
		if (lateResults) ctx.recorder.pushMessage(lateResults)
		const credentialNotice = takeWithheldEnvNotice(ctx.recorder.messages, batch.observations)
		if (credentialNotice) ctx.recorder.pushMessage(credentialNotice)
		if (jobNoticeDelivered) ctx.onJobNoticeDelivered?.()
		if (monitorNoticeDelivered) ctx.onMonitorNoticeDelivered?.()
		// The complete tool-result batch is already in history before host policy
		// may react, so a replacement cannot split provider-required adjacency.
		// Commit each accepted observation before entering the next one. A single
		// batch-end drain loses the accepted prefix when a later observer aborts.
		// Nested registry dispatches are carried in this same ordered list.
		if (ctx.projectInstructionContext) {
			for (const observation of batch.observations) {
				const signal = ctx.abortController.signal
				const snapshot = await awaitProjectInstructionCallback(signal, () =>
					ctx.projectInstructionContext?.observeToolResult(observation, {
						messages: [...ctx.recorder.messages],
						signal,
					}),
				)
				// Callback settlement and snapshot publication are distinct
				// microtasks. Authority may be withdrawn between them.
				signal.throwIfAborted()
				if (snapshot !== undefined) {
					ctx.recorder.replaceMessages(
						replaceProjectInstructionSnapshot(ctx.recorder.messages, snapshot),
					)
				}
			}
		}
	}

	/** Stream recorded starts and progress while execution itself remains pending. */
	const settle = async function* (
		denials?: ToolCallDenials,
		review?: ReviewedExecution,
	): AsyncGenerator<SessionEvent, void, unknown> {
		if (!ctx.onPendingEvents) {
			await settleBatch(denials, review)
			return
		}
		const wakeup = () => {
			let notify!: () => void
			const promise = new Promise<void>((resolve) => {
				notify = resolve
			})
			return { promise, notify }
		}
		let wake = wakeup()
		let settled: { ok: true } | { ok: false; error: unknown } | undefined
		const unsubscribe = ctx.onPendingEvents(() => wake.notify())
		// Start the captured batch before yielding. Live observation must not
		// create a new mutation window before execution validates its payload.
		const execution = settleBatch(denials, review).then(
			() => {
				settled = { ok: true }
				wake.notify()
			},
			(error) => {
				settled = { ok: false, error }
				wake.notify()
			},
		)
		try {
			while (true) {
				yield* ctx.drainPending()
				if (settled) break
				await wake.promise
				wake = wakeup()
			}
			if (!settled.ok) throw settled.error
		} finally {
			unsubscribe()
			if (!settled) {
				ctx.abortController.abort(
					new DOMException(
						'The query consumer stopped reading during tool execution.',
						'AbortError',
					),
				)
				// Tool cancellation and its receipts settle before the query can
				// release the recorder, sandbox or other borrowed turn resources.
				await execution
			}
		}
	}

	if (toolCallSummaries.length === 0) {
		yield* settle()
		yield* ctx.drainPending()
		return finish('executed')
	}

	/** Every call denied for the same reason (human rejection, gate stop). */
	const denyAll = (reason: string): ToolCallDenials =>
		new Map(toolCalls.map((tc) => [tc.id, reason]))

	/**
	 * A crossing that was asked about and refused, on the record as a
	 * refusal whoever refused it — a person answering No, a policy with
	 * nobody to ask, a rule. An absent record would read the same as a
	 * crossing nobody asked for.
	 */
	const recordRefusedEscalation = async (tc: ToolCallSummary, reason: string): Promise<void> => {
		if (tc.escalation?.sandboxEscape) {
			await ctx.recorder.recordAudit({
				what: { action: 'sandbox_escape', tool: tc.name },
				outcome: 'refused',
				reason,
			})
		}
		for (const path of tc.escalation?.outsidePaths ?? []) {
			await ctx.recorder.recordAudit({
				what: { action: 'outside_root_access', tool: tc.name, resource: path },
				outcome: 'refused',
				reason,
			})
		}
		if (tc.escalation?.unknownProgram !== undefined) {
			await ctx.recorder.recordAudit({
				what: {
					action: 'unknown_program',
					tool: tc.name,
					resource: tc.escalation.unknownProgram,
				},
				outcome: 'refused',
				reason,
			})
		}
		for (const path of tc.escalation?.protectedPaths ?? []) {
			await ctx.recorder.recordAudit({
				what: { action: 'protected_path_write', tool: tc.name, resource: path },
				outcome: 'refused',
				reason,
			})
		}
		if (tc.escalation?.dangerousRemoval !== undefined) {
			await ctx.recorder.recordAudit({
				what: {
					action: 'dangerous_removal',
					tool: tc.name,
					resource: tc.escalation.dangerousRemoval,
				},
				outcome: 'refused',
				reason,
			})
		}
		if (tc.escalation?.unfinishedCheck !== undefined) {
			await ctx.recorder.recordAudit({
				what: {
					action: 'unfinished_check',
					tool: tc.name,
					resource: tc.escalation.unfinishedCheck,
				},
				outcome: 'refused',
				reason,
			})
		}
	}

	// Gate-denied ids survive the whole function: a later human approval
	// must not be able to release them.
	const gateDenied = new Map<string, string>()

	// Sampled once, the first time a shortcut asks, so both shortcuts below
	// read the same answer for this batch. A policy stricter than the rules
	// (a read-only mode) sees the batch rather than letting an allowance or a
	// grant run it past the handler.
	let reviewAllowedSample: boolean | undefined
	const reviewAllowed = (): boolean => {
		reviewAllowedSample ??= ctx.reviewAllowedCalls?.() === true
		return reviewAllowedSample
	}

	// The operator's policy runs FIRST, and a grant cannot overrule it.
	//
	// The grant short-circuit used to sit above this block and return, so a
	// remembered approval skipped the gate entirely. The two are different
	// authorities: a grant records that the USER said yes to a shape of
	// call, and the gate encodes what the OPERATOR forbids. A tool-scoped
	// grant matches any arguments, so approving `bash: git status` with
	// `remember: ['bash']` — the scope the docs recommend — then let
	// `bash: rm -rf /` through unevaluated, past a rule written to stop
	// exactly that. The CLI already states the correct rule for its own
	// bypass: the deny applies even when every prompt is skipped.
	if (ctx.verificationGate) {
		const gate = ctx.verificationGate
		const gateResults = toolCallSummaries.map((tc) => ({
			toolCall: tc,
			gateResult: gate.evaluate({
				toolName: tc.name,
				toolInput: tc.input,
				toolDef: ctx.tools.get(tc.name),
				...dialectFor(tc.name),
				...sourceFor(tc.name),
				sessionId: ctx.recorder.sessionId,
			}),
		}))
		for (const gr of gateResults) {
			// Before the overrides below: only a rule that was WRITTEN to ask a
			// person, not an allow demoted to a question, is an ask rule.
			// The dangerous-command floor's questions (`sudo`, `ssh user@host`, …)
			// are not ask rules: nobody wrote one to be kept in every mode, so
			// bypass and auto lift them like any other review.
			const ruleAsked =
				gr.gateResult.decision === 'review' &&
				gr.gateResult.matchedRule !== null &&
				gr.gateResult.matchedRule.type !== 'deny_dangerous_patterns'
			// The floor's question about software that installs and runs: no standing
			// answer covers it (`mustAskPerson`). Read from the same finding the gate
			// acted on, so the two cannot disagree.
			const installs =
				gr.gateResult.decision === 'review' &&
				gr.gateResult.matchedRule?.type === 'deny_dangerous_patterns' &&
				withShellSession(
					ctx.recorder.sessionId,
					() =>
						dangerousFindingFor(ctx.tools.get(gr.toolCall.name), gr.toolCall.input, {
							commandDialect: dialectFor(gr.toolCall.name).commandDialect ?? 'sh',
						})?.kind === 'install',
				)
			// An `allow` rule was written about a tool, not about a path outside
			// the working directory or a command outside the sandbox, which
			// were refused outright when it was written. So an escalated call
			// is a question even where a rule would allow the tool; a `deny`
			// still refuses it, because a deny is never widened.
			if (gr.toolCall.escalation && gr.gateResult.decision === 'allow') {
				gr.gateResult = {
					decision: 'review',
					matchedRule: gr.gateResult.matchedRule,
					reason: `${gr.gateResult.reason}; but ${escalationReason(gr.toolCall.escalation)}`,
				}
			}
			// Same override, for a call the tool itself declared always needs a
			// person's approval: an `allow` rule was written about the tool by
			// name or category, never about this per-call declaration, so it
			// cannot settle the question on its own either. A `deny` still
			// refuses it, because this can only ADD a review, never remove one.
			if (gr.toolCall.requiresApproval && gr.gateResult.decision === 'allow') {
				gr.gateResult = {
					decision: 'review',
					matchedRule: gr.gateResult.matchedRule,
					reason: `${gr.gateResult.reason}; but the tool itself declares this call always needs a person's approval, which a rule cannot waive`,
				}
			}
			// A hook that asked for a person can only ADD a review, like the two
			// overrides above: a `deny` stays a denial.
			const hookAsked = gr.toolCall.hookPermission?.decision === 'ask'
			if (hookAsked && gr.gateResult.decision === 'allow') {
				gr.gateResult = {
					decision: 'review',
					matchedRule: gr.gateResult.matchedRule,
					reason: `${gr.gateResult.reason}; but ${hookAskedReason(gr.toolCall.hookPermission?.reason)}`,
				}
			}
			const { toolCall, gateResult } = gr
			toolCall.authorization = {
				decision: gateResult.decision,
				...(gateResult.reason ? { reason: gateResult.reason } : {}),
				...(ruleAsked || hookAsked ? { explicitReview: true as const } : {}),
				...(ruleAsked || hookAsked ? { askRule: true as const } : {}),
				...(installs ? { installs: true as const } : {}),
				...(gateResult.decision === 'allow' && allowRuleScope(gateResult.matchedRule)
					? { allowScope: allowRuleScope(gateResult.matchedRule) }
					: {}),
			}
		}

		for (const gr of gateResults) {
			if (gr.gateResult.decision === 'deny') {
				const reason = `Blocked by the authorization gate: ${gr.gateResult.reason}`
				gateDenied.set(gr.toolCall.id, reason)
				// A gate denial is a refusal — first-class in the audit trail, never
				// an absent record (LOG-14, design §5). Written here, once per
				// denied call, regardless of which path the rest of this function
				// takes afterwards.
				await ctx.recorder.recordAudit({
					what: { action: 'tool_call', tool: gr.toolCall.name },
					outcome: 'refused',
					reason,
				})
			}
		}

		const allAllowed = gateResults.every((gr) => gr.gateResult.decision === 'allow')
		const allDenied = gateResults.every((gr) => gr.gateResult.decision === 'deny')

		if (allAllowed && !reviewAllowed()) {
			ctx.log.debug('Authorization gate: all tool calls pre-approved', {
				'namzu.tool.names': gateResults.map((gr) => gr.toolCall.name),
			})
			yield* settle()
			yield* ctx.drainPending()
			return finish('executed')
		}

		if (allDenied) {
			ctx.log.debug('Authorization gate: all tool calls denied', {
				'namzu.tool.names': gateResults.map((gr) => gr.toolCall.name),
			})
			// Every escalated call here was refused by a rule, and a crossing
			// refused by a rule is recorded like one a person refused.
			for (const tc of escalated()) {
				const reason = gateDenied.get(tc.id)
				if (reason !== undefined) await recordRefusedEscalation(tc, reason)
			}
			yield* settle(gateDenied)
			yield* ctx.drainPending()
			return finish('rejected')
		}

		ctx.log.debug('Authorization gate: mixed decisions, proceeding to review', {
			'namzu.runtime.decisions': gateResults.map((gr) => ({
				tool: gr.toolCall.name,
				decision: gr.gateResult.decision,
			})),
		})
	}

	// A skill's `allowed-tools` pre-approval, marked on the calls it covers
	// and left for the review policy to honour. Marked, never decided here:
	// only the policy knows the mode, and `plan` and `strict` must refuse a
	// call a skill granted exactly as they refuse any other. Nothing stronger
	// may stand in the way — an operator's deny or explicit ask, a
	// destructive call, a path outside the roots or a sandbox escape all
	// leave the call unmarked, so it is reviewed as though no skill had
	// spoken.
	if (ctx.skillGrants && ctx.skillGrants.size > 0) {
		for (const tc of toolCallSummaries) {
			if (gateDenied.has(tc.id)) continue
			if (
				tc.authorization?.decision === 'deny' ||
				tc.authorization?.explicitReview ||
				tc.authorization?.installs
			)
				continue
			if (tc.isDestructive || tc.escalation !== undefined || tc.requiresApproval) continue
			const skill = ctx.skillGrants.coveringSkill(tc, ctx.tools.get(tc.name), dialectFor(tc.name))
			if (skill !== undefined) tc.skillGrant = { skill }
		}
	}

	// A `pre_tool_use` hook's `allow`, marked on the calls it covers on the
	// same terms as a skill's grant above and honoured by the review policy,
	// never decided here. A deny, an explicit review (a rule's, or a hook's own
	// `ask`), a destructive call, a path outside the roots, a sandbox escape and
	// a tool's own `requiresApproval` all leave the call unmarked, so it is
	// reviewed as though no hook had spoken.
	/** Whether a hook's `allow` may stand in for a person on this call. */
	const hookMayAllow = (tc: ToolCallSummary): boolean =>
		!gateDenied.has(tc.id) &&
		tc.authorization?.decision !== 'deny' &&
		!tc.authorization?.explicitReview &&
		!tc.isDestructive &&
		tc.escalation === undefined &&
		!tc.requiresApproval
	for (const tc of toolCallSummaries) {
		if (tc.hookPermission?.decision !== 'allow' || !hookMayAllow(tc)) continue
		tc.hookGrant = {
			...(tc.hookPermission.reason ? { reason: tc.hookPermission.reason } : {}),
		}
	}

	// Already approved, at a scope the approver chose — and nothing the
	// operator's policy denied, because `gateDenied` is checked first.
	// Re-asking about a call somebody has already said yes to is how an
	// approval prompt becomes noise, and a noisy prompt gets answered with
	// the widest option available: `bash: git status` re-prompted on every
	// batch forever, and the only escape was a blanket session grant that
	// also covered every destructive call.
	//
	// Except an escalated call: a grant is remembered at the scope of a tool
	// or a command, and neither says anything about a path outside the
	// working directory or a run outside the sandbox.
	if (
		ctx.toolGrants &&
		!reviewAllowed() &&
		gateDenied.size === 0 &&
		escalated().length === 0 &&
		requiresApproval().length === 0 &&
		// A remembered grant is an answer to an earlier question, never to an
		// operator's ask rule or a hook's ask: those exist to put THIS call to a
		// person each time.
		toolCallSummaries.every(
			(tc) =>
				!tc.authorization?.askRule &&
				!tc.authorization?.explicitReview &&
				!tc.authorization?.installs,
		) &&
		toolCallSummaries.every((tc) => ctx.toolGrants?.covers(tc))
	) {
		ctx.log.debug('Every tool call is covered by an approval already granted', {
			'namzu.tool.names': toolCallSummaries.map((tc) => tc.name),
		})
		yield* settle()
		yield* ctx.drainPending()
		return finish('executed')
	}

	// A person is about to be asked. `permission_request` hooks may answer
	// first, per call: `skip` refuses it (and always wins), `allow` approves it
	// on the same terms as a `pre_tool_use` allow. A read the review policy
	// would not have asked about is not a question and is not offered.
	if (ctx.pluginManager) {
		const questions = toolCallSummaries.filter(
			(tc) =>
				!gateDenied.has(tc.id) &&
				tc.authorization?.decision !== 'deny' &&
				tc.authorization?.decision !== 'allow' &&
				(tc.authorization?.explicitReview === true ||
					tc.escalation !== undefined ||
					tc.requiresApproval === true ||
					tc.isDestructive ||
					!isReviewExempt(ctx.tools, tc.name, tc.input)),
		)
		for (const tc of questions) {
			const answers = await ctx.pluginManager.executeHooks(
				'permission_request',
				{
					sessionId: ctx.recorder.sessionId,
					turnId: ctx.recorder.turnId,
					toolName: tc.name,
					toolCallId: tc.id,
					toolInput: tc.input,
					signal: ctx.abortController.signal,
				},
				ctx.emitEvent,
			)
			// The hooks answered side by side: a refusal from any of them stands,
			// whatever the others allowed.
			const refusal = answers.find((answer) => answer.action === 'skip')
			for (const answer of answers) {
				if ((answer.action === 'continue' || answer.action === 'skip') && answer.halt) {
					ctx.toolExecutor.requestHalt?.(answer.halt.reason)
				}
			}
			if (refusal?.action === 'skip') {
				const reason = `Blocked by a permission_request hook: ${refusal.reason}`
				gateDenied.set(tc.id, reason)
				tc.authorization = { decision: 'deny', reason }
				await ctx.recorder.recordAudit({
					what: { action: 'tool_call', tool: tc.name },
					outcome: 'refused',
					reason,
				})
				continue
			}
			for (const answer of answers) {
				if (
					answer.action === 'continue' &&
					answer.permission?.decision === 'allow' &&
					hookMayAllow(tc)
				) {
					tc.hookGrant = {
						...(answer.permission.reason ? { reason: answer.permission.reason } : {}),
					}
				}
			}
		}
		if (toolCallSummaries.every((tc) => gateDenied.has(tc.id))) {
			for (const tc of escalated()) {
				const reason = gateDenied.get(tc.id)
				if (reason !== undefined) await recordRefusedEscalation(tc, reason)
			}
			yield* settle(gateDenied)
			yield* ctx.drainPending()
			return finish('rejected')
		}
	}

	/**
	 * The escalations this decision lets through, on the record, and the
	 * escapes it did not confirm, refused.
	 *
	 * An approval that does not name an escape by id is not consent to it:
	 * `approve_tools` is also what an auto mode, a remembered "approve all"
	 * and a host's blanket handler answer, and none of those showed anybody
	 * the escape. Refusing it here, beside the executor that would honour it,
	 * makes that hold for every policy rather than for the shipped one only.
	 */
	const settleEscalations = async (
		denials: Map<string, string>,
		confirmed: readonly string[] | undefined,
		only?: readonly ToolCallSummary[],
	): Promise<void> => {
		for (const tc of only ? only.filter((call) => call.escalation !== undefined) : escalated()) {
			const denied = denials.get(tc.id)
			if (denied !== undefined) {
				// A crossing that was asked about and refused is on the record
				// as a refusal, whoever refused it — a person answering No, a
				// policy with nobody to ask, a rule. An absent record would read
				// the same as a crossing nobody asked for.
				await recordRefusedEscalation(tc, denied)
				continue
			}
			if (tc.escalation?.sandboxEscape && !confirmed?.includes(tc.id)) {
				const reason =
					'Refused: running this command outside the sandbox needs a person to confirm it for this call, and this approval did not. Run it inside the sandbox, or ask the user to approve the escape when they can be asked.'
				denials.set(tc.id, reason)
				await ctx.recorder.recordAudit({
					what: { action: 'sandbox_escape', tool: tc.name },
					outcome: 'refused',
					reason,
				})
				continue
			}
			if (tc.escalation?.sandboxEscape) {
				await ctx.recorder.recordAudit({
					what: { action: 'sandbox_escape', tool: tc.name },
					outcome: 'approved',
					reason: 'the reviewer confirmed this call by id',
				})
			}
			for (const path of tc.escalation?.outsidePaths ?? []) {
				await ctx.recorder.recordAudit({
					what: {
						action: 'outside_root_access',
						tool: tc.name,
						resource: path,
					},
					outcome: 'approved',
					reason: "the turn's review approved this call",
				})
			}
			if (tc.escalation?.unknownProgram !== undefined) {
				await ctx.recorder.recordAudit({
					what: {
						action: 'unknown_program',
						tool: tc.name,
						resource: tc.escalation.unknownProgram,
					},
					outcome: 'approved',
					reason: "the turn's review approved this call",
				})
			}
			for (const path of tc.escalation?.protectedPaths ?? []) {
				await ctx.recorder.recordAudit({
					what: { action: 'protected_path_write', tool: tc.name, resource: path },
					outcome: 'approved',
					reason: "the turn's review approved this call",
				})
			}
			if (tc.escalation?.dangerousRemoval !== undefined) {
				await ctx.recorder.recordAudit({
					what: {
						action: 'dangerous_removal',
						tool: tc.name,
						resource: tc.escalation.dangerousRemoval,
					},
					outcome: 'approved',
					reason: "the turn's review approved this call",
				})
			}
			if (tc.escalation?.unfinishedCheck !== undefined) {
				await ctx.recorder.recordAudit({
					what: {
						action: 'unfinished_check',
						tool: tc.name,
						resource: tc.escalation.unfinishedCheck,
					},
					outcome: 'approved',
					reason: "the turn's review approved this call",
				})
			}
		}
	}

	/**
	 * The record of calls approved without anyone being asked: by a skill's
	 * `allowed-tools`, or by a `pre_tool_use` hook's `allow`. Only a call that
	 * carried the mark counts: a policy that lists an unmarked id has not been
	 * given a skill's or a hook's word for it.
	 */
	const recordGrantAudits = async (
		decision: HITLResumeDecision,
		calls: readonly ToolCallSummary[],
	): Promise<void> => {
		if (decision.action !== 'approve_tools') return
		if (decision.skillGranted) {
			const listed = new Set(decision.skillGranted)
			for (const tc of calls) {
				if (!listed.has(tc.id) || !tc.skillGrant || gateDenied.has(tc.id)) continue
				await ctx.recorder.recordAudit({
					what: { action: 'tool_call', tool: tc.name },
					outcome: 'approved',
					reason: `pre-approved by the allowed-tools of skill "${tc.skillGrant.skill}" for this turn; nobody was asked`,
				})
			}
		}
		if (decision.hookGranted) {
			const listed = new Set(decision.hookGranted)
			for (const tc of calls) {
				if (!listed.has(tc.id) || !tc.hookGrant || gateDenied.has(tc.id)) continue
				await ctx.recorder.recordAudit({
					what: { action: 'tool_call', tool: tc.name },
					outcome: 'approved',
					reason: `pre-approved by a pre_tool_use hook${tc.hookGrant.reason ? ` (${tc.hookGrant.reason})` : ''}; nobody was asked`,
				})
			}
		}
	}

	// Opt-in: ask about one call at a time while the batch runs. Everything
	// above has already run on the batch as a whole, because those checks are
	// about the calls and not about who answers.
	if (ctx.perCallReview) {
		const reviewedIds = new Set(toolCallSummaries.map((tc) => tc.id))
		const walk = new PerCallReview({
			ctx,
			iteration: iterationNum,
			toolCalls,
			summaries: () => toolCallSummaries,
			gateDenied,
			reviewAllowed,
			unreviewedIds: new Set(
				preparedBatch ? toolCalls.filter((tc) => !reviewedIds.has(tc.id)).map((tc) => tc.id) : [],
			),
			settleEscalations,
			recordGrantAudits,
			evaluateGate: (tc) =>
				ctx.verificationGate?.evaluate({
					toolName: tc.name,
					toolInput: tc.input,
					toolDef: ctx.tools.get(tc.name),
					...dialectFor(tc.name),
					...sourceFor(tc.name),
					sessionId: ctx.recorder.sessionId,
				}).decision,
		})
		try {
			await walk.askTogetherFirst()
			const denials = new Map([...gateDenied, ...walk.denials])
			if (walk.declines.size > 0) declines = walk.declines
			yield* settle(denials, walk)
			yield* ctx.drainPending()
			if (walk.endsTurn) {
				// Every call is answered by now. The turn stops the way an
				// interrupt stops it, so nothing downstream reads the stop as a
				// result the model should react to.
				ctx.recorder.setStopReason('cancelled')
				ctx.recorder.markCancelled()
				return finish('stop')
			}
			return finish(denials.size + walk.refusedCount >= toolCalls.length ? 'rejected' : 'executed')
		} finally {
			walk.dispose()
		}
	}

	const reviewCheckpoint = await ctx.checkpointMgr.create(ctx.recorder, iterationNum)

	await ctx.emitEvent({
		type: 'tool_review_requested',
		turnId: ctx.recorder.turnId,
		toolCalls: toolCallSummaries,
		iteration: iterationNum,
	})
	yield* ctx.drainPending()

	const reviewDecision = await awaitDecisionDurably(ctx, reviewCheckpoint, {
		type: 'tool_review',
		sessionId: ctx.recorder.sessionId,
		turnId: ctx.recorder.turnId,
		checkpointId: reviewCheckpoint.id,
		toolCalls: toolCallSummaries,
	})

	switch (reviewDecision.action) {
		case 'reject_tools': {
			await ctx.emitEvent({
				type: 'tool_review_completed',
				turnId: ctx.recorder.turnId,
				decision: 'rejected',
			})
			yield* ctx.drainPending()

			const feedback = reviewDecision.feedback || DECLINED_TOOL_CALL_FEEDBACK
			const denials = new Map(denyAll(feedback))
			if (reviewDecision.declined) {
				const declined: ToolCallDeclined = reviewDecision.declined
				// A call the gate already refused was never the person's to decline.
				declines = new Map(
					toolCalls.filter((tc) => !gateDenied.has(tc.id)).map((tc) => [tc.id, declined]),
				)
			}
			await settleEscalations(denials, undefined)
			yield* settle(denials)
			yield* ctx.drainPending()
			if (reviewDecision.endTurn) {
				// Every call is answered above; the turn then stops as an interrupt does.
				ctx.recorder.setStopReason('cancelled')
				ctx.recorder.markCancelled()
				return finish('stop')
			}
			return finish('rejected')
		}

		case 'modify_tools': {
			await ctx.emitEvent({
				type: 'tool_review_completed',
				turnId: ctx.recorder.turnId,
				decision: 'modified',
			})
			yield* ctx.drainPending()

			// Gate denials are the floor; per-call human denials add to them.
			const denials = new Map(gateDenied)
			const modifiedCallIds = new Set<string>()
			const humanDenied = new Map<string, ToolCallDeclined>()

			for (const mod of reviewDecision.modifications) {
				if (mod.action === 'modify' && mod.modifiedInput !== undefined) {
					const tc = toolCalls.find((t) => t.id === mod.toolCallId)
					// A modification cannot resurrect a gate-denied call.
					if (tc && !denials.has(tc.id)) {
						tc.function.arguments = JSON.stringify(mod.modifiedInput)
						modifiedCallIds.add(tc.id)
					}
				}
				if (mod.action === 'deny' && !denials.has(mod.toolCallId)) {
					const policy = reviewDecision.policyRefusals?.[mod.toolCallId]
					denials.set(mod.toolCallId, policy ?? DECLINED_TOOL_CALL_FEEDBACK)
					// A per-call deny is the person's own answer; gate denials and a
					// policy's refusal of one call are not.
					if (policy === undefined) humanDenied.set(mod.toolCallId, {})
				}
			}

			// A human modification changes the raw call after the first preparation.
			// Decode it once again, then require policy to explicitly allow the new
			// executable value. A second nested review would be ambiguous: the human
			// edited raw JSON, not an unseen schema transform of it.
			if (modifiedCallIds.size > 0) {
				const reprepare = ctx.toolExecutor.reprepareBatchForReview
				preparedBatch =
					preparedBatch && typeof reprepare === 'function'
						? await reprepare.call(ctx.toolExecutor, response, preparedBatch, modifiedCallIds)
						: await prepareForReview(modifiedCallIds)
				toolCallSummaries = summariesFor(preparedBatch)
			}
			if (ctx.verificationGate && modifiedCallIds.size > 0) {
				for (const summary of toolCallSummaries) {
					if (!modifiedCallIds.has(summary.id)) continue
					if (denials.has(summary.id)) continue
					const gateResult = ctx.verificationGate.evaluate({
						toolName: summary.name,
						toolInput: summary.input,
						toolDef: ctx.tools.get(summary.name),
						...dialectFor(summary.name),
						...sourceFor(summary.name),
						sessionId: ctx.recorder.sessionId,
					})
					if (gateResult.decision === 'allow') continue
					const reason =
						gateResult.decision === 'deny'
							? `Blocked by the authorization gate after the tool input was modified: ${gateResult.reason}`
							: `Blocked by the authorization gate after the tool input was modified: the prepared value requires a new explicit approval. ${gateResult.reason}`
					denials.set(summary.id, reason)
					await ctx.recorder.recordAudit({
						what: { action: 'tool_call', tool: summary.name },
						outcome: 'refused',
						reason,
					})
				}
			}

			await settleEscalations(denials, reviewDecision.confirmedEscalations)
			const everythingDenied = denials.size === toolCalls.length
			if (humanDenied.size > 0) declines = humanDenied
			yield* settle(denials)
			yield* ctx.drainPending()
			return finish(everythingDenied ? 'rejected' : 'executed')
		}

		case 'pause': {
			await ctx.emitEvent({
				type: 'tool_review_completed',
				turnId: ctx.recorder.turnId,
				decision: 'rejected',
			})
			await ctx.emitEvent({
				type: 'turn_paused',
				turnId: ctx.recorder.turnId,
				checkpointId: reviewCheckpoint.id,
				reason: reviewDecision.reason,
			})
			yield* ctx.drainPending()
			ctx.recorder.setStopReason('paused')
			return finish('stop')
		}

		case 'abort': {
			await ctx.emitEvent({
				type: 'tool_review_completed',
				turnId: ctx.recorder.turnId,
				decision: 'rejected',
			})
			yield* ctx.drainPending()
			ctx.recorder.setStopReason('cancelled')
			ctx.recorder.markCancelled()
			return finish('stop')
		}

		case 'approve_tools':
		case 'continue': {
			// Recorded only on an EXPLICIT approval that asked for it. A
			// denial, a non-response, or an approval that said nothing about
			// scope leaves nothing behind — consent stays untransferable
			// unless the approver chose to transfer it.
			if (reviewDecision.action === 'approve_tools' && reviewDecision.remember) {
				ctx.toolGrants?.grant(reviewDecision.remember)
			}
			// A call nobody was asked about, approved because a skill or a hook
			// said so, is on the record naming which.
			await recordGrantAudits(reviewDecision, toolCallSummaries)

			await ctx.emitEvent({
				type: 'tool_review_completed',
				turnId: ctx.recorder.turnId,
				decision: 'approved',
			})
			yield* ctx.drainPending()

			// `gateDenied` is non-empty only on the gate's mixed-decision
			// path. Passing it here is what stops a human "approve" from
			// executing calls the gate refused.
			const denials = new Map(gateDenied)
			await settleEscalations(
				denials,
				reviewDecision.action === 'approve_tools' ? reviewDecision.confirmedEscalations : undefined,
			)
			yield* settle(denials)
			yield* ctx.drainPending()
			return finish(denials.size === toolCalls.length ? 'rejected' : 'executed')
		}

		case 'approve_plan':
		case 'reject_plan':
		// 'answer_question' belongs to an ask_user_question park, not a
		// tool review — like the misdirected plan decisions above, warn
		// and proceed with execution rather than stalling the turn.
		case 'answer_question': {
			ctx.log.warn('Unexpected plan decision during tool review', {
				'namzu.runtime.action': reviewDecision.action,
			})
			const denials = new Map(gateDenied)
			await settleEscalations(denials, undefined)
			yield* settle(denials)
			yield* ctx.drainPending()
			return finish('executed')
		}

		default: {
			const _exhaustive: never = reviewDecision
			throw new Error(
				`Unhandled tool review decision: ${(_exhaustive as { action: string }).action}`,
			)
		}
	}
}
