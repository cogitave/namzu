import { isDeepStrictEqual } from 'node:util'
import { GENAI, NAMZU } from '../../../constants/telemetry/index.js'
import { boundHookContext } from '../../../plugin/hook-context.js'
import { callableToolNames, formatToolNames } from '../../../registry/tool/callable.js'
import { renderToolSchema } from '../../../registry/tool/schema.js'
import type { ToolCall, ToolInputError } from '../../../types/message/index.js'
import type { PluginHookPermission, PluginHookResult } from '../../../types/plugin/index.js'
import type { ToolDefinition } from '../../../types/tool/index.js'
import type { ToolCallRepair, ToolCallRepairReason } from '../../../types/tool/repair.js'
import { awaitWithAbort } from '../../../utils/await-with-abort.js'
import { toErrorMessage } from '../../../utils/error.js'
import type { Logger } from '../../../utils/logger.js'
import type {
	EmitEvent,
	PreToolHookNotes,
	PreToolHookOutcome,
	PreparedDirectCall,
	ToolExecutorConfig,
} from '../executor.js'
import { skippedToolResultText } from '../plugin-hooks.js'

/**
 * One provider tool call, from raw to admitted.
 *
 * The executor's job is to run tools; this is the gate every call passes
 * before one runs. A call arrives as the model streamed it — possibly not
 * valid JSON, possibly cut off mid-argument, possibly naming a tool that does
 * not exist — and leaves as a prepared, plugin-approved, authorized call, or
 * as a synthetic failure that answers the model with what was wrong. Nothing
 * here dispatches a tool, and nothing here writes a result: that is the
 * executor's half.
 *
 * The family reads exactly four things off the executor it serves, and they
 * arrive as one value rather than as a captured reference: the tool registry
 * config, the event sink, the logger and the current step's allow-list.
 * `config` in particular is read per call and never held —
 * `ToolExecutor.setSandbox` REPLACES it, so a host captured once would hand
 * the next admission a stale sandbox.
 */
export interface ToolAdmissionHost {
	readonly config: ToolExecutorConfig
	readonly emitEvent: EmitEvent
	readonly log: Logger
	/**
	 * What the current step may call: the step's own list where
	 * `prepareStep` gave one, the turn's `allowedTools` otherwise, absent
	 * when nothing narrowed the turn. NOT `config.allowedTools`, which is
	 * only the turn's; the step's list lives on the executor.
	 *
	 * Required, with `undefined` as a value, so that a host has to say.
	 * Leaving it out would list the whole registry to a model on a narrowed
	 * step, which is the answer that sent a model round in a circle.
	 */
	readonly allowedTools: readonly string[] | undefined
	/**
	 * A hook asked for the turn to stop after the current step. Optional so a
	 * host that builds an admission by hand (a test) need not say anything.
	 */
	readonly requestHalt?: (reason: string) => void
}

/**
 * The answer to a call naming a tool the registry does not hold, without
 * the `Error: ` a direct call's result carries.
 *
 * It lists what the current step can call — the same list a step refusal
 * gives — rather than what the registry holds. The registry's own
 * "Not found" lists every tool it has, and on a narrowed step that is
 * mostly tools the next call would be refused.
 */
export function unknownToolMessage(host: ToolAdmissionHost, toolName: string): string {
	return `Unknown tool "${toolName}". Available: ${formatToolNames(
		callableToolNames(host.config.tools, host.allowedTools),
	)}`
}

