import { createHash } from 'node:crypto'
import { type Span, SpanStatusCode } from '@opentelemetry/api'
import {
	extractFromAssistantMessage,
	extractFromUserMessage,
} from '../../../compaction/extractor.js'
import { estimateMessageTokens } from '../../../compaction/token-estimate.js'
import { EDIT_TOOLS } from '../../../constants/compaction/index.js'
import {
	AUTO_CONTINUATION_USER_MESSAGE,
	REASONING_CUT_USER_MESSAGE,
	REFUSED_REPLY_CALL_RESULT,
	REFUSED_REPLY_RETRY_MESSAGE,
} from '../../../constants/continuation.js'
import { CHARS_PER_TOKEN } from '../../../constants/limits.js'
import {
	DEFAULT_STRUCTURED_OUTPUT_RETRIES,
	STRUCTURED_OUTPUT_REPROMPT,
} from '../../../constants/tools/index.js'
import { withStreamedMessageIdentity } from '../../../manager/session/streamed-message-identity.js'
import { renderSkillsSection } from '../../../persona/assembler.js'
import { modelReadsImages, resolveProviderCapabilities } from '../../../provider/capabilities.js'
import { collectChatCompletion } from '../../../provider/collect-chat-completion.js'
import { renderToolSchema } from '../../../registry/tool/schema.js'
import { formatCompletionNotification } from '../../../scheduler/completion-inbox.js'
import {
	GENAI,
	NAMZU,
	agentIterationSpanName,
	parentContext,
} from '../../../telemetry/attributes.js'
import { getTracer } from '../../../telemetry/runtime-accessors.js'
import { STRUCTURED_OUTPUT_TOOL_NAME } from '../../../tools/builtins/structuredOutput.js'
import { SESSION_GOAL_TOOL_NAMES } from '../../../tools/goal/index.js'
import { HAND_BACK_TOOL_NAME, parseHandBack } from '../../../tools/hand-back/index.js'
import type { ToolManager } from '../../../toolsets/manager.js'
import { RECALLED_MEMORY_ENTRY_KEY, recalledMemoryIds } from '../../../turn/memory-recall.js'
import { type CostInfo, type TokenUsage, promptSizeOf } from '../../../types/common/index.js'
import { NamzuError } from '../../../types/errors/index.js'
import type { MessageId, SessionId, TurnId } from '../../../types/ids/index.js'
import {
	type Message,
	type ToolCall,
	type UserMessage,
	createAssistantMessage,
	createRuntimeContextMessage,
	createSystemMessage,
	createToolMessage,
	turnContextEntries,
	turnContextKey,
} from '../../../types/message/index.js'
import { classifyProviderError, readOutputOverflow } from '../../../types/provider/errors.js'
import type { ChatCompletionResponse, ReasoningEffort } from '../../../types/provider/index.js'
import type { AnswerReview, AnswerReviewContext } from '../../../types/session/answer-review.js'
import type { HandBack } from '../../../types/session/hand-back.js'
import type {
	RecalledMemory,
	SessionEvent,
	StepFailure,
	StepProvenance,
	StepResult,
	StopReason,
	TurnOutcome,
} from '../../../types/session/index.js'
import type { LLMToolSchema } from '../../../types/tool/index.js'
import { toErrorMessage } from '../../../utils/error.js'
import { stableDigest } from '../../../utils/hash.js'
import { generateMessageId } from '../../../utils/id.js'
import { parseStructuredResultJson } from '../../../utils/structured-result-json.js'
import { type BudgetNudgeStage, budgetNudgeStage, budgetNudgeText } from '../budget-nudge.js'
import { createCallbackInference } from '../callback-inference.js'
import { SandboxAcquisitionStopped } from '../deferred-sandbox.js'
import { deliverDurableInbound } from '../durable-inbound.js'
import type { ToolCallOutcome } from '../executor.js'
import { projectObservationContext } from '../observation-context.js'
import { framePastedMessages } from '../pasted-frames.js'
import { applyLifecycleHookResults, lastAssistantMessageField } from '../plugin-hooks.js'
import {
	type RequestContextSnapshot,
	diffRequestContext,
	snapshotRequestContext,
} from '../request-context.js'
import { withInterruptedRequestsMarked } from '../request-interrupted-turns.js'
import {
	type RequestImageIdentity,
	markProviderRejectedImage,
	projectRequestRichContent,
	resolveMaxRequestRichContentBytes,
} from '../request-rich-content.js'
import { withoutVoidAssistantTurns } from '../request-void-turns.js'
import { formatSteeringNote, isOperatorUserMessage } from '../steering.js'
import { CompletionAudit } from '../turn/completion-audit.js'
import { type OutcomeCall, OutcomeLedger, type PendingOutcomeCall } from '../turn/outcome-ledger.js'
import {
	FORCED_STEP_MESSAGE,
	REASONING_CAPPED_MESSAGE,
	REASONING_CAPPED_REPORT_MESSAGE,
	REASONING_ONLY_MESSAGE,
	StallMonitor,
	asksQuestion,
	callChangedState,
	callMadeProgress,
	isSetAsideTool,
	reasoningCapChars,
} from '../turn/stall-monitor.js'
import { effortForModel } from './effort-clamp.js'
import { parseNativeCandidate } from './native-output.js'
import {
	drainArrivedTaskCompletions,
	holdForOutstandingWork,
	settleOutstandingWork,
} from './outstanding-work.js'
import { runAdvisoryPhase } from './phases/advisory.js'
import { runIterationCheckpoint } from './phases/checkpoint.js'
import { compactionBreaker, estimateRefillTokens } from './phases/compaction-breaker.js'
import {
	AUTOMATIC_COMPACTION_FAILED,
	OVERFLOW_RELIEF_LIMIT,
	activeContextWindow,
	clearCompactionErrorNote,
	compactionErrorNote,
	measureContext,
	relieveOverflow,
	runCompactionCheck,
	runStaleResultClear,
	stopOnRefill,
} from './phases/compaction.js'
import { runHandoffPause } from './phases/handoff.js'
import type { IterationContext } from './phases/index.js'
import { runPlanGate } from './phases/plan.js'
import { runToolReview } from './phases/tool-review.js'
import { refreshWorkingMemory, splitWorkingMemoryForRequest } from './phases/working-memory.js'
import {
	type TextOnlyModelRecovery,
	type TextOnlyModelRefusal,
	streamWithProviderRejectedImageRecovery,
} from './provider-rejected-image.js'
import { appendRecordedContext } from './recorded-context.js'
import { digestRequestPrefix } from './request-prefix.js'
import { type MediaRemoval, RequestRepair } from './request-repair.js'
import { placeRequestContext } from './step-context.js'
import {
	type StepShaping,
	beforeStep,
	prepareStep,
	selectContextModel,
	stepContextMessage,
	workContext,
} from './step-shaping.js'
import { streamProviderTurn } from './stream-turn.js'

/** Notes a host may add before a turn ends (`TurnConfig.outcome.beforeEnd`) in one turn. */
const MAX_BEFORE_END_NOTES = 16

/** Capped steps in a row after which the per-step cap stops applying for the turn's next step. */
const MAX_CAPPED_STREAK = 3

type ReviewRequest = Pick<AnswerReviewContext, 'requestMessages' | 'latestUserMessage'>

/** A host reviewer is not the model transport, even when its cause is an HTTP failure. */
class AnswerReviewFailure extends NamzuError {
	constructor(cause: unknown) {
		super({
			code: 'unknown',
			message: `Answer review failed: ${toErrorMessage(cause)}`,
			retryable: false,
			details: { phase: 'answer-review' },
			cause,
		})
	}
}
export type { IterationContext } from './phases/index.js'
export type { PhaseSignal } from './phases/index.js'
export type { ToolReviewOutcome } from './phases/index.js'

/**
 * How many times an answer may be handed back before the turn stops.
 *
 * Bounded for the same reason the structured-output re-prompt is: a judge
 * that never accepts would otherwise spend the whole token budget
 * rediscovering that, and the turn would end on a budget error rather than
 * on the thing that actually went wrong.
 */
const DEFAULT_ANSWER_REVIEW_LIMIT = 3

/** Left unused when an output cap is shrunk to fit the window (reference: 1000). */
const OUTPUT_CAP_MARGIN_TOKENS = 1000
/** A shrunk output cap below this is not worth a call (reference floor: 3000). */
const MIN_OUTPUT_CAP_TOKENS = 3000

// Ending a turn changes the available actions, not the strength of its evidence.
// Use the same standard for warning closure and empty-completion recovery.
const CLOSING_RESPONSE_GUIDANCE =
	'Give a concise response using only what the available evidence supports. Attribute unverified statements to their source instead of presenting them as observed facts. If evidence is missing or conflicting, state what cannot be established. Do not claim unfinished work is complete. Do not request any more tool calls.'

export { awaitedJobGraceMs, settleGraceMs } from './outstanding-work.js'

/** One provider's model, as {@link IterationOrchestrator} remembers it. */
function textOnlyKey(providerId: string, model: string): string {
	return `${providerId}\u0000${model}`
}

export class IterationOrchestrator {
	private ctx: IterationContext
	private advisoryTurn:
		| {
				readonly iteration: number
				readonly requestMessages: readonly Message[]
				readonly response: Message
		  }
		| undefined

	/** Live only within its iteration; never joined by a guessed array offset. */
	getAdvisoryTurnContext():
		| import('../../../advisory/executor.js').AdvisoryTurnContext
		| undefined {
		const turn = this.advisoryTurn
		if (!turn || turn.iteration !== this.ctx.recorder.currentIteration) return undefined
		const start = this.ctx.recorder.messages.indexOf(turn.response)
		if (start < 0) return undefined
		return {
			iteration: turn.iteration,
			requestMessages: turn.requestMessages,
			subsequentMessages: this.ctx.recorder.messages.slice(start),
		}
	}
	/** Rejections so far. See {@link DEFAULT_ANSWER_REVIEW_LIMIT}. */
	private answerReviewAttempts = 0
	/**
	 * The last request envelope this turn recorded, so an unchanged one
	 * costs a hash and no event. Per RUNNER, not module-level: two turns in
	 * one process must not suppress each other's first envelope.
	 */
	private lastEnvelopeKey: string | undefined
	/** The previous request's context, so a pre-call hook is told what changed. */
	private previousRequestContext: RequestContextSnapshot | undefined

	private projectObservations(messages: Message[]): Message[] {
		const config = this.ctx.compactionConfig
		return config && config.strategy !== 'disabled' && config.deduplicateObservations !== false
			? projectObservationContext(
					messages,
					this.ctx.tools,
					config.preserveToolResultsFrom,
					(call, message) => this.ctx.toolExecutor.recordedObservationKey(call, message),
				)
			: messages
	}
	/** Rich tool blocks already reported; durable history is scanned every turn. */
	private readonly warnedRichToolResults = new Set<string>()
	/** What this run has learned about requests its provider rejects as invalid, and how to repair them. */
	private readonly requestRepair = new RequestRepair({
		debug: (message) => this.ctx.log.debug(message),
		onMediaRemoved: (removal) => this.noteMediaRemoved(removal),
		servedBy: () => this.ctx.servingMember?.(),
	})
	/**
	 * Provider and model pairs that refused a request for holding an image; they
	 * get none for the rest of the run. Keyed by both: one model id can be served
	 * by two members of a fallback chain, and only the one that refused is known.
	 */
	private readonly textOnlyModels = new Set<string>()

	/**
	 * The member a request for `model` goes to first. A fallback chain keeps
	 * serving from the member it last moved to, so that member, not the head,
	 * is the one whose reading of images counts.
	 */
	private servingModel(model: string): {
		readonly providerId: string
		readonly model: string
	} {
		const serving = this.ctx.servingMember?.()
		return {
			providerId: serving?.providerId ?? this.ctx.provider.id,
			model: serving?.model ?? model,
		}
	}

	/** Whether a request for `model` may carry images: the driver's catalogue and this run's own evidence agree. */
	/**
	 * The request rich-content budget, resolved each time it is read: the
	 * caller's `turnConfig` override if one was given, else what the provider
	 * serving now declares. Never written back into `turnConfig`, which would
	 * turn the first provider's declaration into an override that a resumed
	 * turn, a nested agent or a later provider then inherits.
	 */
	private richContentBudget(): number {
		return resolveMaxRequestRichContentBytes(
			this.ctx.turnConfig.maxRequestRichContentBytes,
			this.ctx.provider.capabilities?.maxRequestRichContentBytes,
		)
	}

	private modelReadsImages(model: string): boolean {
		const serving = this.servingModel(model)
		return (
			!this.textOnlyModels.has(textOnlyKey(serving.providerId, serving.model)) &&
			modelReadsImages(this.ctx.provider, model)
		)
	}

	/** What a request for `model` does when its model turns out to read text only. */
	private textOnlyRecovery(model: string): TextOnlyModelRecovery {
		return {
			servedBy: () => this.servingModel(model),
			onAccepted: (refused) => this.noteTextOnlyModel(refused),
		}
	}

	/**
	 * A provider refused a request for holding an image its model cannot read, and
	 * the retry without images was accepted. Stop sending images to it, and say so
	 * once, so the host can remember the model beyond this run.
	 */
	private async noteTextOnlyModel(refused: TextOnlyModelRefusal): Promise<void> {
		const key = textOnlyKey(refused.providerId, refused.model ?? '')
		if (this.textOnlyModels.has(key)) return
		this.textOnlyModels.add(key)
		const { providerId, model } = refused
		this.ctx.log.warn('Capability mismatch: the model cannot read images', {
			[GENAI.SYSTEM]: providerId,
			[GENAI.REQUEST_MODEL]: model ?? '',
		})
		await this.ctx.emitEvent?.({
			type: 'capability_warning',
			turnId: this.ctx.recorder.turnId,
			capability: 'vision',
			contentSource: 'history',
			providerId,
			...(model !== undefined ? { model } : {}),
			message: `Model '${model ?? 'unknown'}' on provider '${providerId}' refused a request that held an image, so images are left out of its requests. They stay in the conversation and are sent again to a model that reads them.`,
		})
	}
	/**
	 * The previous iteration held a `stopWhen` decision open for a worker.
	 *
	 * Set when the stop predicate fired and the turn took one extra turn to
	 * read a delegated result, so the turn that then ends the turn can report
	 * WHY it is over. Without it the outcome was right and the record was
	 * wrong: the turn stopped because the host said so and reported `end_turn`,
	 * and this repo carries thirteen `StopReason` values precisely so that a
	 * run which ends for a nameable reason names it.
	 *
	 * Lives for exactly one iteration — see the read-and-clear at the top of
	 * the loop, which is the only site that touches it besides the one that
	 * sets it.
	 */
	private stopDeferredForOutstandingWork = false
	/** The latest budget line this turn has recorded, so each stage is said once. */
	private budgetNudgeStage: BudgetNudgeStage = 0
	/** Nudges sent since the model last finished a call without hitting its output cap. */
	private outputContinuations = 0
	/** Watches the turn's steps for reasoning that piles up while nothing changes. */
	private readonly stallMonitor?: StallMonitor
	/** Holds the turn back once when it changed files and checked nothing afterwards. */
	private readonly completionAudit?: CompletionAudit
	/** What the turn changed and what checked it; see {@link OutcomeLedger}. Kept whether or not the host asked. */
	private readonly outcomeLedger: OutcomeLedger
	private beforeEndNotes = 0
	private outcomeHydrated = false
	/** The next step must call a tool, at low effort: set by the stall monitor or a capped step. */
	private forceActionNextStep = false
	/** Steps in a row cut at the per-step reasoning cap; past a few the cap stops applying. */
	private cappedStreak = 0
	/** A reply that held only reasoning was already answered with one more request. */
	private reasoningOnlyRetried = false
	/** A reply with nothing in it at all was already asked for again with the same request. */
	private emptyReplyRetried = false
	/**
	 * The model a refused request moved to. Once set it replaces the model the
	 * step asked for, for the rest of the turn: the request that was refused
	 * would only be refused again.
	 */
	private refusalPinnedModel: string | undefined
	/** The request has already been re-run on another model once this turn. */
	private refusalFallbackUsed = false
	/** The request has already been re-run on the same model once this turn. */
	private refusalRetryUsed = false
	/** The request has already been re-run once without its withheld recorded entries. */
	private refusalWithholdUsed = false
	/**
	 * `turn_end` (and, for a child, `subagent_stop`) fired when the model
	 * finished and no hook asked for more. `finalizeTurn` then does not fire
	 * them a second time.
	 */
	private turnEndFired = false
	/** A hook already kept this turn going once: it is asked again with `stop_hook_active`. */
	private stopHookActive = false
	/** End-of-turn refusals honoured since the last tool call. */
	private consecutiveHookRefusals = 0
	private readonly schemaFailures = new Map<string, number>()
	/** The cap was reached and its notice recorded; refusals are ignored for the rest of the turn. */
	private hookRefusalCapReached = false
	get turnEndHooksFired(): boolean {
		return this.turnEndFired
	}

	/**
	 * Fire `turn_end` (and `subagent_stop` for a child) at the point the model
	 * has finished, and read the answer.
	 *
	 * A hook that answers `skip` is refusing to let the turn end: its reasons
	 * are returned, joined, as feedback for the model. A hook that asks for the
	 * turn to halt wins over any such feedback (`takeHalt`). With nothing asked,
	 * the events have fired for this turn and the finalizer does not repeat them.
	 *
	 * Refusals are counted in a row (a tool call in between starts the count
	 * over). Once `maxHookRefusals` have been honoured the next one is not: the
	 * turn ends, with one notice that names the hook.
	 */
	private async *askStopHooks(): AsyncGenerator<SessionEvent, string | undefined> {
		const manager = this.ctx.pluginManager
		if (!manager) return undefined
		const recorder = this.ctx.recorder
		const feedback: string[] = []
		const refusers: string[] = []
		const emit = async (event: SessionEvent): Promise<void> => {
			if (event.type === 'plugin_hook_completed' && event.result.action === 'skip')
				refusers.push(String(event.pluginId))
			await this.ctx.emitEvent(event)
		}
		const ask = async (
			event: 'turn_end' | 'subagent_stop',
			extra: {
				parentSessionId?: SessionId
				parentTurnId?: TurnId
				agentType?: string
			},
		): Promise<void> => {
			const results = await manager.executeHooks(
				event,
				{
					sessionId: recorder.sessionId,
					turnId: recorder.turnId,
					...extra,
					...lastAssistantMessageField(recorder.messages),
					...(this.stopHookActive ? { stopHookActive: true } : {}),
					signal: this.ctx.abortController.signal,
				},
				emit,
			)
			applyLifecycleHookResults(event, results)
			for (const result of results) {
				if (result.action === 'skip') feedback.push(result.reason)
				if ((result.action === 'continue' || result.action === 'skip') && result.halt) {
					this.ctx.toolExecutor.requestHalt?.(result.halt.reason)
				}
			}
		}
		await ask('turn_end', {})
		yield* this.ctx.drainPending()
		if (this.ctx.parentSessionId !== undefined) {
			await ask('subagent_stop', {
				parentSessionId: this.ctx.parentSessionId,
				...(this.ctx.parentTurnId !== undefined ? { parentTurnId: this.ctx.parentTurnId } : {}),
				...(this.ctx.agentType !== undefined ? { agentType: this.ctx.agentType } : {}),
			})
			yield* this.ctx.drainPending()
		}
		// Once the cap has been reached, refusals stay ignored for the rest of the turn,
		// whatever a tool call does to the count; a halt was already passed on above.
		if (feedback.length === 0 || this.hookRefusalCapReached) {
			this.turnEndFired = true
			return undefined
		}
		const limit = this.ctx.turnConfig.maxHookRefusals ?? 0
		if (limit > 0 && this.consecutiveHookRefusals >= limit) {
			// The turn has been kept going `limit` times in a row. A hook that
			// still refuses is not going to stop; say so once, and let the turn end.
			this.turnEndFired = true
			if (!this.hookRefusalCapReached) {
				this.hookRefusalCapReached = true
				const names = [...new Set(refusers)]
				const who = names.length > 0 ? names.map((n) => `"${n}"`).join(', ') : 'A hook'
				recorder.pushMessage(
					createRuntimeContextMessage(
						`${who} asked for more before this turn could end ${limit} times in a row. Namzu is ending the turn anyway and will not honour further requests from it this turn.`,
						'hook-feedback',
					),
				)
				this.ctx.log.warn('Hook refusal limit reached — ending the turn', {
					[NAMZU.TURN_ID]: recorder.turnId,
					'namzu.runtime.limit': limit,
				})
			}
			return undefined
		}
		this.consecutiveHookRefusals++
		this.stopHookActive = true
		return feedback.join('\n')
	}