export async function runPreToolHook(
	host: ToolAdmissionHost,
	toolName: string,
	input: unknown,
	signal: AbortSignal = host.config.abortSignal,
	toolCallId?: string,
): Promise<PreToolHookOutcome> {
	signal.throwIfAborted()
	const manager = host.config.pluginManager
	if (!manager) return { kind: 'continue', input, modified: false }
	const runHooks = async (toolInput: unknown): Promise<readonly PluginHookResult[]> => {
		const results = await awaitWithAbort(
			manager.executeHooks(
				'pre_tool_use',
				{
					sessionId: host.config.sessionId,
					turnId: host.config.turnId,
					toolName,
					...(toolCallId !== undefined ? { toolCallId } : {}),
					toolInput,
					signal,
				},
				host.emitEvent,
			),
			signal,
		)
		signal.throwIfAborted()
		return results
	}
	let outcome = interpretPreToolResults(toolName, input, await runHooks(input), host.requestHalt)
	if (outcome.kind !== 'continue') return outcome
	if (outcome.modified) {
		// The hooks answered about the call the model made. The call that will
		// run is the rewritten one, so every hook answers again about that one:
		// a refusal or a question from any of them stands, and an `allow` counts
		// only when it was given to the input that runs. A second rewrite is not
		// followed (a hook that rewrites every input would never settle), but it
		// is not taken as a yes either.
		const rewritten = outcome.input
		const first = outcome
		const again = interpretPreToolResults(
			toolName,
			rewritten,
			(await runHooks(rewritten)).map((result) => settleRewrite(result, rewritten)),
			host.requestHalt,
		)
		if (again.kind !== 'continue') return again
		const contexts = [
			...new Set([...(first.context?.split('\n') ?? []), ...(again.context?.split('\n') ?? [])]),
		]
		outcome = {
			kind: 'continue',
			input: rewritten,
			modified: true,
			...(again.permission ? { permission: again.permission } : {}),
			...(contexts.length > 0 ? { context: contexts.join('\n') } : {}),
		}
	}
	// A task being made or completed is announced once the call itself is allowed.
	const refusal = await runTaskHook(host, manager, toolName, outcome.input, signal)
	if (refusal === undefined) return outcome
	return { kind: 'skip', input: outcome.input, output: refusal }
}

/**
 * A hook's answer to the rewritten input: a `modify` to the same input is the
 * hook agreeing, and a `modify` to anything else is dropped to a plain
 * `continue` (its verdict was about an input that will not run).
 */
function settleRewrite(result: PluginHookResult, rewritten: unknown): PluginHookResult {
	if (result.action !== 'modify') return result
	const { input: _input, permission, ...rest } = result
	if (isDeepStrictEqual(result.input, rewritten)) {
		return { ...rest, action: 'continue', ...(permission ? { permission } : {}) }
	}
	return { ...rest, action: 'continue' }
}

/**
 * `task_created` before `task_create` runs and `task_completed` before a
 * `task_update` that completes a task. The text that refuses the call, or
 * `undefined` when nothing did. The task's id is not known yet when one is
 * created.
 */
async function runTaskHook(
	host: ToolAdmissionHost,
	manager: NonNullable<ToolAdmissionHost['config']['pluginManager']>,
	toolName: string,
	input: unknown,
	signal: AbortSignal,
): Promise<string | undefined> {
	if (toolName !== 'task_create' && toolName !== 'task_update') return undefined
	if (input === null || typeof input !== 'object') return undefined
	const fields = input as Record<string, unknown>
	if (toolName === 'task_update' && fields.status !== 'completed') return undefined
	const text = (key: string): string | undefined =>
		typeof fields[key] === 'string' && fields[key] !== '' ? (fields[key] as string) : undefined
	const task = {
		...(toolName === 'task_update' && text('id') !== undefined ? { id: text('id') as string } : {}),
		...(text('subject') !== undefined ? { subject: text('subject') as string } : {}),
		...(text('description') !== undefined ? { description: text('description') as string } : {}),
	}
	const event = toolName === 'task_create' ? 'task_created' : 'task_completed'
	const results = await awaitWithAbort(
		manager.executeHooks(
			event,
			{
				sessionId: host.config.sessionId,
				turnId: host.config.turnId,
				task,
				// A task a teammate makes or completes names the teammate and its team.
				...(host.config.teammate
					? { teammateName: host.config.teammate.name, teamName: host.config.teammate.team }
					: {}),
				signal,
			},
			host.emitEvent,
		),
		signal,
	)
	signal.throwIfAborted()
	for (const result of results) {
		if (result.action === 'skip') return skippedToolResultText(toolName, result.reason)
	}
	return undefined
}

export async function prepareDirectCall(
	host: ToolAdmissionHost,
	toolCall: ToolCall,
	providerInput = true,
): Promise<PreparedDirectCall> {
	const signal = host.config.abortSignal
	signal.throwIfAborted()
	let toolName = toolCall.function.name
	const truncationRepair =
		toolCall.metadata?.inputTruncated === true
			? await repairTruncatedCall(host, toolCall, toolName)
			: null
	signal.throwIfAborted()
	if (toolCall.metadata?.inputTruncated === true && !truncationRepair) {
		return {
			kind: 'synthetic',
			toolCall,
			toolName,
			input: {},
			message: unreadableToolCallMessage(host, toolCall, toolName),
			isError: true,
			...(providerInput ? { inputFailure: unreadableCallFailure(toolCall) } : {}),
		}
	}

	const prepare = host.config.tools.prepareExecutionAsync ?? host.config.tools.prepareExecution
	const executePrepared = host.config.tools.executePrepared
	if (typeof prepare !== 'function' || typeof executePrepared !== 'function') {
		const resolved = await resolveCall(
			host,
			truncationRepair
				? {
						...toolCall,
						function: {
							...toolCall.function,
							name: truncationRepair.toolName ?? toolName,
							arguments: truncationRepair.arguments,
						},
						metadata: {},
					}
				: toolCall,
		)
		toolName = resolved.toolName
		if (!resolved.ok) {
			return {
				kind: 'synthetic',
				toolCall,
				toolName,
				input: {},
				message: resolved.message,
				isError: true,
				...(providerInput && !truncationRepair && resolved.inputFailure
					? { inputFailure: resolved.inputFailure }
					: {}),
			}
		}
		const preOutcome = await runPreToolHook(host, toolName, resolved.input, undefined, toolCall.id)
		if (preOutcome.kind === 'skip' || preOutcome.kind === 'error') {
			return {
				kind: 'synthetic',
				toolCall,
				toolName,
				input: preOutcome.input,
				message: preOutcome.output,
				isError: preOutcome.kind === 'error',
				...(preOutcome.kind === 'skip' ? { skipped: true as const } : {}),
			}
		}
		if (!host.config.authorizationGate) {
			return {
				kind: 'legacy',
				toolCall,
				toolName,
				input: preOutcome.input,
				...(providerInput && !truncationRepair && !preOutcome.modified && resolved.inputFailure
					? { inputFailure: resolved.inputFailure }
					: {}),
				...hookNotesOf(preOutcome),
			}
		}
		return {
			kind: 'synthetic',
			toolCall,
			toolName,
			input: preOutcome.input,
			message: `Tool "${toolName}" was not executed because its registry cannot bind authorization to one prepared input.`,
			isError: true,
		}
	}

	let raw = truncationRepair?.arguments ?? toolCall.function.arguments
	toolName = truncationRepair?.toolName ?? toolName
	let repairUsed = truncationRepair !== null
	let preparation: Awaited<ReturnType<typeof prepare>>
	for (;;) {
		signal.throwIfAborted()
		let parsed: unknown
		try {
			parsed = parseArguments(raw)
		} catch {
			const message = `Error: Invalid JSON in tool arguments for "${toolName}"`
			const repair =
				!repairUsed && host.config.repairToolCall
					? await requestRepair(host, toolCall, toolName, {
							reason: 'invalid_json',
							message,
						})
					: null
			if (repair) {
				repairUsed = true
				toolName = repair.toolName ?? toolName
				raw = repair.arguments
				continue
			}
			return {
				kind: 'synthetic',
				toolCall,
				toolName,
				input: {},
				message,
				isError: true,
				...(providerInput && !repairUsed ? { inputFailure: 'invalid_json' as const } : {}),
			}
		}

		try {
			preparation = await prepare.call(host.config.tools, toolName, parsed, signal)
			signal.throwIfAborted()
		} catch (err) {
			signal.throwIfAborted()
			// A name the registry does not hold gets the step's list, not the
			// registry's "Not found", which lists everything it holds.
			const message = isUnregistered(host, toolName)
				? `Error: ${unknownToolMessage(host, toolName)}`
				: `Error: Unknown or unavailable tool "${toolName}": ${toErrorMessage(err)}`
			const repair =
				!repairUsed && host.config.repairToolCall
					? await requestRepair(host, toolCall, toolName, {
							reason: 'unknown_tool',
							message,
						})
					: null
			if (repair) {
				repairUsed = true
				toolName = repair.toolName ?? toolName
				raw = repair.arguments
				continue
			}
			return {
				kind: 'synthetic',
				toolCall,
				toolName,
				input: parsed,
				message,
				isError: true,
				...(isUnregistered(host, toolName)
					? {
							facts: {
								kind: 'failure' as const,
								reason: 'unknown_tool' as const,
								subject: toolName,
							},
						}
					: {}),
			}
		}

		if (preparation.success) break
		const message = formatFailedToolOutput(preparation.result.output, preparation.result.error)
		const repair =
			!repairUsed && host.config.repairToolCall
				? await requestRepair(host, toolCall, toolName, {
						reason: 'schema_validation',
						message,
					})
				: null
		if (repair) {
			repairUsed = true
			toolName = repair.toolName ?? toolName
			raw = repair.arguments
			continue
		}
		return {
			kind: 'synthetic',
			toolCall,
			toolName,
			input: parsed,
			message,
			isError: true,
			...(providerInput && !repairUsed && preparation.inputFailure
				? { inputFailure: preparation.inputFailure }
				: {}),
			// The registry's typed reason (e.g. invalid arguments) is what a
			// host keys its short label on; the message alone is wording.
			...(preparation.result.facts ? { facts: preparation.result.facts } : {}),
		}
	}

	const preOutcome = await runPreToolHook(
		host,
		toolName,
		preparation.prepared.input,
		undefined,
		toolCall.id,
	)
	if (preOutcome.kind === 'skip' || preOutcome.kind === 'error') {
		return {
			kind: 'synthetic',
			toolCall,
			toolName,
			input: preOutcome.input,
			message: preOutcome.output,
			isError: preOutcome.kind === 'error',
			...(preOutcome.kind === 'skip' ? { skipped: true as const } : {}),
		}
	}

	if (preOutcome.modified) {
		const modified = await prepare.call(host.config.tools, toolName, preOutcome.input, signal)
		signal.throwIfAborted()
		if (!modified.success) {
			return {
				kind: 'synthetic',
				toolCall,
				toolName,
				input: preOutcome.input,
				message: formatFailedToolOutput(modified.result.output, modified.result.error),
				isError: true,
			}
		}
		preparation = modified
	}

	return {
		kind: 'ready',
		toolCall,
		toolName,
		input: preparation.prepared.input,
		prepared: preparation.prepared,
		...hookNotesOf(preOutcome),
	}
}