	/** One current input, independent of the compactable history array. */
	private latestUserMessage: UserMessage | undefined
	private initialDurableDelivered = false
	private resumedToolResults: readonly ToolCallOutcome[] = []
	private toolStructuredCounterHydrated = false

	constructor(ctx: IterationContext) {
		this.ctx = {
			...ctx,
			onSteeringDelivered: (text) => {
				this.rememberUserMessage(createRuntimeContextMessage(text, 'steering'))
			},
		}
		if (ctx.turnConfig.completionAudit === true) this.completionAudit = new CompletionAudit()
		this.outcomeLedger = new OutcomeLedger(ctx.turnConfig.outcome)
		ctx.checkpointMgr.setOutcomeSource?.(() => {
			this.hydrateOutcome()
			return this.outcomeLedger.recorded
				? (this.outcomeLedger.snapshot() as unknown as Record<string, unknown>)
				: undefined
		})
		if (ctx.turnConfig.reasoning?.stall !== false) {
			this.stallMonitor = new StallMonitor(ctx.turnConfig.reasoning?.stall || undefined)
		}
		ctx.checkpointMgr.setLatestUserMessageSource(() => this.latestUserMessage)
		ctx.checkpointMgr.setAnswerReviewAttemptsSource?.(() => this.answerReviewAttempts)
		ctx.checkpointMgr.setStructuredReviewAttemptsSource?.(() => this.structuredReviewAttempts)
		ctx.checkpointMgr.setNativeStructuredAttemptsSource?.(() => this.nativeStructuredAttempts)
		ctx.checkpointMgr.setToolStructuredAttemptsSource?.(() =>
			this.toolStructuredCounterHydrated
				? this.toolStructuredAttempts
				: (ctx.checkpointMgr.restoredToolStructuredAttempts ?? 0),
		)
		if (ctx.structuredOutput?.mode === 'native') {
			const limit = ctx.structuredOutput.maxRetries
			if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))
				throw new RangeError(
					'Native structuredOutput.maxRetries must be a nonnegative safe integer',
				)
		}
		if (
			ctx.structuredOutput?.mode !== undefined &&
			!['tool', 'native'].includes(ctx.structuredOutput.mode)
		)
			throw new RangeError('Unknown structuredOutput.mode')
		const maxReviews = ctx.structuredOutput?.maxReviews
		const retention = ctx.structuredOutput?.toolResultRetention
		if (retention !== undefined && !['receipt', 'durable'].includes(retention))
			throw new RangeError('Unknown structuredOutput.toolResultRetention')
		if (retention === 'durable' && ctx.structuredOutput?.mode === 'native')
			throw new RangeError('structuredOutput.toolResultRetention: durable requires tool mode')
		if (maxReviews !== undefined && (!Number.isSafeInteger(maxReviews) || maxReviews < 0))
			throw new RangeError('structuredOutput.maxReviews must be a nonnegative safe integer')
		if (
			ctx.maxAnswerReviews !== undefined &&
			(!Number.isSafeInteger(ctx.maxAnswerReviews) || ctx.maxAnswerReviews < 0)
		)
			throw new RangeError('maxAnswerReviews must be a nonnegative safe integer')
	}

	/**
	 * Check the exact post-budget request for tool-result shapes the active driver
	 * cannot carry. Initial capability negotiation cannot see results produced by
	 * a later tool turn, so this boundary runs immediately before every provider
	 * call. Keys are durable call/block coordinates, which prevents old history
	 * from warning again on every subsequent iteration.
	 */
	private async reportUnsupportedToolResults(messages: readonly Message[]): Promise<void> {
		const capabilities =
			this.ctx.providerCapabilities ?? resolveProviderCapabilities(this.ctx.provider)
		const images: string[] = []
		const documents: string[] = []
		for (const message of messages) {
			if (message.role !== 'tool' || !Array.isArray(message.content)) continue
			for (const [index, block] of message.content.entries()) {
				const key = `${message.toolCallId}:${index}:${block.type}`
				if (this.warnedRichToolResults.has(key)) continue
				if (block.type === 'image' && !capabilities.supportsToolResultImages) {
					images.push(key)
				}
				if (block.type === 'document' && !capabilities.supportsToolResultDocuments) {
					documents.push(key)
				}
			}
		}

		const report = async (
			keys: readonly string[],
			capability: 'vision' | 'documents',
			label: 'image' | 'document',
		): Promise<void> => {
			if (keys.length === 0) return
			const message = `Provider '${this.ctx.provider.id}' declares it cannot map ${label} tool results, but this request carries ${keys.length} new ${label} block(s). The model will receive the driver's explicit text fallback instead of that content.`
			if (this.ctx.strictCapabilities) {
				throw new NamzuError({
					code: 'capability_unavailable',
					message,
					details: {
						providerId: this.ctx.provider.id,
						capability,
						blockCount: keys.length,
					},
				})
			}
			for (const key of keys) this.warnedRichToolResults.add(key)
			this.ctx.log.warn('Capability mismatch: the provider cannot map rich tool results', {
				'namzu.capability.detail': message,
				[GENAI.SYSTEM]: this.ctx.provider.id,
				'namzu.runtime.rich_tool_result_count': keys.length,
			})
			await this.ctx.emitEvent({
				type: 'capability_warning',
				turnId: this.ctx.recorder.turnId,
				capability,
				contentSource: 'tool-result',
				providerId: this.ctx.provider.id,
				message,
			})
		}

		await report(images, 'vision', 'image')
		await report(documents, 'documents', 'document')
	}

	/**
	 * Adopt the turn's span after construction.
	 *
	 * The orchestrator is built before `query()` enters its generator body,
	 * which is where the turn span is created — so the parent cannot be a
	 * constructor argument without reordering setup around one field.
	 */
	setRootSpan(span: Span): void {
		this.ctx = { ...this.ctx, rootSpan: span }
	}

	/** Fresh input is recorded before guards; restored tool batches must finish first. */
	async deliverInitialDurable(): Promise<void> {
		if (this.initialDurableDelivered) return
		await deliverDurableInbound(
			this.ctx.recorder,
			this.ctx.durableInbound,
			this.ctx.abortController.signal,
		)
		this.initialDurableDelivered = true
	}

	/** A restored pending batch must answer every owned call before consuming its correction. */
	setResumedToolResults(results: readonly ToolCallOutcome[]): void {
		this.resumedToolResults = results
	}

	async *runLoop(): AsyncGenerator<SessionEvent> {
		const { turnConfig, recorder } = this.ctx
		const { model } = turnConfig
		const tracer = getTracer()
		// Initial durable input arrives before checkpoints, plan gates or inference.
		await this.deliverInitialDurable()
		// Resume hydration happens after construction, before the loop starts.
		this.latestUserMessage = this.ctx.checkpointMgr.restoredLatestUserMessage
		this.answerReviewAttempts = this.ctx.checkpointMgr.restoredAnswerReviewAttempts ?? 0
		this.structuredReviewAttempts = this.ctx.checkpointMgr.restoredStructuredReviewAttempts ?? 0
		this.nativeStructuredAttempts = this.ctx.checkpointMgr.restoredNativeStructuredAttempts ?? 0
		this.toolStructuredAttempts = this.ctx.checkpointMgr.restoredToolStructuredAttempts ?? 0
		this.toolStructuredCounterHydrated = true
		if (!this.latestUserMessage) {
			for (const message of recorder.messages) this.rememberUserMessage(message, false)
		}
		// The restored field can outlive the historical message it describes.
		// Only known post-checkpoint arrivals may supersede it, never an old
		// retained user turn encountered while scanning restored history.
		for (const message of this.ctx.resumedInput ?? []) this.rememberUserMessage(message)
		const resumedToolResults = this.resumedToolResults
		this.resumedToolResults = []
		await this.recordToolStructuredFailure(resumedToolResults, recorder.currentIteration)

		// What a recoverable failure pauses on when it lands before this
		// loop wrote a checkpoint of its own: without it a 429 on the first
		// request failed the turn, while the same 429 one request later
		// paused it. Taken after the intent above is known, so the
		// checkpoint names the message the turn is answering.
		await this.ctx.checkpointMgr.markLoopStart?.(recorder)

		// Context-overflow relief is a two-rung ladder per *stuck point*, not per
		// turn (at most two reactive compactions per
		// overflow): the first relief, then one deeper pass if the retry still
		// overflows.
		//
		// The limit exists so that an overflow that survives both rungs — an
		// irreducible prompt — stops instead of looping. It was never meant to
		// disarm the mechanism for the rest of the turn, which is what a
		// turn-scoped flag did: one relief at iteration 3 left iteration 40 to die
		// on an overflow with obvious moves left. The count is cleared by a turn
		// that actually succeeded, which is the evidence that the turn is no
		// longer stuck.
		let overflowReliefs = 0
		// The output cap a provider told us fits beside this prompt. One request's
		// worth: it is cleared by a call that went through.
		let outputCapOverride: number | undefined

		// A `finally` rather than a line at each exit, for the reason written
		// beside `iterSpan.end()` below: this loop leaves by eight `break`s,
		// two `return`s and a `throw`, and a rule every future edit has to
		// remember is a rule that gets forgotten — measured, it had been. Only
		// the ordinary final-answer exit consulted the inbox, so a turn that
		// ended on a terminal tool, a structured output or the host's
		// `stopWhen` settled over a finished worker's output and threw it away.
		// A `finally` also covers a generator abandoned by its consumer, which
		// no post-loop block reaches.
		try {
			// Restored exhaustion precedes plan gates and any auxiliary inference.
			if (this.stopForStructuredRetryExhaustion()) return
			const planSignal = yield* runPlanGate(this.ctx)
			if (planSignal === 'stop') return
			while (true) {
				if (this.ctx.abortController.signal.aborted) {
					recorder.setStopReason('cancelled')
					recorder.markCancelled()
					break
				}
				if (this.stopForStructuredRetryExhaustion()) break
				if (
					this.ctx.reviewAnswer &&
					this.answerReviewAttempts > (this.ctx.maxAnswerReviews ?? DEFAULT_ANSWER_REVIEW_LIMIT)
				) {
					recorder.setStopReason('answer_rejected')
					break
				}
				if (
					this.ctx.structuredOutput?.review &&
					this.structuredReviewAttempts >
						(this.ctx.structuredOutput.maxReviews ?? DEFAULT_ANSWER_REVIEW_LIMIT)
				) {
					recorder.setStopReason('answer_rejected')
					break
				}
				// Read AND clear, in that order, in this one place.
				//
				// The flag is set by the previous iteration and read by this
				// one, so a clear that ran before the read would wipe it
				// before anything could use it — the obvious spelling of
				// "clear it at the top" is the broken one. Taking the value
				// into a local first gives the flag a lifetime of exactly one
				// iteration, which is the property that makes this cheap: no
				// path has to remember to clear it, because the next iteration
				// does so whether or not anything read it, and there is no
				// path by which a stale deferral can reach a later turn.
				const stopWasDeferredForOutstandingWork = this.stopDeferredForOutstandingWork
				this.stopDeferredForOutstandingWork = false

				const guardResult = this.ctx.guard.beforeIteration(
					recorder,
					this.ctx.abortController.signal,
				)

				if (guardResult.shouldStop) {
					if (guardResult.isCancelled) {
						this.ctx.log.info('Turn cancelled by signal', {
							[NAMZU.TURN_ID]: recorder.turnId,
						})
						recorder.setStopReason('cancelled')
						recorder.markCancelled()
						break
					}

					const stopReason = guardResult.stopReason ?? 'end_turn'
					this.ctx.log.info('Guard enforcing stop', {
						[NAMZU.TURN_ID]: recorder.turnId,
						'namzu.runtime.stop_reason': stopReason,
						[NAMZU.ITERATION]: recorder.currentIteration,
						'namzu.runtime.input_tokens': recorder.tokenUsage.promptTokens,
						'namzu.runtime.output_tokens': recorder.tokenUsage.completionTokens,
					})
					// A hard stop has no budget left for another model request.
					// Closing prose is requested at the warning threshold while
					// headroom remains; the completed work is already in history.
					recorder.setStopReason(stopReason)
					break
				}

				// Consulted here, after the guard and BEFORE the iteration is
				// counted or the provider is called. `stopWhen` reads `steps`
				// and so can only speak after the step it disliked has already
				// run and been paid for; this is the seam a host with a live
				// rate limit or a revoked tenant actually needs.
				const veto = await beforeStep(this.stepShaping(), recorder.currentIteration + 1)
				// The hook may settle because its turn signal was aborted. Stop
				// before interpreting that settlement as a policy refusal or
				// counting an iteration that will never reach the provider.
				if (this.ctx.abortController.signal.aborted) {
					recorder.setStopReason('cancelled')
					recorder.markCancelled()
					break
				}
				if (veto) {
					// Namespaced. The un-namespaced keys elsewhere in this file are
					// the frozen inventory LOG-22 exists to drain; a new call site
					// has no reason to join it.
					this.ctx.log.info('Step refused by beforeStep', {
						[NAMZU.TURN_ID]: recorder.turnId,
						[NAMZU.ITERATION]: recorder.currentIteration + 1,
						'namzu.step.veto_reason': veto.reason,
					})
					recorder.setLastError(`beforeStep refused the next step: ${veto.reason}`)
					recorder.setStopReason('step_refused')
					break
				}

				const forceFinalize = guardResult.forceFinalize
				const iterationNum = recorder.incrementIteration()
				this.ctx.log.debug('Iteration started', {
					[NAMZU.TURN_ID]: recorder.turnId,
					[NAMZU.ITERATION]: iterationNum,
					[GENAI.REQUEST_MODEL]: model,
					'namzu.runtime.force_finalize': forceFinalize,
					'namzu.runtime.message_count': recorder.messages.length,
				})

				const iterationActivity = this.ctx.activityStore.create({
					type: 'llm_turn',
					description: `LLM iteration ${iterationNum}`,
				})
				if (iterationActivity) {
					this.ctx.activityStore.start(iterationActivity.id)
				}

				// Parent explicitly: this body is an async generator, so the
				// ambient context at resume time belongs to the CONSUMER, not to
				// whoever created the turn span. Without this every iteration
				// emits as its own root and a 20-turn run shows up as 21
				// disconnected traces.
				const iterSpan = tracer.startSpan(
					agentIterationSpanName(iterationNum),
					{},
					parentContext(this.ctx.rootSpan),
				)

				// Everything the step record needs, hoisted so the `catch` can
				// read whatever the iteration got as far as computing.
				//
				// The failure path is the one the ledger's own argument was
				// written for and the one it never reached: an iteration that
				// threw recorded a span exception and re-threw, so the turn with
				// no record was exactly the turn that went wrong. A reader could
				// not tell that from a turn that never happened.
				//
				// Declared as `let` with real initial values rather than left
				// undefined, because a failure BEFORE the snapshot below is
				// taken has spent nothing, and these are then exact. The success
				// path is untouched: the assignments inside the try still happen
				// where they always did, so compaction and the working-memory
				// refresh stay outside a successful step's window.
				let stepStartedAt = Date.now()
				let usageBefore: TokenUsage = { ...recorder.tokenUsage }
				let costBefore: CostInfo = { ...recorder.costInfo }
				let stepModel = model
				let stepMessageId: MessageId | undefined
				let stepResponse: ChatCompletionResponse | undefined
				let stepServedBy: StepProvenance | undefined

				try {
					// Tool spans for this turn belong under this iteration. Inside
					// the try rather than before it: a throw from any of these left
					// the span open, and an iteration span that never ends is a
					// trace that never closes — the export is incomplete for exactly
					// the turn that failed.
					this.ctx.toolExecutor.setParentSpan(iterSpan)

					iterSpan.setAttributes({
						[NAMZU.ITERATION]: iterationNum,
						[GENAI.CONVERSATION_ID]: recorder.sessionId,
						[NAMZU.TURN_ID]: recorder.turnId,
						[GENAI.REQUEST_MODEL]: model,
					})

					await this.ctx.emitEvent({
						type: 'iteration_started',
						turnId: recorder.turnId,
						iteration: iterationNum,
					})
					yield* this.ctx.drainPending()

					if (this.ctx.pluginManager) {
						const hookResults = await this.ctx.pluginManager.executeHooks(
							'iteration_start',
							{
								sessionId: recorder.sessionId,
								turnId: recorder.turnId,
								iteration: iterationNum,
								signal: this.ctx.abortController.signal,
							},
							this.ctx.emitEvent,
						)
						applyLifecycleHookResults('iteration_start', hookResults)
						yield* this.ctx.drainPending()
					}

					if (!forceFinalize) await this.deliverReminders(iterationNum)

					// Re-pin the working-memory block from ground truth at the primacy
					// edge BEFORE compaction runs (so the refreshed slot is what
					// compaction preserves). No-op when no provider is configured.
					await refreshWorkingMemory(this.ctx)
					// A turn that starts after the prompt cache lapsed installs a summary
					// written earlier, when one is ready and still valid, before the old
					// tool results are trimmed.
					if (iterationNum === 1 && this.ctx.compactionConfig?.clearStaleToolResultsAtStart) {
						await runCompactionCheck(this.ctx, { preparedOnly: true })
					}
					if (iterationNum === 1) await runStaleResultClear(this.ctx)
					await runCompactionCheck(this.ctx)
					yield* this.ctx.drainPending()
					if (this.stopForCompactionBreaker()) break

					// Cache discipline: keep the tools param byte-stable even on the
					// forced-final iteration and forbid tool use via tool_choice
					// 'none' instead. Dropping the tools array would invalidate the
					// entire prompt-cache prefix (tools render at position 0) and
					// risks a 400 because the history still carries
					// tool_use/tool_result blocks.
					// Snapshot the cumulative counters so the step can report ITS
					// own usage rather than the turn total.
					stepStartedAt = Date.now()

					// Shape this step before calling the model. `stopWhen` decides
					// whether to keep going; this decides HOW. No-op when the host
					// supplied no hook.
					// Render request-only contributions once before preparation. Their
					// estimated cost reduces every stage's headroom, and the same text
					// reaches the provider even if a stage changes external state.
					// A live toolset may have gained or lost tools since the catalogue was
					// written at the start of the run (an MCP server that connected late).
					// Say so in the conversation, once, instead of leaving them invisible.
					const toolChange = this.ctx.tools.refresh?.()
					if (toolChange) {
						const change = this.ctx.tools.describeChange(toolChange)
						if (change)
							appendRecordedContext(
								recorder,
								[{ key: 'tools-changed', text: change }],
								this.ctx.log,
							)
					}
					// Before the limit ends the run, say so once per stage. Recorded, so
					// the model keeps reading it, and only after the guard has passed
					// this call: a run that is about to be stopped has no call to spend.
					const budgetLeft = this.ctx.guard.budgetLeft(iterationNum - 1)
					const budgetStage = budgetNudgeStage(budgetLeft)
					if (budgetStage > this.budgetNudgeStage) {
						this.budgetNudgeStage = budgetStage
						const text = budgetNudgeText(budgetLeft, budgetStage)
						if (text) appendRecordedContext(recorder, [{ key: 'budget-nudge', text }], this.ctx.log)
					}
					const contextSections =
						this.ctx.promptContributions?.render('context', { iteration: iterationNum }) ?? []
					const deferredMcpHints =
						this.ctx.showDeferredToolContext !== false
							? this.ctx.tools.snapshotUntrustedDeferredContext()
							: undefined
					const pricedContextText = [
						...contextSections,
						...(deferredMcpHints?.all ? [deferredMcpHints.all] : []),
					].join('\n\n')
					const shaping: StepShaping = {
						...this.stepShaping(),
						requestContextTokens: pricedContextText
							? estimateMessageTokens(stepContextMessage(pricedContextText)) +
								Math.ceil(
									((deferredMcpHints?.maxRenderedChars ?? 0) -
										(deferredMcpHints?.all.length ?? 0)) /
										CHARS_PER_TOKEN,
								)
							: 0,
					}
					const contextModelBeforePreparation = this.ctx.contextModel ?? model
					const step = await prepareStep(shaping, iterationNum)
					// Preparation inference belongs to the turn, not the main-model step.
					usageBefore = { ...recorder.tokenUsage }
					costBefore = { ...recorder.costInfo }
					stepModel = this.refusalPinnedModel ?? step.model ?? model
					await selectContextModel(shaping, stepModel)
					// Preserve post-compaction preparation/recall semantics. A changed
					// model needs a second check against its own window; never replay
					// host preparation effects merely to rebuild its request guidance.
					if (stepModel !== contextModelBeforePreparation) await runCompactionCheck(this.ctx)
					// Publish context edits before entering a possibly slow provider.
					yield* this.ctx.drainPending()
					if (this.stopForCompactionBreaker()) break

					const stepAllowedTools = step.allowedTools ?? this.ctx.allowedTools
					const deferredMcpContext = deferredMcpHints?.forNames(stepAllowedTools) ?? ''
					const contextText = [
						...contextSections,
						...(deferredMcpContext ? [deferredMcpContext] : []),
					].join('\n\n')
					const llmTools = this.ctx.tools
						.toLLMTools(stepAllowedTools)
						.filter(
							(tool) =>
								this.ctx.structuredOutput?.mode !== 'native' ||
								tool.function.name !== STRUCTURED_OUTPUT_TOOL_NAME,
						)
					this.stepCannotChange = this.toolsCannotChange(llmTools)
					// The same list the request was built from now also bounds what
					// may run. Narrowing only the request left the restriction
					// presentational — the model was shown fewer tools and could
					// still call any of them by name.
					this.ctx.toolExecutor.setStepAllowedTools(stepAllowedTools)
					const enforceToolInputSchema = enforcedModelInputToolNames(this.ctx.tools, llmTools)
					stepModel = this.refusalPinnedModel ?? step.model ?? model

					// The closing directive is appended LAST, after every piece of
					// request-only context below, so it is the final thing the model
					// reads on a forced-final step.
					const closingDirective = forceFinalize
						? createRuntimeContextMessage(
								`[SYSTEM] You are approaching your resource limits. ${CLOSING_RESPONSE_GUIDANCE}`,
								'limit-finalization',
							)
						: undefined
					// What the step asked to have kept in the conversation joins the
					// history now, after its last message, so this request and every
					// later one begin with it. Nothing is inserted ahead of a message
					// that is already recorded.
					const recalled: RecalledMemory[] = []
					appendRecordedContext(recorder, step.recordedContext, this.ctx.log, undefined, (item) =>
						recalled.push(...(item.recalledMemories ?? [])),
					)
					if (recalled.length > 0)
						await this.ctx.emitEvent?.({
							type: 'memory_recalled',
							turnId: recorder.turnId,
							memories: recalled,
						})
					const withheld = this.ctx.withheldKeys
					// A withheld key is left out of the request only: the history keeps
					// its entries, so a later turn or a restore still has them.
					const baseMessages =
						withheld && withheld.size > 0
							? recorder.messages.filter((message) => {
									const key = turnContextKey(message)
									return key === undefined || !withheld.has(key)
								})
							: recorder.messages

					// Step guidance is appended to the REQUEST, never pushed onto
					// the turn's history: it applies to this step only, and pushing
					// it would accumulate one stale instruction per iteration.
					// Copy before it crosses the provider boundary. `recorder.messages`
					// is the LIVE run array, and the loop pushes onto it after the
					// call returns — so a driver that retains what it was handed
					// (to log it, cache it, or replay it on retry) watched its own
					// input grow new turns underneath it. A capture provider in the
					// estate recorded every turn as identical to the last for
					// exactly this reason. Shallow is enough: the defect is array
					// mutation, and per-iteration this is trivial next to the model
					// call it precedes.
					// A step's skills and its guidance ride the same ephemeral
					// system message. A driver may move it before history; changing
					// system guidance can therefore affect prefix caching. Observations
					// that need no system authority use step.context below.
					// `renderSkillsSection` already answers null for an empty list, so
					// there is no length check here — a second guard for the same
					// case is one more thing to keep in agreement with the first.
					const stepSkills = step.skills ? renderSkillsSection([...step.skills]) : null
					// A supervision change is request-only context, and for the
					// same reason: it applies to what happens next, not to the
					// run's history. The model plans around how closely it is being
					// watched — a turn that silently stops asking a human leaves it
					// batching destructive calls it expects to be reviewed, and one
					// that silently starts leaves it waiting on permission nobody
					// is left to give.
					//
					// Read-and-CLEAR, so it is said exactly once. Repeating it
					// every iteration would read as supervision moving again on
					// each turn.
					const policyChange = this.ctx.takeApprovalPolicyChange?.()
					const policyNotice = policyChange
						? `Approval policy changed from "${policyChange.from}" to "${policyChange.to}" (${policyChange.reason}). Tool calls from here on are reviewed under the new policy.`
						: null
					// State that changed during the turn, reported once per turn.
					// `turn` contributions are recomputed here, not fixed when the
					// run's prompt is assembled. They retain system authority and
					// may affect caching just like the other system contributions.
					const turnSections =
						this.ctx.promptContributions?.render('turn', {
							iteration: iterationNum,
						}) ?? []

					// Request-only context: observations that need no system
					// authority and change from request to request. They ride
					// runtime-context messages of kind `step-context`, most of them after the
					// history, which every driver keeps there and a caching driver
					// ends its breakpoint before — so a changed pin or a new turn
					// snapshot costs its own tokens, not a re-read of the history.
					// The working-memory slot keeps its place in the turn's history
					// (compaction preserves it there) and leaves the request's
					// system run here.
					const workingMemory = splitWorkingMemoryForRequest(baseMessages)
					const stepPreamble = [step.system, stepSkills, ...turnSections]
						.filter(Boolean)
						.join('\n\n')
					const requestHistory = stepPreamble
						? [...workingMemory.history, createSystemMessage(stepPreamble)]
						: [...workingMemory.history]
					if (workingMemory.context) requestHistory.push(workingMemory.context)
					// After the history, never ahead of it: a system message in front
					// of the conversation moves the prefix every cached request shares,
					// and a mode change would re-key the whole conversation.
					if (policyNotice) requestHistory.push(stepContextMessage(policyNotice))
					const projected = projectRequestRichContent(
						// After the empty entries are dropped: an interrupted turn can leave
						// one behind, and it answered nothing.
						withInterruptedRequestsMarked(
							withoutVoidAssistantTurns(
								this.projectObservations(framePastedMessages(requestHistory)),
							),
						),
						this.richContentBudget(),
						{ imagesReadable: this.modelReadsImages(stepModel) },
					)
					// Request-only data (the context contributions, notes about the
					// search, the work context) goes last on every call, after the
					// whole history, so the history a caching driver reads never
					// changes shape from one call to the next. What a step wants
					// kept is recorded in the history above instead. The short
					// reminders and notices follow it.
					const messages = [...projected]
					// What the loop learns about files and finished work holds until it
					// changes, so it is recorded, after the history as it stands, and
					// carried in this request where it will sit in the next one's history.
					const work = workContext(shaping, projected, iterationNum, step)
					const recordedNow = appendRecordedContext(recorder, work.recorded, this.ctx.log)
					placeRequestContext(
						messages,
						recordedNow,
						// The working-memory block and the policy notice already end the
						// request; the entries just recorded belong ahead of them.
						(workingMemory.context ? 1 : 0) + (policyNotice ? 1 : 0),
						[
							...[contextText, step.context]
								.filter((text): text is string => Boolean(text))
								.map(stepContextMessage),
							...work.requestOnly,
						],
					)
					if (closingDirective) messages.push(closingDirective)
					await this.reportUnsupportedToolResults(messages)
					yield* this.ctx.drainPending()

					// What the model is about to be ASKED, recorded when it
					// changed. `turn_started` carries one system prompt and tool
					// schemas never reached the transcript at all — while
					// `prepareStep` rewrites the system text, narrows the tool
					// list or swaps the model, and a step's skills ride the
					// ephemeral preamble above. So a transcript showed one
					// question for a turn that had asked several.
					//
					// Emitted only on a change: the digest is compared against
					// the last one this turn recorded, so the common case costs
					// one hash and nothing else. Copying an unchanged system
					// prompt every iteration is the fastest way to make a
					// durable log too large to read.
					const envelope = {
						model: stepModel,
						// Read off `messages`, which is what the request is actually
						// built from — including the ephemeral preamble. Recomputing
						// it from the turn's history would describe a request nobody
						// sent the moment the two diverge.
						systemPrompt: messages
							.filter((m) => m.role === 'system')
							.map((m) => String(m.content))
							.join('\n\n'),
						toolNames: llmTools.map((t) => t.function.name),
						// Over the SCHEMAS, sorted. A name list cannot see a tool
						// whose schema body changed while its name did not, which
						// is the change most likely to alter what the model does.
						toolSchemaDigest: stableDigest(
							[...llmTools].sort((a, b) => (a.function.name < b.function.name ? -1 : 1)),
						),
					}
					const envelopeKey = stableDigest(envelope)
					if (envelopeKey !== this.lastEnvelopeKey) {
						this.lastEnvelopeKey = envelopeKey
						await this.ctx.emitEvent?.({
							type: 'request_envelope',
							turnId: recorder.turnId,
							iteration: iterationNum,
							...envelope,
							toolNames: Object.freeze([...envelope.toolNames]),
						})
					}

					if (this.ctx.pluginManager) {
						const snapshot = snapshotRequestContext(messages)
						const context = Object.freeze({
							snapshot,
							...(this.previousRequestContext
								? {
										change: diffRequestContext(this.previousRequestContext, snapshot),
									}
								: {}),
						})
						this.previousRequestContext = snapshot
						const hookResults = await this.ctx.pluginManager.executeHooks(
							'pre_llm_call',
							{
								sessionId: recorder.sessionId,
								turnId: recorder.turnId,
								iteration: iterationNum,
								signal: this.ctx.abortController.signal,
								// Built inside the guard: a turn with no plugins installed
								// pays nothing for a projection nobody reads.
								request: Object.freeze({
									context,
									model: stepModel,
									// Copied per turn, not handed over live: these are the
									// run's own message objects, and a hook writing into
									// one would edit the history the turn is about to send.
									messages: Object.freeze(messages.map((m) => Object.freeze({ ...m }))),
									toolNames: Object.freeze(llmTools.map((t) => t.function.name)),
									temperature: step.temperature ?? turnConfig.temperature,
									maxTokens:
										outputCapOverride ?? step.maxResponseTokens ?? turnConfig.maxResponseTokens,
								}),
							},
							this.ctx.emitEvent,
						)
						applyLifecycleHookResults('pre_llm_call', hookResults)
						yield* this.ctx.drainPending()
					}

					// Phase 4 (ses_001-tool-stream-events): consume the
					// streaming response natively, emitting message and
					// tool-input lifecycle events as deltas arrive. The
					// helper yields SessionEvents through drainPending() so SSE
					// consumers see live progress; its return value is the
					// aggregated `ChatCompletionResponse` for the legacy
					// downstream paths (assistantMsg construction, working
					// state extraction, telemetry attribute stamping).
					//
					// The message id is minted HERE, immediately before the call
					// that announces it,
					// rather than inside that call. The return value never arrives
					// when the stream throws, so a step recorded from the catch
					// could otherwise never name the message — and a stream that
					// died part-way has already emitted both `message_started` and
					// `message_completed` under this id, which is the trail a
					// reader wants most on exactly that turn.
					// A step the loop forces to act runs at low effort with a tool call
					// required, for this step only. Low is used only where the model
					// is known to offer it; effort is refused, not clamped.
					const forcedAction = this.forceActionNextStep && !forceFinalize && llmTools.length > 0
					this.forceActionNextStep = false
					stepMessageId = generateMessageId()
					const requestedMember = this.ctx.servingMember?.() ?? {
						index: 0,
						providerId: this.ctx.provider.id,
					}
					const requestedRoute: StepProvenance = {
						providerId: requestedMember.providerId,
						model: requestedMember.model ?? stepModel,
						chainIndex: requestedMember.index,
					}
					// The turn's effort was chosen for the turn's own model. A request
					// moved to another model (a refusal fallback, a live pick) carries
					// the nearest level that model offers, for this request only.
					let requestEffort = turnConfig.effort
					if (requestEffort && stepModel !== model) {
						requestEffort = effortForModel(
							this.ctx.provider,
							stepModel,
							requestEffort,
							turnConfig.thinking,
						)
						if (requestEffort !== turnConfig.effort) {
							this.ctx.log.debug('Effort lowered to a level this model offers', {
								'namzu.runtime.model': stepModel,
								'namzu.runtime.effort_requested': turnConfig.effort,
								'namzu.runtime.effort_used': requestEffort,
							})
						}
					}
					// A forced action step runs at low effort, where the model is known
					// to offer it; effort is refused, not clamped.
					const offeredEfforts = this.ctx.provider.reasoningEffortLevelsFor?.(stepModel)
					const stepEffort: ReasoningEffort | undefined =
						forcedAction && requestEffort && (offeredEfforts?.includes('low') ?? false)
							? 'low'
							: requestEffort
					// A guard's action step sends a forced tool choice only where the
					// provider says one is safe and thinking is off for the request.
					// Every other case (a refusal, no answer, thinking on) asks in
					// words, on this request only, and keeps the step's low effort.
					//
					// A choice the step itself set (`step.toolChoice`) is a forced choice
					// whoever set it: `required` or a named function is dropped, and asked
					// in words, when the provider says it would refuse it.
					const stepChoiceForced =
						step.toolChoice !== undefined &&
						step.toolChoice !== 'auto' &&
						step.toolChoice !== 'none'
					const thinkingOn =
						turnConfig.thinking !== undefined && turnConfig.thinking.type !== 'disabled'
					const forcedChoiceAnswer =
						forcedAction || stepChoiceForced
							? this.ctx.provider.acceptsForcedToolChoiceFor?.(
									stepModel,
									turnConfig.thinking,
									stepEffort,
								)
							: undefined
					const forcedChoiceRefused =
						(forcedAction && (forcedChoiceAnswer !== true || thinkingOn)) ||
						(!forcedAction && stepChoiceForced && forcedChoiceAnswer === false)
					const operatorInputAtDispatch = this.latestUserMessage
					const latestReviewUserMessage =
						(this.ctx.reviewAnswer || this.ctx.structuredOutput?.review) && operatorInputAtDispatch
							? structuredClone(operatorInputAtDispatch)
							: undefined
					const {
						response,
						messageId,
						requestMessages,
						reasoningCapped = false,
					} = yield* streamProviderTurn(
						this.ctx.provider,
						{
							model: stepModel,
							...(this.ctx.structuredOutput?.mode === 'native'
								? {
										responseFormat: {
											type: 'json_schema' as const,
											json_schema: {
												name: 'structured_output',
												schema: renderToolSchema(this.ctx.structuredOutput.schema),
												strict: true,
											},
										},
									}
								: {}),
							providerRoute: requestedRoute,
							messages: forcedChoiceRefused
								? [...messages, createRuntimeContextMessage(FORCED_STEP_MESSAGE, 'progress-nudge')]
								: messages,
							tools: llmTools.length > 0 ? llmTools : undefined,
							...(enforceToolInputSchema ? { enforceToolInputSchema } : {}),
							// The forced-final turn wins: a step that asked to force a
							// tool cannot override the loop's own decision to stop
							// asking for them. Otherwise the step's choice applies —
							// and only to this step, because the next one is prepared
							// from scratch.
							toolChoice:
								forceFinalize && llmTools.length > 0
									? 'none'
									: llmTools.length > 0
										? forcedAction && !forcedChoiceRefused
											? (step.toolChoice ?? 'required')
											: stepChoiceForced && forcedChoiceRefused
												? undefined
												: step.toolChoice
										: undefined,
							temperature: step.temperature ?? turnConfig.temperature,
							maxTokens:
								outputCapOverride ?? step.maxResponseTokens ?? turnConfig.maxResponseTokens,
							cacheControl: { type: 'auto' },
							cacheKey: recorder.sessionId,
							...(turnConfig.thinking ? { thinking: turnConfig.thinking } : {}),
							...(stepEffort ? { effort: stepEffort } : {}),
							...(turnConfig.speed ? { speed: turnConfig.speed } : {}),
							...(!forceFinalize && turnConfig.webSearch
								? { webSearch: turnConfig.webSearch }
								: {}),
							// Thread the turn abort into the model call so a Stop tears the
							// in-flight turn down (provider passes it to fetch; the consumer
							// also races it). Inert when never aborted.
							signal: this.ctx.abortController.signal,
						},
						this.ctx.emitEvent,
						this.ctx.drainPending,
						recorder.turnId,
						iterationNum,
						forceFinalize,
						this.ctx.log,
						iterSpan,
						stepMessageId,
						{
							onAccepted: (identity) => this.acceptProviderRejectedImage(identity),
							textOnly: this.textOnlyRecovery(stepModel),
							repair: this.requestRepair,
						},
						Boolean(
							this.ctx.reviewAnswer || this.ctx.structuredOutput?.review || this.ctx.advisoryCtx,
						),
						recorder.sessionId,
						// Applies only to a step that can act. Stops after a few capped
						// steps in a row, so a model that cannot act within the allowance
						// still gets to finish.
						this.cappedStreak >= MAX_CAPPED_STREAK || forceFinalize || llmTools.length === 0
							? undefined
							: reasoningCapChars(turnConfig.reasoning, stepEffort),
					)
					stepResponse = response
					this.cappedStreak = reasoningCapped ? this.cappedStreak + 1 : 0
					const reviewRequest: ReviewRequest = {
						...(requestMessages ? { requestMessages } : {}),
						...(latestReviewUserMessage ? { latestUserMessage: latestReviewUserMessage } : {}),
					}

					// Who answered THIS turn.
					//
					// The read is exact at this point and stays exact: a chain that
					// has produced output cannot fall over again inside the same
					// request, so the member at the cursor when the stream ends is
					// the one whose bytes are in `response`.
					//
					// Capture before host review: its auxiliary inference can move
					// the fallback cursor. Main-step usage and provenance must keep
					// naming the provider that produced this candidate.
					const servedBy: StepProvenance = ((): StepProvenance => {
						const member = this.ctx.servingMember?.() ?? {
							index: 0,
							providerId: this.ctx.provider.id,
						}
						return {
							providerId: member.providerId,
							// A member declared without a model asked for the model the
							// step named — which is what the decorator does with the
							// request, so this is a reading of it and not a guess.
							model: member.model ?? stepModel,
							chainIndex: member.index,
						}
					})()
					stepServedBy = servedBy

					// Main-loop turn: also records the prompt size compaction reads.
					//
					// `servedBy` is what prices it, and it is the exact pair —
					// the member at the cursor when the stream ended, and the
					// model it was asked for. This is the seam that ended the
					// always-zero cost: the rate lookup happens per turn,
					// against who actually answered, rather than against one
					// table the turn was constructed with.
					recorder.recordTurnUsage(response.usage, {
						providerId: servedBy.providerId,
						model: servedBy.model,
					})

					// The turn went through, so the turn is not sitting on an
					// irreducible prompt any more. Re-arm relief for the next one.
					overflowReliefs = 0
					clearCompactionErrorNote(this.ctx)
					outputCapOverride = undefined
					if (response.finishReason !== 'length') this.outputContinuations = 0

					if (this.ctx.pluginManager) {
						const hookResults = await this.ctx.pluginManager.executeHooks(
							'post_llm_call',
							{
								sessionId: recorder.sessionId,
								turnId: recorder.turnId,
								iteration: iterationNum,
								signal: this.ctx.abortController.signal,
								response: Object.freeze({
									content: response.message.content,
									toolNames: Object.freeze(
										(response.message.toolCalls ?? []).map((c) => c.function.name),
									),
									finishReason: response.finishReason,
									usage: Object.freeze({ ...response.usage }),
								}),
							},
							this.ctx.emitEvent,
						)
						applyLifecycleHookResults('post_llm_call', hookResults)
						yield* this.ctx.drainPending()
					}

					this.ctx.log.debug('LLM response received', {
						[NAMZU.TURN_ID]: recorder.turnId,
						[NAMZU.ITERATION]: iterationNum,
						'namzu.runtime.finish_reason': response.finishReason,
						'namzu.runtime.has_content':
							response.message.content !== null && response.message.content.length > 0,
						'namzu.runtime.tool_call_count': response.message.toolCalls?.length ?? 0,
						[GENAI.USAGE_INPUT_TOKENS]: promptSizeOf(response.usage),
						[GENAI.USAGE_OUTPUT_TOKENS]: response.usage.completionTokens,
						'namzu.usage.total_tokens': recorder.tokenUsage.totalTokens,
						'namzu.runtime.total_cost': recorder.costInfo.totalCost,
					})

					// The context figures ride with the spend figures because a
					// surface showing one almost always wants the other — and
					// because the two were confusable enough that a host divided
					// cumulative spend by a context window and shipped it. They
					// are measured here rather than left to be derived, since the
					// only correct derivation needs internals a host cannot see.
					//
					// Absent when the turn has no compaction config: nothing then
					// resolves a window, and inventing one would be the guess this
					// replaces.
					const contextFigures = this.ctx.compactionConfig
						? (() => {
								const measured = measureContext(this.ctx)
								const window = activeContextWindow(this.ctx)
								return {
									contextTokens: measured.tokens,
									contextMeasuredBy: measured.source,
									contextWindowTokens: window.tokens,
									windowSource: window.source,
								}
							})()
						: {}

					await this.ctx.emitEvent({
						type: 'token_usage_updated',
						turnId: recorder.turnId,
						usage: recorder.tokenUsage,
						budget: recorder.budget?.summary(),
						cost: recorder.costInfo,
						...(response.usage.billingRoute ? { billingRoute: response.usage.billingRoute } : {}),
						...(response.usage.cacheTtlMs !== undefined
							? {
									cache: {
										ttlMs: response.usage.cacheTtlMs,
										touched: response.usage.cachedTokens + response.usage.cacheWriteTokens > 0,
									},
								}
							: {}),
						...(response.usage.cacheMiss !== undefined
							? { cacheMiss: response.usage.cacheMiss }
							: {}),
						requestPrefix: digestRequestPrefix({
							conversation: recorder.sessionId,
							model: stepModel,
							tools: llmTools,
							messages,
							wire: response.usage.requestShape,
							params: {
								effort: stepEffort,
								speed: turnConfig.speed,
								thinking: turnConfig.thinking,
								choice: step.toolChoice,
							},
						}),
						...contextFigures,
					})

					// A reply the provider declined to give is its own case. It is not
					// an empty completion: asking again with the same history on the
					// same model is refused again, at the full price of the prompt.
					// Recovered here, before the reply can enter the history.
					if (response.finishReason === 'content_filter') {
						iterSpan.setStatus({ code: SpanStatusCode.OK })
						if (iterationActivity) {
							this.ctx.activityStore.complete(iterationActivity.id, {
								content: response.message.content,
								hasToolCalls: false,
							})
						}
						const outcome = yield* this.recoverFromRefusal({
							response,
							messageId,
							stepModel,
							servedBy,
							forceFinalize,
							limitStopReason: forceFinalize ? guardResult.stopReason : undefined,
							iterationNum,
							stepStartedAt,
							usageBefore,
							costBefore,
						})
						if (outcome === 'retry') continue
						break
					}

					// Durable reasoning and its adapter-private replay envelope ride
					// with the turn they belong to. Trimming therefore removes both;
					// retaining them gives the target adapter enough evidence to
					// validate native replay against the exact serving route.
					const assistantMsg = withStreamedMessageIdentity(
						createAssistantMessage(
							response.message.content,
							forceFinalize ? undefined : response.message.toolCalls,
							response.message.reasoning,
							// Rides with the turn it belongs to, like reasoning does, so
							// trimming or compacting the turn takes its evidence with it
							// rather than leaving citations pointing at prose that is gone.
							response.message.citations,
							{
								type: 'model',
								...servedBy,
								...(response.message.replayState !== undefined
									? { replayState: response.message.replayState }
									: {}),
							},
							response.message.textParts,
						),
						messageId,
					)
					recorder.pushMessage(assistantMsg)
					if (this.ctx.advisoryCtx && requestMessages) {
						this.advisoryTurn = { iteration: iterationNum, requestMessages, response: assistantMsg }
					}

					if (this.ctx.workingStateManager && this.ctx.compactionConfig && assistantMsg.content) {
						extractFromAssistantMessage(
							this.ctx.workingStateManager,
							assistantMsg.content,
							this.ctx.compactionConfig,
						)
					}

					yield* this.ctx.drainPending()

					iterSpan.setAttributes({
						[GENAI.USAGE_INPUT_TOKENS]: promptSizeOf(response.usage),
						[GENAI.USAGE_OUTPUT_TOKENS]: response.usage.completionTokens,
					})
					iterSpan.setStatus({ code: SpanStatusCode.OK })

					if (iterationActivity) {
						this.ctx.activityStore.complete(iterationActivity.id, {
							content: response.message.content,
							hasToolCalls: forceFinalize ? false : !!response.message.toolCalls?.length,
						})
					}

					// Tool calls beat the finish reason. The reason is the
					// provider's SUMMARY of the turn and the tool calls are the
					// turn itself, so when they disagree the calls are the fact.
					// Several function-calling endpoints — gateways and local servers
					// especially — report `stop` alongside a populated
					// `tool_calls`, and three of this repo's drivers pass that
					// value through untouched.
					//
					// Reading `stop` first meant the turn ended with every
					// requested call silently skipped, an assistant message
					// carrying tool_use blocks that were never answered, and a
					// run that settled `end_turn` having done nothing it was
					// asked to do. Checking the calls first costs nothing when
					// the provider is honest and is the only thing that saves the
					// run when it is not.
					const hasToolCalls = (response.message.toolCalls?.length ?? 0) > 0

					if (forceFinalize || !hasToolCalls) {
						// Every task-dispatch tool (create_task, continue_task, Agent)
						// is BLOCKING: the worker's output returns as the dispatching
						// tool_use's canonical tool_result, so by the time the model
						// ends its turn nothing launched by this turn should still be
						// in flight. A running task here is an orphan (interrupted
						// tool execution, cancel race) with no delivery path back to
						// the parent — the <task-notification> producer was removed
						// in dc16d58, so waiting on the queue could only ever time
						// out. Log the orphans honestly and end the turn normally.
						if (!forceFinalize && this.hasRunningAgentTasks()) {
							this.ctx.log.warn(
								'LLM ended turn with agent tasks still running — ending turn without waiting (orphan tasks have no delivery path)',
								{
									[NAMZU.TURN_ID]: recorder.turnId,
									[NAMZU.ITERATION]: iterationNum,
								},
							)
						}

						// This iteration gets a step too.
						//
						// It did not, and the ledger's own contract said it should:
						// `StepResult` is documented as "what one iteration of the
						// agent loop did" and `stepNumber` as "1-based, matching
						// `iteration` on the turn events". Every path below emits
						// `iteration_completed` with this iteration's number, and
						// none of them recorded a step — so the events said
						// iteration N happened and `steps` had no entry N. The
						// invariant was not a definition anyone chose; it was
						// already false.
						//
						// What it cost: measured on a two-iteration run, one tool
						// call then an answer, 220 of 330 tokens belonged to no
						// step. That is not a rounding error and it is structurally
						// the worst turn to lose — the answering turn carries the
						// largest prompt, so the unattributed share GROWS with
						// context length.
						//
						// Recorded HERE, at the top of the branch, rather than at
						// each of its exits. Every path out of this block is a
						// `continue`, a `break` or a `return`, so one call covers
						// the terminal answer, the forced-final summary, the
						// auto-continuation, the structured-output re-prompt and the
						// answer-review rejection — all of which spend a turn's
						// tokens. Placing it at the exits instead would be five call
						// sites to keep in agreement, and the one added later would
						// be the one that got missed.
						//
						// No tool results, because this branch is defined by their
						// absence. `toolExecutionMs` is 0 for the same reason.
						//
						// A step is an ITERATION'S MAIN TURN, and side calls are
						// still not steps — the compaction verifier, the advisory
						// executor, and the empty-completion retry a few lines below
						// all spend tokens inside an iteration without being one.
						// Their usage reaches `run.tokenUsage` and no step, so the
						// ledger reconciles with the turn total for a turn that makes
						// no side calls and undercounts by exactly those calls for a
						// run that does. That residual is named rather than fixed
						// here: attributing a side call needs a record that is not a
						// step, which is a different claim.

						this.recordStep({
							stepNumber: iterationNum,
							model: stepModel,
							servedBy,
							messageId,
							response,
							toolResults: [],
							toolExecutionMs: 0,
							startedAt: stepStartedAt,
							usageBefore,
							costBefore,
						})

						// The step spent its whole reasoning allowance before acting. Tell
						// the model so and make the next step an action step.
						if (reasoningCapped && !forceFinalize) {
							this.ctx.log.info('Reasoning reached the per-step cap — asking the model to act', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
							})
							// An agent that cannot change anything is asked to report, and its
							// next step is not forced: a forced step could only be another look.
							recorder.pushMessage(
								createRuntimeContextMessage(
									this.stepCannotChange
										? REASONING_CAPPED_REPORT_MESSAGE
										: REASONING_CAPPED_MESSAGE,
									'progress-nudge',
								),
							)
							if (!this.stepCannotChange) this.forceActionNextStep = true
							this.observeStall(response, [])
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							continue
						}

						if (this.ctx.structuredOutput?.mode === 'native') {
							const candidate = await parseNativeCandidate(
								this.ctx.structuredOutput.schema,
								response,
								this.ctx.abortController.signal,
							)
							let outcome: 'accepted' | 'retry' | 'exhausted' | 'cancelled'
							if (candidate.success)
								outcome = await this.reviewStructuredOutput(
									candidate.value,
									reviewRequest,
									stepModel,
								)
							else {
								this.nativeStructuredAttempts++
								recorder.pushMessage(
									createRuntimeContextMessage(
										'Return a complete JSON value matching the supplied response schema. Do not continue a partial JSON fragment.',
										'structured-output',
									),
								)
								const checkpoint = await this.ctx.checkpointMgr.create(recorder, iterationNum)
								await this.ctx.emitEvent({
									type: 'checkpoint_created',
									turnId: recorder.turnId,
									checkpointId: checkpoint.id,
									iteration: iterationNum,
								})
								outcome =
									this.nativeStructuredAttempts > this.structuredOutputRetryLimit()
										? 'exhausted'
										: 'retry'
							}
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							if (this.ctx.abortController.signal.aborted || outcome === 'cancelled') {
								recorder.setStopReason('cancelled')
								recorder.markCancelled()
								break
							}
							if (outcome === 'accepted') {
								if (!forceFinalize) {
									const changed = yield* holdForOutstandingWork(this.ctx, iterationNum, false, () =>
										this.deliverInbound(),
									)
									const inbound = await this.deliverInbound()
									if (changed || inbound > 0) continue
								}
								if (this.ctx.abortController.signal.aborted) {
									recorder.setStopReason('cancelled')
									recorder.markCancelled()
									break
								}
								this.publishStructuredOutput()
								recorder.setStopReason('end_turn')
								break
							}
							if (outcome === 'exhausted') {
								recorder.setStopReason(
									candidate.success ? 'answer_rejected' : 'structured_output_failed',
								)
								break
							}
							continue
						}

						// Missing output and rejected model arguments share one durable
						// correction allowance, including prose cut off by the output cap.
						if (!forceFinalize && this.needsStructuredOutput()) {
							await this.recordToolStructuredCorrection(iterationNum)
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							if (this.stopForStructuredRetryExhaustion()) break
							continue
						}

						const hasContent =
							response.message.content !== null && response.message.content.length > 0

						// Auto-continuation on `stop_reason: max_tokens`. The
						// model hit its per-call output cap mid-text (NOT
						// mid-tool-use — that path is handled separately
						// below via `inputTruncated`). Push a synthetic
						// "continue" user message and let the loop fire
						// another turn. The provider receives the partial
						// assistant content + the continue prompt and
						// resumes from where it left off, mirroring the
						// Auto-continuation after an output-ceiling cutoff.
						//
						// Guards:
						//   - An empty cutoff with no exposed reasoning only retries
						//     under an explicit cap. Compatible endpoints can spend
						//     the output allowance without exposing any text; without
						//     a cap the legacy empty-completion fallback stays bounded.
						//   - `!forceFinalize` so the forced-finalize path
						//     never auto-continues — that path is invoked
						//     specifically to extract a closing summary.
						//   - max_iterations bounds the loop in any case.
						//   - not after the context window: a response that filled
						//     it has no room left to continue into, and the
						//     continuation would only send a longer prompt into
						//     the same full window. The reply stands as it is.
						const cutDuringReasoning =
							!hasContent &&
							(response.message.toolCalls?.length ?? 0) === 0 &&
							(response.message.reasoning?.length ?? 0) > 0
						const cap = this.ctx.maxOutputContinuations
						const boundedEmptyCut =
							!hasContent && cap !== undefined && Number.isSafeInteger(cap) && cap >= 0
						if (
							!forceFinalize &&
							response.finishReason === 'length' &&
							response.finishDetail !== 'context_window' &&
							(hasContent || cutDuringReasoning || boundedEmptyCut)
						) {
							// A host that opted in gets a cap on the nudges: a model that
							// overruns its output limit every time would otherwise spend the
							// whole turn on it. Past the cap the turn stops, and says why.
							if (cap !== undefined && this.outputContinuations >= cap) {
								this.ctx.log.warn('LLM kept hitting max_tokens — stopping the turn', {
									[NAMZU.TURN_ID]: recorder.turnId,
									[NAMZU.ITERATION]: iterationNum,
									'namzu.runtime.output_continuations': this.outputContinuations,
								})
								recorder.setLastError(
									`The reply was cut off at the output limit ${cap + 1} times in a row. Ask for a smaller piece of the work, or raise the output limit.`,
								)
								recorder.setStopReason('output_limit')
								await this.ctx.emitEvent({
									type: 'iteration_completed',
									turnId: recorder.turnId,
									iteration: iterationNum,
									hasToolCalls: false,
								})
								yield* this.ctx.drainPending()
								break
							}
							this.outputContinuations++
							this.ctx.log.info(
								cutDuringReasoning || boundedEmptyCut
									? 'LLM hit max_tokens while reasoning — nudging to answer briefly'
									: 'LLM hit max_tokens mid-text — auto-continuing',
								{
									[NAMZU.TURN_ID]: recorder.turnId,
									[NAMZU.ITERATION]: iterationNum,
									[GENAI.USAGE_OUTPUT_TOKENS]: response.usage.completionTokens,
								},
							)
							recorder.pushMessage(
								createRuntimeContextMessage(
									cutDuringReasoning || boundedEmptyCut
										? REASONING_CUT_USER_MESSAGE
										: AUTO_CONTINUATION_USER_MESSAGE,
									'auto-continuation',
								),
							)
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							continue
						}

						// Let the host judge the ANSWER and hand back work.
						//
						// The stop predicate is only consulted after tools ran, so
						// there was no seam here at all: the moment the model
						// stopped calling tools the turn finalized, whatever it had
						// produced. Verify-then-fix — run the build, feed the
						// failure back, let it try again — meant starting a whole
						// new turn and re-supplying the context the first one had.
						//
						// Shaped after the structured-output re-prompt directly
						// above, which solves the same problem for one specific
						// judge: bounded attempts, feedback as a user message, and
						// a loud stop rather than a loop.
						if (!forceFinalize && this.ctx.reviewAnswer) {
							const review = await this.reviewAnswer(
								response.message.content ?? '',
								reviewRequest,
								stepModel,
							)
							if (this.ctx.abortController.signal.aborted) {
								recorder.setStopReason('cancelled')
								recorder.markCancelled()
								break
							}
							if (review && !review.accept) {
								const attempt = ++this.answerReviewAttempts
								recorder.pushMessage(createRuntimeContextMessage(review.feedback, 'answer-review'))
								// Commit the consumed allowance with its feedback before another
								// request, including exhaustion. Compaction cannot reset this quota.
								const checkpoint = await this.ctx.checkpointMgr.create(recorder, iterationNum)
								await this.ctx.emitEvent({
									type: 'checkpoint_created',
									turnId: recorder.turnId,
									checkpointId: checkpoint.id,
									iteration: iterationNum,
								})
								if (this.ctx.abortController.signal.aborted) {
									recorder.setStopReason('cancelled')
									recorder.markCancelled()
									break
								}
								const limit = this.ctx.maxAnswerReviews ?? DEFAULT_ANSWER_REVIEW_LIMIT
								if (attempt > limit) {
									this.ctx.log.warn('Answer rejected more times than the turn allows', {
										[NAMZU.TURN_ID]: recorder.turnId,
										'namzu.runtime.attempts': attempt - 1,
										'namzu.runtime.limit': limit,
									})
									recorder.setStopReason('answer_rejected')
									break
								}
								this.ctx.log.info('Answer rejected — returning it to the model', {
									[NAMZU.TURN_ID]: recorder.turnId,
									'namzu.retry.attempt': attempt,
									'namzu.runtime.limit': limit,
								})
								await this.ctx.emitEvent({
									type: 'iteration_completed',
									turnId: recorder.turnId,
									iteration: iterationNum,
									hasToolCalls: false,
								})
								yield* this.ctx.drainPending()
								continue
							}
						}

						// A background worker is still out there, and this turn was
						// about to end the turn.
						//
						// Settling here would throw away the very thing the launch
						// existed to produce: the supervisor said "launched", the
						// worker had not finished, and the turn closed over it.
						if (
							!forceFinalize &&
							(yield* holdForOutstandingWork(this.ctx, iterationNum, false, () =>
								this.deliverInbound(),
							))
						) {
							continue
						}

						// Anything queued while this turn ran, on the path where
						// there is no tool result to carry it. Without this the
						// run settles with the channel still pending — which is
						// the failure the steering channel's own test used to
						// PIN as correct behaviour.
						//
						// After the outstanding-work hold above, so a delivery
						// does not race a worker still finishing, and before the
						// settle below, which is the last moment it can matter.
						if (!forceFinalize && (await this.deliverInbound()) > 0) {
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							continue
						}

						// A limit-requested summary bypasses prose review and further
						// work. Preserve that limit on settlement, even if the provider
						// reports a normal text completion and headroom still remains.
						let closingStopReason: StopReason | undefined = forceFinalize
							? guardResult.stopReason
							: undefined
						const reasoningOnly = !hasContent && (response.message.reasoning?.length ?? 0) > 0
						if (hasContent) {
							this.reasoningOnlyRetried = false
							this.emptyReplyRetried = false
						}
						// A reply of reasoning alone is not an end: ask once more, plainly,
						// before the closing request below.
						if (reasoningOnly && !forceFinalize && !this.reasoningOnlyRetried) {
							this.reasoningOnlyRetried = true
							this.ctx.log.warn('Reply held reasoning only — asking once more', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
							})
							recorder.pushMessage(
								createRuntimeContextMessage(REASONING_ONLY_MESSAGE, 'progress-nudge'),
							)
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							continue
						}
						// A reply with no text, no reasoning and no call, that the provider
						// calls a normal stop, is asked for once more with the same request.
						// The empty entry stays in the history but never reaches the wire
						// (see withoutVoidAssistantTurns), so the request is unchanged. A
						// reply cut at the output allowance is not this case: asking again
						// spends the same allowance. Reasoning alone has its own path above.
						const emptyReply =
							!hasContent &&
							!reasoningOnly &&
							(response.message.toolCalls?.length ?? 0) === 0 &&
							response.finishReason === 'stop'
						if (emptyReply && !forceFinalize && !this.emptyReplyRetried) {
							this.emptyReplyRetried = true
							this.ctx.log.warn('Reply was empty — asking again with the same request', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
								'namzu.retry.attempt': 1,
								'namzu.retry.reason': 'empty_reply',
							})
							await this.ctx.emitEvent({
								type: 'iteration_completed',
								turnId: recorder.turnId,
								iteration: iterationNum,
								hasToolCalls: false,
							})
							yield* this.ctx.drainPending()
							continue
						}
						if (!hasContent && !forceFinalize) {
							this.ctx.log.warn('Empty completion detected — requesting final summary', {
								[NAMZU.ITERATION]: iterationNum,
								'namzu.runtime.finish_reason': response.finishReason,
							})
							closingStopReason = await this.requestFinalResponse(
								this.refusalPinnedModel ?? model,
								'end_turn',
							)
							yield* this.ctx.drainPending()
							// Never end silently: if even the closing request produced nothing,
							// say so in plain words and how to go on.
							if (
								(reasoningOnly || (emptyReply && this.emptyReplyRetried)) &&
								closingStopReason === undefined &&
								!(
									(
										[...recorder.messages].reverse().find((m) => m.role === 'assistant') as
											| { content?: string | null }
											| undefined
									)?.content ?? ''
								).length
							) {
								recorder.setLastError(
									reasoningOnly
										? 'The model stopped after thinking without giving an answer or taking an action, even when asked again. Say "continue" and it will pick the work up from here.'
										: 'The model sent an empty reply twice, without an answer or an action. Say "continue" and it will pick the work up from here.',
								)
							}
						}

						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: false,
						})
						yield* this.ctx.drainPending()
						// A Stop that lands AFTER the final turn streamed but before
						// this break must settle the turn as cancelled, not end_turn —
						// otherwise the just-produced answer is recorded as a clean
						// completion. Mirrors the between-iteration cancel at :511.
						if (this.ctx.abortController.signal.aborted) {
							recorder.setStopReason('cancelled')
							recorder.markCancelled()
							break
						}
						// The host's stop predicate, if the previous turn deferred it
						// to let the model read a delegated result. That extra turn
						// is prose, and `stopWhen` is consulted only after a tool
						// batch, so the predicate is never asked again — reporting
						// `end_turn` would name the shape of the last message rather
						// than the reason the turn is over.
						//
						// Only here. A terminal tool and a captured structured output
						// also settle as `end_turn`, and there the deferred predicate
						// is not why the turn ended: those decided the answer
						// themselves.
						// The model is done and has no tool calls. A `turn_end` (or
						// `subagent_stop`) hook may refuse to let it be: its reason goes
						// back to the model and the turn goes on.
						// Files were changed and nothing checked them afterwards: ask once
						// for a check before the turn is allowed to end.
						const auditReminder =
							!forceFinalize && closingStopReason === undefined
								? this.completionAudit?.takeReminder(() => this.outcomeLedger.peek())
								: undefined
						if (auditReminder !== undefined) {
							this.ctx.log.info('Files changed and nothing checked them — asking for a check', {
								[NAMZU.TURN_ID]: recorder.turnId,
							})
							recorder.pushMessage(createRuntimeContextMessage(auditReminder, 'progress-nudge'))
							continue
						}
						const endNote =
							!forceFinalize && closingStopReason === undefined
								? await this.askBeforeEnd(response.message.content ?? '')
								: undefined
						if (endNote !== undefined) {
							recorder.pushMessage(createRuntimeContextMessage(endNote, 'progress-nudge'))
							continue
						}
						if (!forceFinalize && closingStopReason === undefined) {
							const feedback = yield* this.askStopHooks()
							const stoppedByHook = this.ctx.toolExecutor.takeHalt?.()
							if (stoppedByHook !== undefined) {
								recorder.setLastError(`Stopped by a hook: ${stoppedByHook}`)
								recorder.setStopReason('stop_condition')
								break
							}
							if (feedback !== undefined) {
								recorder.pushMessage(
									createRuntimeContextMessage(
										`A hook asked for more before this turn ends:\n${feedback}`,
										'hook-feedback',
									),
								)
								continue
							}
						}
						recorder.setStopReason(
							closingStopReason ??
								(stopWasDeferredForOutstandingWork ? 'stop_condition' : 'end_turn'),
						)
						break
					}

					// A real tool call: whatever a hook refused before it is behind us.
					this.consecutiveHookRefusals = 0

					await this.outcomeBefore(response)
					const reviewOutcome = yield* runToolReview(this.ctx, response, iterationNum)

					// The step record is built even for a rejected batch: a turn that
					// spent a turn getting its tools refused still spent the tokens,
					// and a caller reconstructing cost per step must see it.
					this.recordStep({
						stepNumber: iterationNum,
						// The model this step ASKED for. It used to be `model`, the
						// run's own — so a `prepareStep` that routed one step to a
						// cheaper model was recorded as the expensive one, with no
						// provider chain involved.
						model: stepModel,
						servedBy,
						messageId,
						response,
						toolResults: reviewOutcome.results,
						toolExecutionMs: reviewOutcome.durationMs,
						startedAt: stepStartedAt,
						usageBefore,
						costBefore,
					})
					this.reasoningOnlyRetried = false
					this.emptyReplyRetried = false
					this.observeStall(response, reviewOutcome.results)
					this.observeAudit(response, reviewOutcome.results)
					await this.outcomeObserve(iterationNum, response, reviewOutcome.results)

					if (reviewOutcome.decision === 'stop') {
						return
					}

					// The model handed the task back to a person. Nothing else ran in
					// this step (its sibling calls were refused), and no further model
					// call is made: the turn ends here, as a turn that ended on its own.
					const handedBack = this.takeHandBack(reviewOutcome.results, response)
					if (handedBack !== undefined) {
						this.ctx.log.info('The model handed the task back — ending turn', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
							'namzu.hand_back.kind': handedBack.kind,
						})
						recorder.setHandedBack(handedBack)
						recorder.setStopReason('end_turn')
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						break
					}
					const needsCorrection = await this.recordToolStructuredFailure(
						reviewOutcome.results,
						iterationNum,
					)

					// A tool asked for a person. The whole batch is committed; the
					// turn parks here rather than asking the model what to do about
					// something only the operator can do.
					if ((yield* runHandoffPause(this.ctx, iterationNum, reviewOutcome.results)) === 'stop') {
						return
					}

					// End only after the batch has answered every tool call.
					const hookHalt = this.ctx.toolExecutor.takeHalt?.()
					const validationHalt = this.repeatedValidationFailure(reviewOutcome.results)
					if (hookHalt !== undefined || validationHalt !== undefined) {
						if (hookHalt !== undefined) {
							this.ctx.log.info('A hook stopped the turn', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
								'namzu.hook.reason': hookHalt,
							})
							recorder.setLastError(`Stopped by a hook: ${hookHalt}`)
							recorder.setStopReason('stop_condition')
						}
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						if (hookHalt === undefined && validationHalt !== undefined) {
							throw new Error(validationHalt)
						}
						break
					}

					if (reviewOutcome.decision === 'rejected') {
						continue
					}
					if (needsCorrection) {
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						if (this.stopForStructuredRetryExhaustion()) break
						continue
					}

					// A successful `structured_output` call IS the answer, so the
					// run ends here rather than paying for another turn whose only
					// job would be to restate it — unless it shared its turn with
					// other calls, which relays instead. See the method.
					const structuredOutcome = await this.captureStructuredOutput(
						reviewOutcome.results,
						response,
						reviewRequest,
						stepModel,
					)
					if (
						structuredOutcome === 'retry' ||
						structuredOutcome === 'exhausted' ||
						structuredOutcome === 'cancelled'
					) {
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						if (this.ctx.abortController.signal.aborted) {
							recorder.setStopReason('cancelled')
							recorder.markCancelled()
							break
						}
						if (structuredOutcome === 'retry') continue
						recorder.setStopReason(
							structuredOutcome === 'cancelled' ? 'cancelled' : 'answer_rejected',
						)
						if (structuredOutcome === 'cancelled') recorder.markCancelled()
						break
					}
					if (structuredOutcome === 'accepted') {
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						if (this.ctx.abortController.signal.aborted) {
							recorder.setStopReason('cancelled')
							recorder.markCancelled()
							break
						}
						if (!forceFinalize) {
							const inbound = await this.deliverInbound()
							// Tool-result steering may already have been delivered by
							// runToolReview. Its candidate still answers the older input.
							if (inbound > 0 || this.latestUserMessage !== operatorInputAtDispatch) continue
						}
						if (this.ctx.abortController.signal.aborted) {
							recorder.setStopReason('cancelled')
							recorder.markCancelled()
							break
						}
						this.ctx.log.info('Structured output produced — ending turn', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
						})
						this.publishStructuredOutput()
						recorder.setStopReason('end_turn')
						break
					}

					// A tool the author declared terminal settles the turn with its
					// own output, the same rule `structured_output` has always
					// had. Without it a delegation cost the parent one more model
					// call at full context whose only job was to restate what the
					// worker already said — and to restate it through the parent's
					// compacted view, so the caller did not even receive the
					// worker's words.
					const settled = this.terminalToolOutput(reviewOutcome.results, response)
					if (settled !== undefined) {
						this.ctx.log.info('Terminal tool produced the answer — ending turn', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
							[GENAI.TOOL_NAME]: settled.toolName,
						})
						recorder.setResult(settled.output, 'review')
						recorder.setStopReason('end_turn')
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						break
					}

					// Evaluated AFTER the tools ran, so a predicate can see what they
					// returned — which is what makes a terminal submit_answer tool
					// usable without discarding its output.
					if (await this.shouldStop()) {
						// Outstanding work outranks the host's stop predicate —
						// a delegated task the completion inbox is expecting, or
						// a background job the model told `wait_for_job` it is
						// waiting on.
						//
						// This is a precedence rule chosen here, not something
						// `stopWhen` implies — a stop predicate is a programmable
						// halt and says nothing about whether the answer is
						// complete, which is what separates it from a terminal
						// tool or a captured structured output. Those decide the
						// result, so no turn follows and a hold would buy nothing.
						// This one only says "stop", and stopping one turn later
						// with the result in hand is a better reading of the
						// host's intent than stopping now and discarding it.
						//
						// Bounded by what is left to deliver, not by a count.
						// Each delivery consumes what it delivered — the inbox is
						// drained, and a job exit's notice is taken with the
						// record of the exits it accounts for — so the predicate
						// is asked again next turn against whatever is still
						// outstanding. One task deferred it once; two awaited
						// jobs exiting a minute apart defer it twice, each time
						// for a turn the model spends on news it has not read.
						// `maxIterations` and the turn's own deadline bound all of
						// it regardless, and a leg with nothing pending never
						// opens a hold at all.
						if (
							yield* holdForOutstandingWork(this.ctx, iterationNum, true, () =>
								this.deliverInbound(),
							)
						) {
							// Remember WHY the next turn exists, so the turn that
							// ends the turn can name the host's decision instead of
							// reporting the shape of the last message.
							this.stopDeferredForOutstandingWork = true
							continue
						}

						this.ctx.log.info('Stop condition met', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
						})
						recorder.setStopReason('stop_condition')
						await this.ctx.emitEvent({
							type: 'iteration_completed',
							turnId: recorder.turnId,
							iteration: iterationNum,
							hasToolCalls: true,
						})
						yield* this.ctx.drainPending()
						break
					}

					const checkpointSignal = yield* runIterationCheckpoint(this.ctx, iterationNum)
					if (checkpointSignal === 'stop') {
						return
					}

					// Workers that finished with nobody listening.
					//
					// A completion normally reaches the supervisor as the
					// `tool_result` of the `create_task` that launched it. Two
					// cases have no such call: a launch made in the background on
					// purpose, and a blocking launch whose deadline passed — the
					// model was told "timed out, it may still be running" and the
					// worker then finished, holding a result nothing would read.
					//
					// This is the channel that was removed in `dc16d58` because it
					// double-delivered: it fired for completions the blocking tool
					// had already handed over, so the supervisor saw each result
					// twice. The inbox restores it with the distinction that was
					// missing — a tool that delivers a completion claims it, and
					// only unclaimed ones arrive here.
					//
					// Placed beside the advisory phase deliberately: that is the
					// established seam for putting a user message in after tool
					// results and before the next turn.
					const unheard = await drainArrivedTaskCompletions(this.ctx)
					if (unheard.length > 0) {
						this.ctx.log.info('Delivering unawaited task completions', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
							'namzu.runtime.tasks': unheard.map((h) => h.taskId),
						})
						recorder.pushMessage(
							createRuntimeContextMessage(formatCompletionNotification(unheard), 'task-completion'),
						)
					}

					// The same seam, for the two channels that could accept text
					// and never deliver it. Placed here rather than at the top of
					// the next iteration so a message queued during THIS turn is
					// in the history the next request is built from.
					await this.deliverInbound()

					await runAdvisoryPhase(this.ctx, iterationNum, response, this.getAdvisoryTurnContext())

					if (this.ctx.pluginManager) {
						const hookResults = await this.ctx.pluginManager.executeHooks(
							'iteration_end',
							{
								sessionId: recorder.sessionId,
								turnId: recorder.turnId,
								iteration: iterationNum,
								signal: this.ctx.abortController.signal,
							},
							this.ctx.emitEvent,
						)
						applyLifecycleHookResults('iteration_end', hookResults)
						yield* this.ctx.drainPending()
					}

					await this.ctx.emitEvent({
						type: 'iteration_completed',
						turnId: recorder.turnId,
						iteration: iterationNum,
						hasToolCalls: true,
					})
					yield* this.ctx.drainPending()
				} catch (err) {
					const cancelled = this.ctx.abortController.signal.aborted
					// A deferred sandbox that was cancelled or ran out of time. The
					// turn settles it as `cancelled` / `timeout` in `query()`, which is
					// not a failure of this iteration: it is recorded the way a turn
					// stopped by its own abort or timeout is (a cancelled step, no
					// error span), so the ledger and the stop reason agree.
					const sandboxStopped = err instanceof SandboxAcquisitionStopped

					// This iteration gets a step too, and it is the one the
					// argument three hundred lines above was actually about.
					//
					// That docblock makes the case for a rejected tool batch — "a
					// run that spent a turn getting its tools refused still spent
					// the tokens" — and every call site it produced sat on a
					// success path. So the ledger was complete except on the turns
					// that failed, which is the worst shape it could have: an
					// evidence record that goes quiet exactly where something went
					// wrong reads as "nothing went wrong". A reader could not
					// distinguish iteration N failing from iteration N never
					// happening, while the events said plainly that it started.
					//
					// Recorded HERE, at the top of the catch, rather than at each
					// of its exits — the same reasoning the success path already
					// wrote down for itself. All three exits spend a turn: the
					// cancellation breaks, the overflow-relief retry continues
					// under a NEW iteration number (so its tokens belong to no
					// later step), and the re-throw ends the turn.
					//
					// What it carries is what the iteration got as far as knowing.
					// `usage` is the same subtraction a successful step makes, so
					// a turn that failed after the provider answered carries that
					// answer's tokens, and one that failed before it carries the
					// zero it actually spent. Nothing is estimated to fill a gap.
					//
					// At most ONE step per iteration. Both success paths record
					// before the work that follows them — the advisory phase, the
					// structured-output capture, the `iteration_end` hooks, the
					// terminal `iteration_completed` — and any of those can throw
					// into here. A second entry numbered N would double-count that
					// turn's tokens against `run.tokenUsage`, which is the same
					// class of wrong as dropping them and harder to notice, since
					// the ledger would look fuller rather than emptier. That turn's
					// own verdict is already written down; the failure that
					// followed it reaches the caller as the turn's error.
					if (this.steps.at(-1)?.stepNumber === iterationNum) {
						this.ctx.log.warn('Iteration failed after its step was already recorded', {
							[NAMZU.TURN_ID]: recorder.turnId,
							[NAMZU.ITERATION]: iterationNum,
							'exception.message': toErrorMessage(err),
						})
					} else {
						this.recordStep({
							stepNumber: iterationNum,
							model: stepModel,
							...(stepServedBy ? { servedBy: stepServedBy } : {}),
							...(stepMessageId ? { messageId: stepMessageId } : {}),
							...(stepResponse ? { response: stepResponse } : {}),
							// Tool outcomes are produced and returned together by
							// `runToolReview`, so a throw from inside it leaves none
							// to salvage: an empty list here means "none came back",
							// which is what the shorter-than-`toolCalls` contract
							// says.
							toolResults: [],
							toolExecutionMs: 0,
							startedAt: stepStartedAt,
							usageBefore,
							costBefore,
							unfinished:
								cancelled || sandboxStopped
									? { finishReason: 'cancelled' }
									: {
											finishReason: 'error',
											failure: describeStepFailure(err, this.ctx.provider.id),
										},
						})
					}

					// A Stop that aborted the in-flight turn surfaces here as a
					// thrown abort (the provider stream was raced against the turn
					// signal). Settle it as a CANCELLATION — mirroring the
					// between-iteration cancel at the top of the loop — rather than
					// recording it as an SDK failure (error span + failed activity)
					// and re-throwing. The turn then returns cleanly with a
					// 'cancelled' stop reason instead of propagating an error.
					if (cancelled) {
						recorder.setStopReason('cancelled')
						recorder.markCancelled()
						break
					}

					// The one provider failure the kernel can actually do something
					// about. `context_length_exceeded` is correctly non-retryable —
					// resending the identical prompt cannot help — but the kernel
					// owns a compaction subsystem that can make the prompt smaller.
					// Without this the turn died holding the remedy: the threshold
					// path had simply guessed low, which a turn carrying images or a
					// language the chars-per-token ratio does not fit will do.
					//
					// Relief is attempted ONCE per iteration and only when it
					// actually shed something. A second overflow after a successful
					// compaction means the prompt is irreducible, and looping on it
					// would burn the budget to arrive at the same error.
					// The prompt fit and only the requested output did not: ask for what
					// room is left (less a margin) and send it again, once. A reply that
					// would be too small to be useful, or a cap that is not smaller than
					// the one already tried, is not retried: the same failure would follow.
					const outputOverflow =
						err instanceof AnswerReviewFailure ? undefined : readOutputOverflow(err)
					if (outputOverflow) {
						const room = Math.max(
							0,
							outputOverflow.contextLimit - outputOverflow.inputTokens - OUTPUT_CAP_MARGIN_TOKENS,
						)
						if (
							room >= MIN_OUTPUT_CAP_TOKENS &&
							(outputCapOverride === undefined || room < outputCapOverride)
						) {
							outputCapOverride = room
							this.ctx.log.info('Output cap does not fit beside the prompt — retrying with less', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
								'namzu.runtime.input_tokens': outputOverflow.inputTokens,
								'namzu.runtime.context_limit': outputOverflow.contextLimit,
								'namzu.runtime.adjusted_max_tokens': room,
							})
							if (iterationActivity) {
								this.ctx.activityStore.complete(iterationActivity.id)
							}
							continue
						}
					}

					if (
						!(err instanceof AnswerReviewFailure) &&
						classifyProviderError(err, this.ctx.provider.id).code === 'context_length_exceeded'
					) {
						// The rapid-refill check comes first, before the first reactive relief
						// of an overflow. A relief that follows
						// the previous compaction within the refill window counts toward the
						// limit, so a tool that re-fills the window every time it is called
						// stops the turn instead of being cleared and called again without end.
						// The deeper rung of the same overflow is not counted again.
						if (overflowReliefs === 0 && (await stopOnRefill(this.ctx))) {
							if (iterationActivity) {
								this.ctx.activityStore.fail(iterationActivity.id, toErrorMessage(err))
							}
							if (this.stopForCompactionBreaker()) break
						}
						// A rung that sheds too little to change the verdict is not worth a
						// provider call; climb to the next one at once.
						const tokensBeforeRelief = estimateRefillTokens(recorder.messages)
						let shed = false
						while (!shed && overflowReliefs < OVERFLOW_RELIEF_LIMIT) {
							overflowReliefs++
							shed = await relieveOverflow(this.ctx, { deeper: overflowReliefs > 1 })
						}
						if (shed) {
							// Clearing results is a compaction too: only summaries and reducers
							// recorded themselves, so a clear-only relief was invisible to the
							// breaker.
							// Record the whole ladder once, including any insufficient first
							// rung, against the same estimator the refill check uses.
							compactionBreaker(this.ctx)?.recordCompaction(
								iterationNum,
								tokensBeforeRelief,
								estimateRefillTokens(recorder.messages),
							)
							this.ctx.log.info('Retrying the turn after relieving a context overflow', {
								[NAMZU.TURN_ID]: recorder.turnId,
								[NAMZU.ITERATION]: iterationNum,
								'namzu.runtime.relief_rung': overflowReliefs,
							})
							if (iterationActivity) {
								this.ctx.activityStore.complete(iterationActivity.id)
							}
							continue
						}
						// Out of rungs. The conversation is kept; say why compaction could not
						// make room when it errored.
						const cause = compactionErrorNote(this.ctx)
						if (cause !== undefined && err instanceof Error) {
							try {
								err.message = `${err.message}${AUTOMATIC_COMPACTION_FAILED}${cause}`
							} catch {
								// A frozen error keeps its own message; the cause stays in the log.
							}
						}
					}

					if (sandboxStopped) {
						if (iterationActivity) this.ctx.activityStore.complete(iterationActivity.id)
						throw err
					}

					if (iterationActivity) {
						this.ctx.activityStore.fail(iterationActivity.id, toErrorMessage(err))
					}

					iterSpan.setStatus({
						code: SpanStatusCode.ERROR,
						message: toErrorMessage(err),
					})
					iterSpan.recordException(err instanceof Error ? err : new Error(String(err)))
					throw err
				} finally {
					this.advisoryTurn = undefined
					// The only place the iteration span ends. It used to be ended at each of
					// seventeen exits, which is a rule every future edit has to
					// remember; a generator abandoned by its consumer never reached
					// any of them.
					iterSpan.end()
				}
			}
		} finally {
			settleOutstandingWork(this.ctx)
		}
	}

	/**
	 * The context and the two live reads the step-shaping helpers share.
	 *
	 * Built per call rather than held: `latestUserMessage` is replaced on
	 * every operator turn and `steps` grows by one per step, so a captured
	 * value would describe an earlier return.
	 */
	private stepShaping(): StepShaping {
		return {
			ctx: this.ctx,
			latestUserMessage: () => this.latestUserMessage,
			steps: () => this.steps,
		}
	}

	/** Steps completed so far, exposed on the returned `Turn`. */
	private readonly steps: StepResult[] = []

	getSteps(): readonly StepResult[] {
		return this.steps
	}

	/**
	 * Fold one iteration into a `StepResult`.
	 *
	 * Every field here was already computed somewhere in the loop; the only
	 * new work is subtracting the cumulative counters so the step carries
	 * ITS usage rather than the turn's running total, which is the number a
	 * caller asking "what did this step cost" actually wants.
	 */
	/**
	 * Take everything queued for this turn since the last turn.
	 *
	 * Both channels drain here. `inboundMessages` is the manager's queue —
	 * what `continueTask` and `queueMessage` push onto and nothing ever
	 * collected. `steering` is the host's, and it could only ride on a tool
	 * result, so guidance queued during a turn that called no tools stayed
	 * pending until the turn ended.
	 *
	 * Returns the count so a caller can decide whether a turn is owed. An
	 * empty drain must change nothing at all: a `continue` on nothing queued
	 * spends an iteration and a model call to say the same thing again.
	 */
	private rememberUserMessage(message: Message, arriving = true): void {
		if (!isOperatorUserMessage(message)) return
		this.latestUserMessage = message
		// A skill's `allowed-tools` pre-approves for the request that loaded
		// it. The operator speaking again — a queued message or steering
		// delivered into this same `query()` — is a new request, and it starts
		// with nothing pre-approved, exactly as a new turn would.
		if (arriving) this.ctx.skillGrants?.clear()
		// The hook field alone does not reach the model. Preserve arrivals in
		// the compaction state too, before their original message or attached
		// tool result can be shed. Initial history was already extracted at seed.
		const manager = this.ctx.workingStateManager
		if (arriving && manager) {
			extractFromUserMessage(manager, message, !manager.getState().task)
		}
	}

	/**
	 * Ask the host's reminder source (`QueryParams.reminders`) what the model
	 * should be told before this request, and append each text as a hidden
	 * user-role message. The start of a request is a provider-valid boundary:
	 * the history ends in the operator's message or in a finished tool batch.
	 * A source that throws has nothing to say; it never fails the turn.
	 */
	private async deliverReminders(iteration: number): Promise<void> {
		const source = this.ctx.reminders
		if (!source) return
		const { recorder } = this.ctx
		let texts: readonly string[] | undefined
		try {
			texts = await source({
				sessionId: recorder.sessionId,
				turnId: recorder.turnId,
				iteration,
				messages: recorder.messages,
			})
		} catch (error) {
			this.ctx.log.warn('A reminder source threw; the request goes without its reminders', {
				[NAMZU.TURN_ID]: recorder.turnId,
				[NAMZU.ITERATION]: iteration,
				'exception.message': error instanceof Error ? error.message : String(error),
			})
			return
		}
		for (const text of texts ?? []) {
			if (text.trim().length === 0) continue
			recorder.pushMessage(createRuntimeContextMessage(text, 'reminder'))
		}
	}

	private async deliverInbound(): Promise<number> {
		const queued = this.ctx.inboundMessages?.() ?? []
		for (const message of queued) {
			this.ctx.recorder.pushMessage(message)
			this.rememberUserMessage(message)
		}

		// The steering channel's remainder. `attachSteering` already took
		// what it could carry on a tool result; anything still pending is
		// guidance from a turn that had no result to attach it to.
		const stranded = this.ctx.steering?.drain()
		if (stranded) {
			const message = createRuntimeContextMessage(formatSteeringNote(stranded), 'steering')
			this.ctx.recorder.pushMessage(message)
			this.rememberUserMessage(createRuntimeContextMessage(stranded, 'steering'))
		}

		const durable = await deliverDurableInbound(
			this.ctx.recorder,
			this.ctx.durableInbound,
			this.ctx.abortController.signal,
		)
		return queued.length + (stranded ? 1 : 0) + durable
	}

	private recordStep(input: {
		stepNumber: number
		model: string
		servedBy?: StepProvenance
		messageId?: MessageId
		/**
		 * The turn's response. Absent only when the iteration failed before
		 * the provider produced one — see `unfinished`.
		 */
		response?: ChatCompletionResponse
		toolResults: readonly ToolCallOutcome[]
		toolExecutionMs: number
		startedAt: number
		usageBefore: TokenUsage
		costBefore: CostInfo
		/**
		 * Set only by the `catch`, for an iteration that did not finish.
		 *
		 * The same writer builds both records on purpose: a failed turn's
		 * step is a `StepResult` like any other, so a caller reconstructing
		 * cost or history sorts them together instead of discovering that
		 * failures live somewhere else.
		 */
		unfinished?: { finishReason: 'error' | 'cancelled'; failure?: StepFailure }
	}): void {
		const { recorder } = this.ctx
		const toolCalls = input.response?.message.toolCalls ?? []
		const byId = new Map(input.toolResults.map((r) => [r.toolCallId, r]))

		const step: StepResult = {
			stepNumber: input.stepNumber,
			model: input.model,
			...(input.servedBy ? { servedBy: input.servedBy } : {}),
			...(input.messageId ? { messageId: input.messageId } : {}),
			content: input.response?.message.content ?? null,
			toolCalls,
			// Ordered by the tool CALLS, not by completion, so the record
			// matches what the model asked for.
			//
			// On an unfinished step the calls with no outcome are DROPPED
			// rather than filled with `{output: '', isError: false}`. That
			// filler is a reading of "the batch was refused" on the success
			// path, where every call in a batch shares one verdict; under a
			// step that says `error` it would say a tool ran and returned
			// nothing successfully, which is the same lie one level down as
			// the missing step itself.
			toolResults: toolCalls.flatMap((tc) => {
				const outcome = byId.get(tc.id)
				if (input.unfinished && !outcome) return []
				return [
					{
						toolCallId: tc.id,
						toolName: tc.function.name,
						output: outcome?.output ?? '',
						isError: outcome?.isError ?? false,
						...(outcome?.skipped ? { skipped: true as const } : {}),
						durationMs: 0,
					},
				]
			}),
			// The turn's own verdict where there is one. A step that ended in
			// the catch has none — no provider reported `error` or
			// `cancelled` — so `unfinished` wins even when a response had
			// already arrived: a turn that answered and then threw during
			// tool execution did not end in `tool_calls`.
			finishReason: input.unfinished?.finishReason ?? input.response?.finishReason ?? 'error',
			...(input.unfinished?.failure ? { failure: input.unfinished.failure } : {}),
			usage: subtractUsage(recorder.tokenUsage, input.usageBefore),
			costDelta: {
				...recorder.costInfo,
				totalCost: round6(recorder.costInfo.totalCost - input.costBefore.totalCost),
			},
			startedAt: input.startedAt,
			durationMs: Date.now() - input.startedAt,
			toolExecutionMs: input.toolExecutionMs,
		}

		this.steps.push(step)

		if (!input.unfinished) {
			this.ctx.onStepFinish?.(step)
			return
		}

		// Nothing here is allowed to throw over the failure that is already
		// unwinding — the same rule `settleCancelledTurn` states for the
		// cancellation path. A host callback that throws while being told a
		// turn failed would REPLACE the reason the turn failed, so the turn
		// would report the observer's bug and lose the original.
		try {
			this.ctx.onStepFinish?.(step)
		} catch (err) {
			this.ctx.log.warn('onStepFinish threw while recording a failed step', {
				[NAMZU.TURN_ID]: recorder.turnId,
				'namzu.runtime.step': input.stepNumber,
				'exception.message': toErrorMessage(err),
			})
		}
	}

	/** Model responses needing a tool-mode schema correction, separate from host reviews. */
	private toolStructuredAttempts = 0
	private nativeStructuredAttempts = 0
	private structuredOutputDone = false
	private pendingStructuredOutput: unknown
	private structuredReviewAttempts = 0

	private structuredOutputRetryLimit(): number {
		return this.ctx.structuredOutput?.maxRetries ?? DEFAULT_STRUCTURED_OUTPUT_RETRIES
	}

	private stopForStructuredRetryExhaustion(): boolean {
		const { recorder, abortController } = this.ctx
		if (abortController.signal.aborted) {
			recorder.setStopReason('cancelled')
			recorder.markCancelled()
			return true
		}
		if (!this.needsStructuredOutput()) return false
		const attempts =
			this.ctx.structuredOutput?.mode === 'native'
				? this.nativeStructuredAttempts
				: this.toolStructuredAttempts
		if (attempts === 0 || !(attempts > this.structuredOutputRetryLimit())) return false
		recorder.setStopReason('structured_output_failed')
		return true
	}

	/** The compaction circuit breaker asked for the turn to stop (opt-in; see `compactionConfig.circuitBreaker`). */
	private stopForCompactionBreaker(): boolean {
		const reason = compactionBreaker(this.ctx)?.stop
		if (reason === undefined) return false
		this.ctx.recorder.setLastError(reason)
		this.ctx.recorder.setStopReason('error')
		return true
	}

	/** Admission failures have no execution receipt for the repeat-call advisory. */
	private repeatedValidationFailure(results: readonly ToolCallOutcome[]): string | undefined {
		for (const { toolName, inputFailure, output } of results) {
			// Structured output has a separate, configurable correction allowance.
			if (inputFailure !== 'schema_validation' || toolName === STRUCTURED_OUTPUT_TOOL_NAME) continue
			const key = JSON.stringify([toolName, output])
			const count = (this.schemaFailures.get(key) ?? 0) + 1
			this.schemaFailures.set(key, count)
			if (count === 4) {
				return `Stopped after ${count} identical validation failures for "${toolName}" in this turn. ${output}`
			}
		}
		return undefined
	}

	private async recordToolStructuredFailure(
		results: readonly ToolCallOutcome[],
		iteration: number,
	): Promise<boolean> {
		if (
			!this.needsStructuredOutput() ||
			this.ctx.structuredOutput?.mode === 'native' ||
			this.ctx.abortController.signal.aborted ||
			!results.some(
				(result) => result.toolName === STRUCTURED_OUTPUT_TOOL_NAME && result.inputFailure,
			)
		)
			return false
		// One model response consumes one correction, even with several invalid calls.
		await this.recordToolStructuredCorrection(iteration)
		return true
	}

	private async recordToolStructuredCorrection(iteration: number): Promise<void> {
		this.toolStructuredAttempts++
		const { recorder } = this.ctx
		recorder.pushMessage(
			createRuntimeContextMessage(STRUCTURED_OUTPUT_REPROMPT, 'structured-output'),
		)
		// Commit the full answered batch, feedback and allowance before another request
		// or handoff. A failed checkpoint must not buy another correction opportunity.
		const checkpoint = await this.ctx.checkpointMgr.create(recorder, iteration)
		await this.ctx.emitEvent({
			type: 'checkpoint_created',
			turnId: recorder.turnId,
			checkpointId: checkpoint.id,
			iteration,
		})
	}

	/** True while a structured output was demanded and has not arrived. */
	private needsStructuredOutput(): boolean {
		return this.ctx.structuredOutput !== undefined && !this.structuredOutputDone
	}

	/**
	 * The answer a terminal tool produced, or `undefined` to keep looping.
	 *
	 * Deliberately narrow. A terminal call decides the turn only when it is
	 * the ONLY call the model made in that turn: a model that asked for
	 * other work meant to see those results, and settling here would throw
	 * away answers it requested. A failed or skipped terminal call also
	 * needs another model turn: its receipt is not an executed answer.
	 * These cases fall through to the ordinary path, and each says so in
	 * the log rather than quietly costing the relay the flag was set to
	 * avoid.
	 */
	private terminalToolOutput(
		results: readonly ToolCallOutcome[],
		response: ChatCompletionResponse,
	): ToolCallOutcome | undefined {
		if (this.ctx.structuredOutput?.mode === 'native') return undefined
		const terminal = results.filter((r) => this.ctx.tools.get(r.toolName)?.terminal === true)
		if (terminal.length === 0) return undefined

		const callCount = response.message.toolCalls?.length ?? 0
		if (callCount > 1) {
			this.ctx.log.info('Terminal tool shared its turn — relaying instead of settling', {
				[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
				[GENAI.TOOL_NAME]: terminal[0]?.toolName,
				'namzu.runtime.calls_in_turn': callCount,
			})
			return undefined
		}

		const hit = terminal[0]
		if (!hit || hit.isError || hit.skipped) {
			this.ctx.log.info(
				hit?.skipped
					? 'Terminal tool was skipped — returning its receipt to the model'
					: 'Terminal tool failed — returning the error to the model',
				{
					[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
					[GENAI.TOOL_NAME]: hit?.toolName,
				},
			)
			return undefined
		}
		return hit
	}

	/**
	 * Record the structured output if this batch produced one.
	 *
	 * The tool validates against the Zod schema before its `execute` runs,
	 * so reaching here successfully means the value is already valid — a
	 * failed parse comes back as an error result and simply does not
	 * satisfy the demand, which sends the loop round again. A hook-skipped
	 * receipt did not execute the tool and is not a candidate either.
	 *
	 * Narrow in the same way {@link terminalToolOutput} is, for its stated
	 * reason and one that is sharper here. The neighbour refuses a shared
	 * turn because "a model that asked for other work meant to see those
	 * results". That applies unchanged. But the batch has ALREADY executed
	 * by the time this runs — `runToolReview` settles it, side effects
	 * included, before either of these is consulted — so settling here is
	 * worse than discarding an answer the model wanted: the work happened,
	 * its results went into the transcript, and the turn ended before any
	 * model turn could read them. Nothing consumed what was spent, and
	 * nothing said so.
	 *
	 * Sharper, too, because of WHEN this value was produced. The model
	 * emitted its final answer in the same turn as a request for
	 * information it had not yet received — it would not have asked
	 * otherwise — so the answer is under-informed on the model's own
	 * account, and settling ships it as final.
	 *
	 * So: relay, do not settle. The results are already in the transcript,
	 * the demand is still unsatisfied, and the next turn produces the
	 * answer with them in hand. Refusing to EXECUTE the batch was the other
	 * candidate and is wrong — the defect is not that the tools ran, it is
	 * that nobody read them, and denying a model work it asked for to
	 * protect an answer it has not finished forming gives up a real
	 * capability for nothing. The price is one extra turn when the paired
	 * call was a pure side effect whose result the model did not need;
	 * that is the price `terminalToolOutput` already pays, and a model
	 * avoids it by not pairing.
	 *
	 * NOT charged to `maxRetries`. That budget bounds a model that cannot
	 * satisfy the SCHEMA, and this one did. A turn reading two files a turn
	 * while optimistically attaching its answer is making progress, and it
	 * must not die reported as `structured_output_failed` — a failure that
	 * did not happen. `maxIterations` is the bound for a model that keeps
	 * doing work, and it is the bound the neighbour relies on for the
	 * identical pathology.
	 */
	private async captureStructuredOutput(
		results: readonly ToolCallOutcome[],
		response: ChatCompletionResponse,
		reviewRequest: ReviewRequest,
		model: string,
	): Promise<'absent' | 'accepted' | 'retry' | 'exhausted' | 'cancelled'> {
		if (!this.needsStructuredOutput() || this.ctx.structuredOutput?.mode === 'native')
			return 'absent'
		const hit = results.find(
			(r) => r.toolName === STRUCTURED_OUTPUT_TOOL_NAME && !r.isError && !r.skipped,
		)
		if (!hit) return 'absent'

		const callCount = response.message.toolCalls?.length ?? 0
		if (callCount > 1) {
			this.ctx.log.info('Structured output shared its turn — relaying instead of settling', {
				[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
				'namzu.runtime.calls_in_turn': callCount,
			})
			return 'absent'
		}

		let parsed: unknown
		try {
			parsed =
				this.ctx.structuredOutput?.toolResultRetention === 'durable'
					? parseStructuredResultJson(
							hit.structuredResultJson === undefined ? hit.output : hit.structuredResultJson,
						)
					: JSON.parse(hit.output)
		} catch {
			// Screening, hooks or output budgeting can change the validated
			// tool's receipt. A raw-text fallback is not a structured result;
			// do not recover input/data that bypasses those boundaries either.
			throw new Error(
				'Structured output requires an intact JSON tool result; check result transformations, increase maxToolOutputChars to fit the result, or use native mode with a capable provider',
			)
		}
		return this.reviewStructuredOutput(parsed, reviewRequest, model)
	}

	private publishStructuredOutput(): void {
		this.ctx.recorder.setStructuredOutput(this.pendingStructuredOutput)
		this.structuredOutputDone = true
	}

	private async reviewStructuredOutput(
		parsed: unknown,
		reviewRequest: ReviewRequest,
		model: string,
	): Promise<'accepted' | 'retry' | 'exhausted' | 'cancelled'> {
		if (this.ctx.abortController.signal.aborted) return 'cancelled'
		const reviewer = this.ctx.structuredOutput?.review
		if (reviewer) {
			const signal = this.ctx.abortController.signal
			if (signal.aborted) return 'cancelled'
			let onAbort: () => void = () => {}
			const aborted = new Promise<never>((_resolve, reject) => {
				onAbort = () => reject(signal.reason ?? new Error('Structured review cancelled'))
				signal.addEventListener('abort', onAbort, { once: true })
			})
			let verdict: AnswerReview
			const inference = createCallbackInference(this.ctx, model, 'review')
			try {
				verdict = await Promise.race([
					Promise.resolve().then(() => {
						signal.throwIfAborted()
						return reviewer(structuredClone(parsed), {
							sessionId: this.ctx.recorder.sessionId,
							turnId: this.ctx.recorder.turnId,
							iteration: this.ctx.recorder.currentIteration,
							signal,
							messages: this.ctx.recorder.messages,
							...reviewRequest,
							generateText: inference.generateText,
						})
					}),
					aborted,
				])
			} catch (error) {
				if (signal.aborted) return 'cancelled'
				throw error
			} finally {
				inference.close()
				signal.removeEventListener('abort', onAbort)
			}
			if (signal.aborted) return 'cancelled'
			if (!verdict || typeof verdict.accept !== 'boolean')
				throw new Error('Structured reviewer returned an invalid verdict')
			if (!verdict.accept) {
				if (typeof verdict.feedback !== 'string' || verdict.feedback.trim().length === 0)
					throw new Error('Structured reviewer rejection requires feedback')
				this.structuredReviewAttempts++
				this.ctx.recorder.pushMessage(
					createRuntimeContextMessage(verdict.feedback, 'answer-review'),
				)
				// Persist both the feedback and its consumed allowance before the
				// next request. This checkpoint is not an approval/park boundary.
				const checkpoint = await this.ctx.checkpointMgr.create(
					this.ctx.recorder,
					this.ctx.recorder.currentIteration,
				)
				await this.ctx.emitEvent({
					type: 'checkpoint_created',
					turnId: this.ctx.recorder.turnId,
					checkpointId: checkpoint.id,
					iteration: this.ctx.recorder.currentIteration,
				})
				if (signal.aborted) return 'cancelled'
				return this.structuredReviewAttempts >
					(this.ctx.structuredOutput?.maxReviews ?? DEFAULT_ANSWER_REVIEW_LIMIT)
					? 'exhausted'
					: 'retry'
			}
		}
		this.pendingStructuredOutput = parsed
		return 'accepted'
	}

	/** A reviewer failure aborts settlement; only an explicit rejection requests correction. */
	private async reviewAnswer(
		answer: string,
		reviewRequest: ReviewRequest,
		model: string,
	): Promise<AnswerReview | undefined> {
		const reviewer = this.ctx.reviewAnswer
		const signal = this.ctx.abortController.signal
		if (!reviewer || signal.aborted) return undefined
		let onAbort = () => {}
		const aborted = new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(signal.reason ?? new Error('Answer review cancelled'))
			signal.addEventListener('abort', onAbort, { once: true })
		})
		const inference = createCallbackInference(this.ctx, model, 'review')
		try {
			const verdict = await Promise.race([
				Promise.resolve().then(() => {
					signal.throwIfAborted()
					return reviewer(answer, {
						sessionId: this.ctx.recorder.sessionId,
						turnId: this.ctx.recorder.turnId,
						iteration: this.ctx.recorder.currentIteration,
						signal,
						messages: this.ctx.recorder.messages,
						...reviewRequest,
						generateText: inference.generateText,
					})
				}),
				aborted,
			])
			if (signal.aborted) return undefined
			if (!verdict || typeof verdict.accept !== 'boolean')
				throw new Error('Answer reviewer returned an invalid verdict')
			if (!verdict.accept && (typeof verdict.feedback !== 'string' || !verdict.feedback.trim()))
				throw new Error('Answer reviewer rejection requires feedback')
			return verdict
		} catch (error) {
			if (signal.aborted) return undefined
			throw new AnswerReviewFailure(error)
		} finally {
			inference.close()
			signal.removeEventListener('abort', onAbort)
		}
	}

	/** Evaluate the caller's halt predicate, if there is one. */
	private async shouldStop(): Promise<boolean> {
		const stopWhen = this.ctx.stopWhen
		const latestStep = this.steps.at(-1)
		if (!stopWhen || !latestStep) return false
		try {
			return await stopWhen({
				steps: this.steps,
				latestStep,
				totalUsage: this.ctx.recorder.tokenUsage,
				totalCost: this.ctx.recorder.costInfo,
			})
		} catch (err) {
			// A throwing predicate must not kill a turn that is otherwise
			// healthy; failing open keeps the existing budgets in charge.
			this.ctx.log.error('Stop condition threw — continuing the turn', {
				[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
				'exception.message': toErrorMessage(err),
			})
			return false
		}
	}

	private hasRunningAgentTasks(): boolean {
		if (!this.ctx.taskGateway) return false
		return this.ctx.taskGateway
			.listTasks()
			.some((t) => t.state !== 'completed' && t.state !== 'failed' && t.state !== 'canceled')
	}

	/** Media the provider could not process was left out of a request that then went through. */
	private async noteMediaRemoved(removal: MediaRemoval): Promise<void> {
		this.ctx.log.warn('Media the provider rejected was left out of the request', {
			[GENAI.SYSTEM]: this.ctx.provider.id,
			'namzu.request.media_removed': removal.count,
		})
		const noun = removal.count === 1 ? 'a file' : `${removal.count} files`
		const it = removal.count === 1 ? 'it' : 'they'
		await this.ctx.emitEvent?.({
			type: 'capability_warning',
			turnId: this.ctx.recorder.turnId,
			capability: removal.kind === 'document' ? 'documents' : 'vision',
			// The person's own latest attachment is named as such; a count limit is
			// not a fault in any file.
			contentSource: removal.current
				? 'media-removed-current'
				: removal.limit
					? 'media-limit'
					: 'media-removed',
			providerId: this.ctx.provider.id,
			message: removal.limit
				? `The conversation holds more files than the provider accepts at once, so ${noun} (the oldest) ${removal.count === 1 ? 'was' : 'were'} left out of the request. The conversation still holds ${it}.`
				: `The provider could not process ${noun}${removal.current ? ' attached to your latest message' : ' in this conversation'}, so ${it} ${removal.count === 1 ? 'was' : 'were'} left out of the request. The conversation still holds ${it}.`,
		})
	}

	private async acceptProviderRejectedImage(identity: RequestImageIdentity): Promise<void> {
		const repaired = markProviderRejectedImage(this.ctx.recorder.messages, identity)
		if (repaired.count === 0) {
			throw new Error('Provider-rejected image recovery could not find its durable source image')
		}
		this.ctx.recorder.replaceMessages(repaired.messages)
		await this.ctx.emitEvent?.({
			type: 'message_history_repaired',
			turnId: this.ctx.recorder.turnId,
			source: 'provider-rejected-image',
			duplicateToolResultsRemoved: 0,
			orphanedToolResultsRemoved: 0,
			syntheticToolResultsInserted: 0,
			providerRejectedImagesSuppressed: repaired.count,
		})
	}

	/**
	 * A reply the provider declined to give.
	 *
	 * The refused reply never enters the history sent next, except on the
	 * same-model retry, where the stopped partial reply stays so the model can
	 * see what to avoid. At most one automatic retry of each kind per turn:
	 *
	 * 1. Another model of the same provider, when the provider names one and
	 *    the host has not turned `refusalFallback` off. The model is kept for
	 *    the rest of the turn and announced in a `model_refusal` event.
	 * 2. The same model once more, only when the refused reply had partial
	 *    text or tool calls: unfinished calls get an error result and the
	 *    model is told the reply was stopped.
	 * 3. Otherwise the turn settles `refused`.
	 */
	private async *recoverFromRefusal(input: {
		response: ChatCompletionResponse
		messageId: MessageId
		stepModel: string
		servedBy: StepProvenance
		forceFinalize: boolean
		/** The limit that asked for this closing step; it stays the reason the turn ended. */
		limitStopReason?: StopReason | undefined
		iterationNum: number
		stepStartedAt: number
		usageBefore: TokenUsage
		costBefore: CostInfo
	}): AsyncGenerator<SessionEvent, 'retry' | 'settled'> {
		const { recorder } = this.ctx
		const { response, servedBy, iterationNum } = input
		const refusal = response.refusal ?? {}
		const toolCalls = response.message.toolCalls ?? []
		const hasPartial =
			(response.message.content !== null && response.message.content.length > 0) ||
			toolCalls.length > 0

		this.ctx.log.warn('The model declined to answer', {
			[NAMZU.TURN_ID]: recorder.turnId,
			[NAMZU.ITERATION]: iterationNum,
			'namzu.runtime.model': servedBy.model,
			'namzu.runtime.refusal_category': refusal.category,
			'namzu.runtime.has_partial_output': hasPartial,
		})

		const announce = async (outcome: 'fallback' | 'retry' | 'declined', fallbackModel?: string) => {
			await this.ctx.emitEvent({
				type: 'model_refusal',
				turnId: recorder.turnId,
				iteration: iterationNum,
				model: servedBy.model,
				providerId: servedBy.providerId,
				outcome,
				...(fallbackModel !== undefined ? { fallbackModel } : {}),
				...(refusal.category ? { category: refusal.category } : {}),
				...(refusal.explanation ? { explanation: refusal.explanation } : {}),
			})
		}
		const closeIteration = async () => {
			this.recordStep({
				stepNumber: iterationNum,
				model: input.stepModel,
				servedBy,
				messageId: input.messageId,
				response,
				toolResults: [],
				toolExecutionMs: 0,
				startedAt: input.stepStartedAt,
				usageBefore: input.usageBefore,
				costBefore: input.costBefore,
			})
			await this.ctx.emitEvent({
				type: 'iteration_completed',
				turnId: recorder.turnId,
				iteration: iterationNum,
				hasToolCalls: false,
			})
		}

		if (this.ctx.abortController.signal.aborted) {
			recorder.setStopReason('cancelled')
			recorder.markCancelled()
			await closeIteration()
			yield* this.ctx.drainPending()
			return 'settled'
		}

		const withholdKeys = this.ctx.withholdOnRefusal
		if (
			!input.forceFinalize &&
			!this.refusalWithholdUsed &&
			withholdKeys &&
			this.ctx.withheldKeys
		) {
			const carried = withholdKeys.filter(
				(key) =>
					!this.ctx.withheldKeys?.has(key) &&
					recorder.messages.some((message) => turnContextKey(message) === key),
			)
			if (carried.length > 0) {
				this.refusalWithholdUsed = true
				for (const key of carried) this.ctx.withheldKeys.add(key)
				const memoryIds = carried.includes(RECALLED_MEMORY_ENTRY_KEY)
					? recalledMemoryIds(turnContextEntries(recorder.messages, RECALLED_MEMORY_ENTRY_KEY))
					: []
				await this.ctx.emitEvent({
					type: 'model_refusal',
					turnId: recorder.turnId,
					iteration: iterationNum,
					model: servedBy.model,
					providerId: servedBy.providerId,
					outcome: 'withheld',
					withheldKeys: carried,
					...(memoryIds.length > 0 ? { withheldMemoryIds: memoryIds } : {}),
					...(refusal.category ? { category: refusal.category } : {}),
					...(refusal.explanation ? { explanation: refusal.explanation } : {}),
				})
				await closeIteration()
				yield* this.ctx.drainPending()
				return 'retry'
			}
		}

		if (!input.forceFinalize && !this.refusalFallbackUsed && this.ctx.refusalFallback !== 'off') {
			const next = await this.refusalFallbackModel(input.stepModel, refusal)
			if (next !== undefined) {
				this.refusalFallbackUsed = true
				this.refusalPinnedModel = next
				await announce('fallback', next)
				await closeIteration()
				yield* this.ctx.drainPending()
				return 'retry'
			}
		}

		if (!input.forceFinalize && !this.refusalRetryUsed && hasPartial) {
			this.refusalRetryUsed = true
			recorder.pushMessage(
				withStreamedMessageIdentity(
					createAssistantMessage(
						response.message.content,
						toolCalls.length > 0 ? toolCalls : undefined,
						response.message.reasoning,
						response.message.citations,
						{
							type: 'model',
							...servedBy,
							...(response.message.replayState !== undefined
								? { replayState: response.message.replayState }
								: {}),
						},
						response.message.textParts,
					),
					input.messageId,
				),
			)
			for (const call of toolCalls) {
				recorder.pushMessage(createToolMessage(REFUSED_REPLY_CALL_RESULT, call.id, true))
			}
			recorder.pushMessage(
				createRuntimeContextMessage(REFUSED_REPLY_RETRY_MESSAGE, 'refusal-retry'),
			)
			await announce('retry')
			await closeIteration()
			yield* this.ctx.drainPending()
			return 'retry'
		}

		recorder.setLastError(
			`${servedBy.model} declined to answer this message${refusal.explanation ? `: ${refusal.explanation}` : '.'}`,
		)
		// A closing step that a limit asked for keeps that limit as the reason
		// the turn ended; the refusal is still announced.
		recorder.setStopReason(input.limitStopReason ?? 'refused')
		await announce('declined')
		await closeIteration()
		yield* this.ctx.drainPending()
		return 'settled'
	}

	/**
	 * Another model to try after `model` declined, or `undefined` when there is
	 * none. Only the provider can say: it names its own recommendation or its
	 * own declared order, checked against what this credential can serve. A
	 * chain member declared with a model of its own cannot be swapped, because
	 * the chain would put its own model back on the request.
	 */
	private async refusalFallbackModel(
		model: string,
		refusal: NonNullable<ChatCompletionResponse['refusal']>,
	): Promise<string | undefined> {
		if (this.ctx.servingMember?.()?.model !== undefined) return undefined
		const pick = this.ctx.provider.refusalFallbackFor
		if (!pick) return undefined
		try {
			const next = await pick.call(
				this.ctx.provider,
				model,
				refusal,
				this.ctx.abortController.signal,
			)
			return next !== undefined && next.length > 0 && next !== model ? next : undefined
		} catch (err) {
			this.ctx.log.warn('The provider could not name a model to retry a refusal on', {
				'exception.message': toErrorMessage(err),
			})
			return undefined
		}
	}

	/**
	 * Take back the outcome record a checkpoint kept. Done at first use rather
	 * than at construction: the checkpoint is read after this is built. A turn
	 * resumed from a checkpoint with no record cannot say what came before it,
	 * so it keeps none.
	 */
	private hydrateOutcome(): void {
		if (this.outcomeHydrated) return
		this.outcomeHydrated = true
		const restored = this.ctx.checkpointMgr.restoredOutcome
		if (restored?.resumed !== true) return
		if (restored.snapshot === undefined) this.outcomeLedger.markUnrecorded()
		else this.outcomeLedger.restore(restored.snapshot)
	}

	/**
	 * Whether a call is one the outcome record may treat as only looking. The
	 * goal tools write the goal's own record, never the workspace; counting a
	 * report of completion as a possible change would make every check before it
	 * read as not known to be fresh.
	 */
	private lookedOnly(toolName: string, input: unknown): boolean {
		if ((SESSION_GOAL_TOOL_NAMES as readonly string[]).includes(toolName)) return true
		try {
			return !callChangedState(toolName, this.ctx.tools.get(toolName)?.isReadOnly?.(input), false)
		} catch {
			return false
		}
	}

	private parsedInput(call: ToolCall | undefined): unknown {
		try {
			return call ? JSON.parse(call.function.arguments) : undefined
		} catch {
			return undefined
		}
	}

	/**
	 * Before a step's calls run: the first one that could change the workspace
	 * takes the starting fingerprint. A failure here must not fail the turn.
	 */
	async outcomeBefore(response: ChatCompletionResponse): Promise<void> {
		try {
			this.hydrateOutcome()
			const pending: PendingOutcomeCall[] = (response.message.toolCalls ?? []).map((call) => {
				const input = this.parsedInput(call)
				return {
					toolName: call.function.name,
					input,
					readOnly: this.lookedOnly(call.function.name, input),
				}
			})
			await this.outcomeLedger.before(pending)
		} catch (err) {
			this.ctx.log.warn('The outcome record could not take its starting point', {
				'exception.message': toErrorMessage(err),
			})
		}
	}

	/** Feed the outcome record the calls of one finished step. */
	async outcomeObserve(
		step: number,
		response: ChatCompletionResponse,
		results: readonly ToolCallOutcome[],
	): Promise<void> {
		try {
			this.hydrateOutcome()
			const calls = new Map((response.message.toolCalls ?? []).map((c) => [c.id, c]))
			const seen: OutcomeCall[] = results.map((result) => {
				const input = this.parsedInput(calls.get(result.toolCallId))
				return {
					toolName: result.toolName,
					input,
					isError: result.isError,
					...(result.skipped ? { skipped: true } : {}),
					...(result.notRun ? { notRun: true } : {}),
					...(result.launched ? { launched: true } : {}),
					readOnly: this.lookedOnly(result.toolName, input),
					...(result.facts ? { facts: result.facts } : {}),
				}
			})
			await this.outcomeLedger.observe(step, seen)
		} catch (err) {
			this.ctx.log.warn('The outcome record could not read a step', {
				'exception.message': toErrorMessage(err),
			})
		}
	}

	/**
	 * The host's say before the turn ends (`TurnConfig.outcome.beforeEnd`): a note
	 * for the model, or `undefined` to let the turn end. Bounded, and a hook that
	 * fails never fails the turn.
	 */
	async askBeforeEnd(finalMessage = ''): Promise<string | undefined> {
		const hook = this.ctx.turnConfig.outcome?.beforeEnd
		if (hook === undefined || this.beforeEndNotes >= MAX_BEFORE_END_NOTES) return undefined
		try {
			const note = await hook(
				async () => {
					this.hydrateOutcome()
					return await this.outcomeLedger.preview()
				},
				{
					finalMessage,
					recordCheck: async (check) => {
						this.hydrateOutcome()
						await this.outcomeLedger.recordHostCheck(check)
					},
				},
			)
			if (typeof note !== 'string' || note.trim() === '') return undefined
			this.beforeEndNotes += 1
			return note
		} catch (err) {
			this.ctx.log.warn('The host hook before the turn ends failed; the turn ends', {
				'exception.message': toErrorMessage(err),
			})
			return undefined
		}
	}

	/**
	 * The hand-back this step made, when the setting is on and `hand_back_task`
	 * succeeded; the first one when the model made several (the rest were refused).
	 */
	private takeHandBack(
		results: readonly ToolCallOutcome[],
		response: ChatCompletionResponse,
	): HandBack | undefined {
		if (this.ctx.turnConfig.handBack !== true) return undefined
		const hit = results.find(
			(r) => r.toolName === HAND_BACK_TOOL_NAME && r.isError !== true && r.skipped !== true,
		)
		if (!hit) return undefined
		const call = (response.message.toolCalls ?? []).find((c) => c.id === hit.toolCallId)
		return call ? parseHandBack(call.function.arguments) : undefined
	}

	/** The outcome record as the turn leaves it; `undefined` when none was kept. */
	async takeOutcome(): Promise<TurnOutcome | undefined> {
		try {
			this.hydrateOutcome()
			return await this.outcomeLedger.finish()
		} catch (err) {
			this.ctx.log.warn('The outcome record could not be settled', {
				'exception.message': toErrorMessage(err),
			})
			return undefined
		}
	}

	/** Feed the completion audit the calls of one finished step. */
	private observeAudit(
		response: ChatCompletionResponse,
		results: readonly ToolCallOutcome[],
	): void {
		const audit = this.completionAudit
		if (!audit) return
		const calls = new Map((response.message.toolCalls ?? []).map((c) => [c.id, c]))
		audit.observe(
			results.map((result) => {
				let input: unknown
				try {
					const call = calls.get(result.toolCallId)
					input = call ? JSON.parse(call.function.arguments) : undefined
				} catch {
					input = undefined
				}
				return { toolName: result.toolName, input, isError: result.isError }
			}),
		)
	}

	/**
	 * Feed the stall monitor one finished step and act on its verdict: a nudge
	 * is recorded as a message, a force makes the next step an action step.
	 */
	private observeStall(
		response: ChatCompletionResponse,
		results: readonly ToolCallOutcome[],
	): void {
		const monitor = this.stallMonitor
		if (!monitor) return
		const calls = new Map((response.message.toolCalls ?? []).map((c) => [c.id, c]))
		let changedState = false
		const question = asksQuestion(this.latestUserMessage?.content)
		const cannotChange = this.stepCannotChange
		for (const result of results) {
			const call = calls.get(result.toolCallId)
			let readOnly: boolean | undefined
			try {
				const input = call ? JSON.parse(call.function.arguments) : undefined
				readOnly = this.ctx.tools.get(result.toolName)?.isReadOnly?.(input)
			} catch {
				readOnly = undefined
			}
			if (callMadeProgress(result.toolName, readOnly, result.isError, cannotChange)) {
				// The same tool with the same input and the same result as an
				// earlier call this turn changed nothing, whatever the tool is,
				// except a file edit: applying, reverting and applying again is
				// deliberate work whose reply is the same each time.
				if (
					EDIT_TOOLS.has(result.toolName) ||
					!this.seenAgain(result.toolName, call, result.output)
				) {
					changedState = true
				}
			}
		}
		const reasoningChars = (response.message.reasoning ?? []).reduce(
			(n, block) => n + (block.text?.length ?? 0),
			0,
		)
		const directive = monitor.observe({
			reasoningChars,
			changedState,
			question,
			cannotChange,
		})
		if (directive.kind === 'nudge') {
			this.ctx.log.info('Many steps without a change — nudging the model to act', {
				[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
			})
			this.ctx.recorder.pushMessage(createRuntimeContextMessage(directive.text, 'progress-nudge'))
		} else if (directive.kind === 'force') {
			this.ctx.log.info('Still no change after the nudge — forcing an action step', {
				[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
			})
			this.forceActionNextStep = true
		}
	}

	/** Whether every tool offered to the step in flight only reads. */
	private stepCannotChange = false

	/**
	 * Whether an agent given these tools can change nothing: each one declares
	 * itself read-only without being shown an input (the test the read-only
	 * sub-agents' roster uses), task-list tools and `send_message` aside. A tool that does not say,
	 * or that says so only for some inputs, counts as one that can change things.
	 */
	private toolsCannotChange(llmTools: readonly { function: { name: string } }[]): boolean {
		let looked = false
		for (const { function: fn } of llmTools) {
			if (isSetAsideTool(fn.name)) continue
			try {
				if (this.ctx.tools.get(fn.name)?.isReadOnly?.(undefined) !== true) return false
			} catch {
				return false
			}
			looked = true
		}
		return looked
	}

	/** Fingerprints of the calls this turn has finished, for {@link seenAgain}. */
	private readonly finishedCalls = new Set<string>()

	/**
	 * Whether this call, with this input and this output, was already finished
	 * earlier in the turn; records it either way. A call that gave the same
	 * answer twice did not move anything the second time.
	 */
	private seenAgain(toolName: string, call: ToolCall | undefined, output: string): boolean {
		const key = createHash('sha256')
			.update(`${toolName}\0${call?.function.arguments ?? ''}\0${output}`)
			.digest('hex')
		if (this.finishedCalls.has(key)) return true
		this.finishedCalls.add(key)
		return false
	}

	private async requestFinalResponse(
		model: string,
		reason: StopReason,
	): Promise<StopReason | undefined> {
		if (this.ctx.structuredOutput?.mode === 'native') return 'structured_output_failed'

		const lastAssistant = [...this.ctx.recorder.messages]
			.reverse()
			.find((m) => m.role === 'assistant')

		const hasResult =
			lastAssistant?.content !== null &&
			lastAssistant?.content !== undefined &&
			lastAssistant.content.length > 0

		if (hasResult) return
		// An empty completion may itself have exhausted the turn. This fallback
		// is another billed request, so it must pass the same hard limits as
		// the next normal iteration and preserve their unfinished stop reason.
		const guardResult = this.ctx.guard.beforeIteration(
			this.ctx.recorder,
			this.ctx.abortController.signal,
		)
		if (guardResult.shouldStop) return guardResult.stopReason

		this.ctx.log.info('Requesting final response after empty completion', {
			'namzu.runtime.reason': reason,
		})

		try {
			// The working-memory slot leaves the system run exactly as it does
			// for a normal step, and for the same cache reason.
			const workingMemory = splitWorkingMemoryForRequest(this.ctx.recorder.messages)
			const finalHistory = [
				...workingMemory.history,
				...(workingMemory.context ? [workingMemory.context] : []),
			]
			const finalMessages = projectRequestRichContent(
				withoutVoidAssistantTurns(this.projectObservations(framePastedMessages(finalHistory))),
				this.richContentBudget(),
				{ imagesReadable: this.modelReadsImages(model) },
			)
			// The closing directive is the last thing the model reads: after
			// the working memory above.
			finalMessages.push(
				createRuntimeContextMessage(
					`[SYSTEM] Turn is ending due to ${reason}. ${CLOSING_RESPONSE_GUIDANCE}`,
					'limit-finalization',
				),
			)
			await this.reportUnsupportedToolResults(finalMessages)

			// Same cache discipline as the forced-final iteration: keep the
			// tools param identical to prior iterations (cache prefix intact,
			// no 400 on tool blocks in history) and forbid use via tool_choice.
			const finalTools = this.ctx.tools.toLLMTools(this.ctx.allowedTools)
			const finalEnforced = enforcedModelInputToolNames(this.ctx.tools, finalTools)
			const requestedMember = this.ctx.servingMember?.() ?? {
				index: 0,
				providerId: this.ctx.provider.id,
			}
			const requestedRoute: StepProvenance = {
				providerId: requestedMember.providerId,
				model: requestedMember.model ?? model,
				chainIndex: requestedMember.index,
			}
			const finalParams = {
				model,
				providerRoute: requestedRoute,
				messages: finalMessages,
				tools: finalTools.length > 0 ? finalTools : undefined,
				...(finalEnforced ? { enforceToolInputSchema: finalEnforced } : {}),
				toolChoice: finalTools.length > 0 ? 'none' : undefined,
				temperature: this.ctx.turnConfig.temperature,
				maxTokens: this.ctx.turnConfig.maxResponseTokens,
				cacheControl: { type: 'auto' },
				cacheKey: this.ctx.recorder.sessionId,
				...(this.ctx.turnConfig.thinking ? { thinking: this.ctx.turnConfig.thinking } : {}),
				// This turn is a hand-maintained duplicate of the one above, which
				// is exactly the shape a field goes missing from — so it is tested
				// separately rather than assumed to have been kept in step.
				...(this.ctx.turnConfig.effort ? { effort: this.ctx.turnConfig.effort } : {}),
				...(this.ctx.turnConfig.speed ? { speed: this.ctx.turnConfig.speed } : {}),
				// Cancellable too: a Stop during the closing summary must not
				// stream to completion.
				signal: this.ctx.abortController.signal,
			} satisfies import('../../../types/provider/index.js').ChatCompletionParams
			const response = await collectChatCompletion(
				streamWithProviderRejectedImageRecovery(
					this.ctx.provider,
					finalParams,
					(identity) => this.acceptProviderRejectedImage(identity),
					undefined,
					this.textOnlyRecovery(model),
					this.requestRepair,
				),
			)

			const servingMember = this.ctx.servingMember?.() ?? requestedMember
			const servedBy: StepProvenance = {
				providerId: servingMember.providerId,
				model: servingMember.model ?? model,
				chainIndex: servingMember.index,
			}
			this.ctx.recorder.accumulateUsage(response.usage, {
				providerId: servedBy.providerId,
				model: servedBy.model,
			})

			// A closing request the provider declined has nothing to add, and its
			// empty reply must not be stored or sent again.
			if (response.finishReason === 'content_filter') {
				this.ctx.log.warn('The closing response was declined by the model', {
					[NAMZU.TURN_ID]: this.ctx.recorder.turnId,
					'namzu.runtime.model': servedBy.model,
				})
				return undefined
			}

			const finalMessageId = generateMessageId()
			const assistantMsg = withStreamedMessageIdentity(
				createAssistantMessage(
					response.message.content,
					undefined,
					response.message.reasoning,
					response.message.citations,
					{
						type: 'model',
						...servedBy,
						...(response.message.replayState !== undefined
							? { replayState: response.message.replayState }
							: {}),
					},
					response.message.textParts,
				),
				finalMessageId,
			)
			this.ctx.recorder.pushMessage(assistantMsg)
			await this.ctx.emitEvent({
				type: 'message_started',
				turnId: this.ctx.recorder.turnId,
				iteration: this.ctx.recorder.currentIteration,
				messageId: finalMessageId,
			})
			// This call was collected, so it produced no live deltas. Publish
			// its actual text before completion as the normal stream does;
			// otherwise a streaming host can show the turn ending with no answer.
			const parts = response.message.textParts
			if (parts?.length) {
				for (const part of parts) {
					if (!part.text) continue
					await this.ctx.emitEvent({
						type: 'text_delta',
						turnId: this.ctx.recorder.turnId,
						iteration: this.ctx.recorder.currentIteration,
						messageId: finalMessageId,
						text: part.text,
						textPart: {
							id: part.id,
							...(part.phase ? { phase: part.phase } : {}),
						},
					})
				}
			} else if (response.message.content) {
				await this.ctx.emitEvent({
					type: 'text_delta',
					turnId: this.ctx.recorder.turnId,
					iteration: this.ctx.recorder.currentIteration,
					messageId: finalMessageId,
					text: response.message.content,
				})
			}
			await this.ctx.emitEvent({
				type: 'message_completed',
				turnId: this.ctx.recorder.turnId,
				iteration: this.ctx.recorder.currentIteration,
				messageId: finalMessageId,
				stopReason: 'forced_finalize',
				usage: response.usage,
				content: response.message.content ?? undefined,
				...(response.message.textParts ? { textParts: response.message.textParts } : {}),
			})
		} catch (err) {
			this.ctx.log.error('Failed to get final response', {
				'exception.message': toErrorMessage(err),
			})
		}
		return undefined
	}
}

/**
 * Fold whatever ended an iteration into the record a reader gets.
 *
 * Classified through `classifyProviderError` — the same call the catch
 * already makes to decide whether compaction relief applies — so the step's
 * verdict and the loop's own decision cannot drift apart. It also handles a
 * failure that is not a provider failure at all: the code set's `unknown`
 * means "unclassifiable", which is the true answer for a plugin hook that
 * threw and is left saying so rather than dressed up as something specific.
 */
function describeStepFailure(err: unknown, providerId: string): StepFailure {
	if (err instanceof AnswerReviewFailure)
		return { message: err.message, code: 'unknown', retryable: false }
	const classified = classifyProviderError(err, providerId)
	return {
		message: toErrorMessage(err),
		code: classified.code,
		...(classified.status !== undefined ? { status: classified.status } : {}),
		retryable: classified.retryable,
	}
}

/** Per-step usage: the delta between two cumulative snapshots. */
function subtractUsage(after: TokenUsage, before: TokenUsage): TokenUsage {
	return {
		promptTokens: after.promptTokens - before.promptTokens,
		completionTokens: after.completionTokens - before.completionTokens,
		totalTokens: after.totalTokens - before.totalTokens,
		cachedTokens: (after.cachedTokens ?? 0) - (before.cachedTokens ?? 0),
		cacheWriteTokens: (after.cacheWriteTokens ?? 0) - (before.cacheWriteTokens ?? 0),
	}
}

/** Cost deltas are subtractions of floats; keep them presentable. */
function round6(n: number): number {
	return Math.round(n * 1e6) / 1e6
}

/**
 * Which of the tools going out on this request have a closed model schema.
 *
 * A driver reads `enforceToolInputSchema` to decide which tool schemas to
 * constrain generation against. Nothing populated it, so every driver that
 * consumed it — three of them — was reading a permanently undefined field
 * and `enforceModelInput: true` on a tool meant nothing end to end.
 *
 * Computed per request rather than once, because the allowed set changes:
 * a deferred tool activated mid-run has to start being enforced from the
 * next call, not the next process.
 */
function enforcedModelInputToolNames(
	registry: ToolManager,
	tools: readonly LLMToolSchema[],
): readonly string[] | undefined {
	const names = tools
		.map((tool) => tool.function.name)
		.filter((name) => registry.get(name)?.enforceModelInput === true)
	return names.length > 0 ? names : undefined
}