/** The hook answers a ready or legacy call carries forward, or nothing. */
function hookNotesOf(outcome: Extract<PreToolHookOutcome, { kind: 'continue' }>): {
	hook?: PreToolHookNotes
} {
	if (outcome.permission === undefined && outcome.context === undefined) return {}
	return {
		hook: {
			...(outcome.permission ? { permission: outcome.permission } : {}),
			...(outcome.context !== undefined ? { context: outcome.context } : {}),
		},
	}
}

function interpretPreToolResults(
	toolName: string,
	initialInput: unknown,
	results: readonly PluginHookResult[],
	requestHalt?: (reason: string) => void,
): PreToolHookOutcome {
	let currentInput = initialInput
	let modified = false
	let permission: PluginHookPermission | undefined
	const contexts: string[] = []
	/** `ask` outranks `allow`: the stricter answer is the one that stands. */
	const takePermission = (next: PluginHookPermission | undefined) => {
		if (next === undefined) return
		if (permission === undefined || (permission.decision === 'allow' && next.decision === 'ask')) {
			permission = next
		}
	}
	const withContext = (text: string): string =>
		contexts.length === 0 ? text : `${text}\n\n${hookNote(contexts)}`
	// The hooks ran side by side on the original input, and their answers are
	// combined here. The first refusal (or failure) in registration order is the
	// answer, whatever the others said; of several rewrites the last wins;
	// `ask` outranks `allow`; every context is kept; every request to stop is
	// passed on.
	let refusal: { kind: 'skip' | 'error'; text: string } | undefined
	for (const result of results) {
		switch (result.action) {
			case 'continue':
				takePermission(result.permission)
				if (result.context) contexts.push(result.context)
				if (result.halt) requestHalt?.(result.halt.reason)
				continue
			case 'modify':
				currentInput = result.input
				modified = true
				takePermission(result.permission)
				if (result.context) contexts.push(result.context)
				if (result.halt) requestHalt?.(result.halt.reason)
				continue
			case 'skip':
				if (result.context) contexts.push(result.context)
				if (result.halt) requestHalt?.(result.halt.reason)
				refusal ??= { kind: 'skip', text: skippedToolResultText(toolName, result.reason) }
				continue
			case 'error':
				refusal ??= { kind: 'error', text: `Error: ${result.message}` }
				continue
			case 'retry':
			case 'annotate':
			// There is no result to replace yet. Rejecting loudly beats
			// silently ignoring it: a hook author who returned this here
			// meant to redact something and would otherwise watch the secret
			// go through.
			case 'replace':
				throw new Error(
					`Plugin hook pre_tool_use returned unsupported action '${result.action}' for tool ${toolName}`,
				)
			default: {
				const _exhaustive: never = result
				throw new Error(`Unknown PluginHookResult: ${JSON.stringify(_exhaustive)}`)
			}
		}
	}
	if (refusal) {
		return {
			kind: refusal.kind,
			input: currentInput,
			output: refusal.kind === 'skip' ? withContext(refusal.text) : refusal.text,
		}
	}
	return {
		kind: 'continue',
		input: currentInput,
		modified,
		...(permission ? { permission } : {}),
		...(contexts.length > 0 ? { context: contexts.join('\n') } : {}),
	}
}

/**
 * Hook text, framed so the model reads it as what a configured hook said and
 * not as something the tool returned.
 */
export function hookNote(texts: readonly string[]): string {
	const joined = texts.join('\n')
	return `[Hook note]\n${boundHookContext(joined)}`
}

/**
 * Turn the call the model issued into a name and a parsed input, giving
 * a configured repairer one chance to fix it first.
 *
 * Exactly one chance: a repairer that produces a call which is still
 * broken will not do better on a second look, and an unbounded loop
 * here is a hang rather than a degradation.
 *
 * `invalid_json` stops the call here, and it stopped it before this
 * function existed too. So does an `unknown_tool` the registry confirms
 * it does not hold: the registry's own answer to that is "Not found",
 * listing every tool it has, where the model needs the ones this step can
 * call — see `unknownToolMessage`. `schema_validation`, and an unknown
 * tool on a registry that cannot say, merely OFFER the repair and
 * otherwise fall through to the registry, whose schema error already
 * ships a "Required: <field>: <type>" hint the model can self-correct
 * from.
 */
export async function resolveCall(
	host: ToolAdmissionHost,
	toolCall: ToolCall,
): Promise<
	| {
			ok: true
			toolName: string
			input: unknown
			inputFailure?: 'schema_validation'
	  }
	| {
			ok: false
			toolName: string
			message: string
			inputFailure?: 'invalid_json'
	  }
> {
	let toolName = toolCall.function.name
	let raw = toolCall.function.arguments

	for (let attempt = 0; ; attempt++) {
		const failure = inspectCall(host, toolName, raw)
		if (!failure) return { ok: true, toolName, input: parseArguments(raw) }

		const repair =
			attempt === 0 && host.config.repairToolCall
				? await requestRepair(host, toolCall, toolName, failure)
				: null

		if (!repair) {
			if (
				failure.reason === 'invalid_json' ||
				(failure.reason === 'unknown_tool' && isUnregistered(host, toolName))
			) {
				return {
					ok: false,
					toolName,
					message: failure.message,
					...(attempt === 0 && failure.reason === 'invalid_json'
						? { inputFailure: 'invalid_json' as const }
						: {}),
				}
			}
			return {
				ok: true,
				toolName,
				input: parseArguments(raw),
				...(attempt === 0 && failure.reason === 'schema_validation'
					? { inputFailure: 'schema_validation' as const }
					: {}),
			}
		}

		host.log.info('Repaired a malformed tool call', {
			[NAMZU.TURN_ID]: host.config.turnId,
			[GENAI.TOOL_NAME]: toolName,
			'namzu.runtime.reason': failure.reason,
			...(repair.toolName && repair.toolName !== toolName
				? { 'namzu.runtime.repaired_to': repair.toolName }
				: {}),
		})
		toolName = repair.toolName ?? toolName
		raw = repair.arguments
	}
}

/** The normalized unreadable flag covers both malformed and truncated arguments. */
export function unreadableCallFailure(toolCall: ToolCall): 'invalid_json' | 'input_truncated' {
	return toolCall.metadata?.inputError?.reason === 'malformed' ? 'invalid_json' : 'input_truncated'
}

export async function repairTruncatedCall(
	host: ToolAdmissionHost,
	toolCall: ToolCall,
	toolName: string,
): Promise<ToolCallRepair | null> {
	host.config.abortSignal.throwIfAborted()
	if (!host.config.repairToolCall) return null

	// Present the PARTIAL buffer, not the normalized `"{}"` — a repairer
	// handed an empty object has nothing to work from.
	const partial = toolCall.metadata?.partialArguments ?? ''
	const repair = await requestRepair(
		host,
		{ ...toolCall, function: { ...toolCall.function, arguments: partial } },
		toolName,
		{
			reason: 'invalid_json',
			message: unreadableToolCallMessage(host, toolCall, toolName),
		},
	)
	if (repair) {
		// Unreadable is not the same as cut off: the reason says which.
		host.log.info('Repaired a tool call whose arguments could not be read', {
			[NAMZU.TURN_ID]: host.config.turnId,
			[GENAI.TOOL_NAME]: toolName,
			'namzu.runtime.partial_length': partial.length,
			'namzu.runtime.input_error_reason': toolCall.metadata?.inputError?.reason ?? 'unknown',
		})
	}
	return repair
}

/**
 * What is wrong with this call, or `null` if nothing is.
 *
 * JSON is checked before the tool is looked up: an unparseable argument
 * string is broken regardless of which tool it was aimed at, and it is
 * the one problem the executor itself has to answer.
 */
function inspectCall(
	host: ToolAdmissionHost,
	toolName: string,
	raw: string,
): { reason: ToolCallRepairReason; message: string } | null {
	let parsed: unknown
	try {
		parsed = parseArguments(raw)
	} catch {
		return {
			reason: 'invalid_json',
			message: `Error: Invalid JSON in tool arguments for "${toolName}"`,
		}
	}

	const tool = host.config.tools.get?.(toolName)
	if (!tool) {
		// Either the model named a tool that does not exist, or this
		// registry does not implement `get`. A repairer gets offered both;
		// only the first is answered here, and with the step's list.
		return {
			reason: 'unknown_tool',
			message: isUnregistered(host, toolName)
				? `Error: ${unknownToolMessage(host, toolName)}`
				: `Error: Unknown tool "${toolName}"`,
		}
	}

	// A registry that hands back a tool with no schema has nothing to
	// validate against; that is not a repairable condition, just an
	// unvalidatable one.
	const validation = tool.inputSchema?.safeParse(parsed)
	if (validation && !validation.success) {
		return {
			reason: 'schema_validation',
			message: `Error: Invalid arguments for "${toolName}": ${validation.error.issues
				.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
				.join('; ')}`,
		}
	}

	return null
}

/** The registry says it does not hold this name — not merely that it cannot look it up. */
export function isUnregistered(host: ToolAdmissionHost, toolName: string): boolean {
	return typeof host.config.tools.has === 'function' && !host.config.tools.has(toolName)
}

async function requestRepair(
	host: ToolAdmissionHost,
	toolCall: ToolCall,
	toolName: string,
	failure: { reason: ToolCallRepairReason; message: string },
): Promise<ToolCallRepair | null> {
	host.config.abortSignal.throwIfAborted()
	const repairToolCall = host.config.repairToolCall
	if (!repairToolCall) return null

	const tool = host.config.tools.get(toolName)
	try {
		const repair = await awaitWithAbort(
			Promise.resolve(
				repairToolCall({
					toolCall,
					reason: failure.reason,
					message: failure.message,
					...(tool
						? {
								tool,
								jsonSchema: tool.modelInputSchema ?? renderToolSchema(tool.inputSchema),
							}
						: {}),
					availableTools: host.config.tools.listNames(),
				}),
			),
			host.config.abortSignal,
		)
		host.config.abortSignal.throwIfAborted()
		return repair
	} catch (err) {
		host.config.abortSignal.throwIfAborted()
		// A broken repairer must not turn a recoverable tool error into a
		// failed turn: the original error is still a perfectly good answer
		// to give the model.
		host.log.error('repairToolCall threw — falling back to the original error', {
			[NAMZU.TURN_ID]: host.config.turnId,
			[GENAI.TOOL_NAME]: toolName,
			'exception.message': toErrorMessage(err),
		})
		return null
	}
}

/**
 * An empty arguments string means "no arguments", not "malformed" — the
 * shape a no-parameter tool arrives in.
 */
function parseArguments(raw: string): unknown {
	return JSON.parse(raw || '{}')
}

export function formatFailedToolOutput(
	output: string | undefined,
	error: string | undefined,
): string {
	const hasOutput = !!output && output.trim().length > 0
	// A tool that explained itself in its output and named no separate error
	// has said what went wrong once; a generic suffix would say it twice.
	if (hasOutput && error === undefined) return output
	const errorText = `Error: ${error ?? 'Tool execution failed'}`
	if (!hasOutput) return errorText
	return `${output}\n\n${errorText}`
}

/**
 * The message a call with unreadable arguments is answered with, built from
 * why they could not be read and from the tool the call named.
 */
export function unreadableToolCallMessage(
	host: ToolAdmissionHost,
	toolCall: ToolCall,
	toolName: string,
): string {
	return unreadableToolInputMessage(
		toolName,
		toolCall.metadata?.inputError,
		host.config.tools.get?.(toolName),
	)
}

/**
 * The most characters a call cut off after `length` of them should be told to
 * keep under: half of what arrived, rounded down to a figure that reads as a
 * budget, and always less than what arrived. `undefined` when that leaves
 * nothing to state.
 *
 * It used to be at least 100, whatever arrived, so a call the output limit cut
 * after 29 characters was told to keep them under 100: more than it had
 * already sent, which the limit had just refused.
 */
function ceilingBelow(length: number): number | undefined {
	const half = Math.floor(length / 2)
	const step = half >= 200 ? 100 : half >= 20 ? 10 : 1
	const ceiling = Math.floor(half / step) * step
	return ceiling >= 2 ? ceiling : undefined
}

/**
 * How much one call should carry, in the model's words, or `undefined` when
 * there is no number to give: after an output limit that left no figure worth
 * stating, to a tool that declares no large arguments.
 *
 * A tool that declares large arguments is given a budget for each of them.
 * After an output limit, any tool is told to keep its arguments under half of
 * what arrived ({@link ceilingBelow}): the whole of them for a tool that
 * declares none, and each declared budget lowered to that when it is larger,
 * since a budget the response could not hold would send the model straight
 * back into the cutoff. How to carry less (in parts, in a file) is the tool's
 * own `truncatedInputHint`: splitting is right for a file body and wrong for a
 * delegated prompt.
 */
function sizeAdvice(
	largeStringArguments: ToolDefinition['largeStringArguments'],
	error: ToolInputError,
): string | undefined {
	const lengthCutoff = error.finishReason === 'length'
	const ceiling = lengthCutoff ? ceilingBelow(error.length) : undefined
	// A length cutoff too short to leave any figure worth stating
	// (`ceilingBelow` under 4 characters) gives no budget to any tool,
	// declared or not. Falling through to a tool's full declared budget here
	// would tell a call cut after three characters to keep `content` under
	// 12000 of them: more than a budget, an invitation back into the same
	// cutoff, and a broken invariant (a call is always told less than what
	// arrived).
	if (lengthCutoff && ceiling === undefined) return undefined
	const declared = Object.entries(largeStringArguments ?? {}).filter(
		([, budget]) => Number.isFinite(budget) && budget > 0,
	)
	if (declared.length === 0) {
		return ceiling === undefined
			? undefined
			: `Send it again with less in one call: keep its arguments under ${ceiling} characters in all.`
	}
	const budgets = declared.map(
		([name, budget]) =>
			`\`${name}\` under ${Math.floor(Math.min(budget, ceiling ?? Number.POSITIVE_INFINITY))} characters`,
	)
	const list =
		budgets.length === 1
			? budgets[0]
			: `${budgets.slice(0, -1).join(', ')} and ${budgets[budgets.length - 1]}`
	return `Send it again with less in one call: keep ${list}.`
}

/**
 * The most output tokens a character the stream carried can account for.
 * Ordinary text runs well under one token per character; a rare CJK character
 * or an emoji can take two. Output beyond this bound for everything that was
 * streamed went somewhere the stream did not show.
 */
const MAX_TOKENS_PER_STREAMED_CHARACTER = 2

/**
 * Whether most of the response's output tokens went to output the stream did
 * not carry as text or arguments, and what to say about it, or `undefined`
 * when the usage says nothing of the kind (or there is none).
 *
 * A provider that streams no reasoning, or only an encrypted block or a
 * summary of it, still counts that reasoning against the output limit. Judged
 * by the characters that were streamed alone, a call the reasoning left no
 * room for looked like the call that filled the response, and was told to
 * shrink.
 *
 * The provider's own reasoning count decides when it gives one. Otherwise the
 * streamed characters are given the most tokens they could have taken, and
 * only output beyond that counts as unseen, so text that tokenizes densely is
 * never mistaken for hidden reasoning.
 */
function unseenOutput(error: ToolInputError): string | undefined {
	const total = error.outputTokens
	if (total === undefined || total <= 0) return undefined
	if (error.reasoningTokens !== undefined) {
		return error.reasoningTokens * 2 >= total
			? `${error.reasoningTokens} of the response's ${total} output tokens went to reasoning, so little of its limit was left for this call.`
			: undefined
	}
	const streamed = error.precedingLength + error.length
	const unseen = total - streamed * MAX_TOKENS_PER_STREAMED_CHARACTER
	return unseen * 2 >= total
		? `The response used ${total} output tokens, but only ${streamed} characters of text and tool arguments were streamed: most of its output went to reasoning or other output that is not shown, so little of its limit was left for this call.`
		: undefined
}

/**
 * What to tell the model about a call whose arguments could not be read.
 *
 * Each part answers one question, and a part with no answer is left out:
 * what happened (from `error`, which says cut off or malformed and why), and
 * what to do about it.
 *
 * - Malformed: send one valid JSON object, and the tool's own
 *   `malformedInputHint`, or its `validationErrorHint` when it declares no
 *   `malformedInputHint`: the required shape is what a model that could not
 *   write valid JSON for this tool needs to see, and a tool that states it
 *   for a rejected call should not have to state it twice. Never size
 *   advice: size does not fix JSON.
 * - Cut off by the output limit: first, which part of the response filled it.
 *   When the provider's usage shows that most of the output went to
 *   reasoning, or to anything else the stream did not carry
 *   ({@link unseenOutput}), the model is told that, and to reason less or
 *   split the work: the call did not fill the response. Otherwise the
 *   response is what the stream carried: what came before the call
 *   (`precedingLength`) and the call itself (`length`). A call that was less
 *   than half of that did not fill it; what came before it did, and the model
 *   is told to send less before it, with no advice about the call. Otherwise
 *   the call itself is to carry less: {@link sizeAdvice}, and the tool's
 *   `truncatedInputHint`.
 * - Cut off by the context window (`finishDetail: 'context_window'`): the
 *   call is to carry less, {@link sizeAdvice} and the tool's
 *   `truncatedInputHint`, with nothing about reasoning or what came before
 *   it: the window is the conversation's length, not this response's.
 * - Cut off by the connection dropping: no size and no hint. The call did not
 *   come near any limit, so it is to be sent again unchanged.
 * - Stopped by a content filter: no advice. Sending less does not get past a
 *   filter.
 *
 * A call recorded before the reason was kept has no `error` and gets the
 * plain statement that its arguments were unreadable, and no hint, since
 * which one applies is not known.
 */
export function unreadableToolInputMessage(
	toolName: string,
	error: ToolInputError | undefined,
	tool?: Pick<
		ToolDefinition,
		'truncatedInputHint' | 'malformedInputHint' | 'validationErrorHint' | 'largeStringArguments'
	>,
): string {
	const parts: string[] = []
	const hint = (text: string | undefined) => {
		const trimmed = text?.trim()
		if (trimmed) parts.push(trimmed)
	}
	if (!error) {
		parts.push(
			`Error: The arguments for "${toolName}" could not be read as JSON. The tool was NOT executed. Send the call again with complete, valid JSON arguments.`,
		)
	} else if (error.reason === 'malformed') {
		const where =
			error.offset !== undefined && !/\bposition \d+/.test(error.parseError)
				? ` at character ${error.offset}`
				: ''
		parts.push(
			`Error: The arguments for "${toolName}" were not valid JSON (${error.parseError}${where}; ${error.length} characters in all). The tool was NOT executed. Send the call again with its arguments as one valid JSON object.`,
		)
		hint(tool?.malformedInputHint?.trim() ? tool.malformedInputHint : tool?.validationErrorHint)
	} else {
		const contextWindow = error.finishReason === 'length' && error.finishDetail === 'context_window'
		const cause = contextWindow
			? "the response filled the model's context window"
			: error.finishReason === 'length'
				? 'the response reached its output token limit'
				: error.finishReason === 'content_filter'
					? "the provider's content filter stopped the response"
					: 'the connection dropped'
		parts.push(
			`Error: The call to "${toolName}" was cut off: ${cause} after ${error.length} characters of its arguments, before they were complete. The tool was NOT executed.`,
		)
		// Only the output limit is shared between reasoning, text and the
		// call. A full context window is the conversation's length: what the
		// response spent on what does not change it, and less in the call is
		// the one thing that helps.
		const unseen =
			error.finishReason === 'length' && !contextWindow ? unseenOutput(error) : undefined
		if (unseen) {
			parts.push(
				unseen,
				'Send the call again after less reasoning, or split the work into smaller steps that each need less of it.',
			)
		} else if (
			error.finishReason === 'length' &&
			!contextWindow &&
			error.length < error.precedingLength
		) {
			parts.push(
				`${error.precedingLength} of the ${error.precedingLength + error.length} characters the response streamed came before this call, so send the call again with less before it in the same response.`,
			)
		} else if (error.finishReason === 'length') {
			parts.push(sizeAdvice(tool?.largeStringArguments, error) ?? 'Send the call again.')
			hint(tool?.truncatedInputHint)
		} else if (error.finishReason !== 'content_filter') {
			// The transport ended the response, not a limit: the call may have been
			// well inside any budget, so no size is named and the call is not to
			// change. Sending the same call again is the whole remedy.
			parts.push('Nothing was wrong with the call. Send the same call again, unchanged.')
		}
	}
	return parts.join(' ')
}
