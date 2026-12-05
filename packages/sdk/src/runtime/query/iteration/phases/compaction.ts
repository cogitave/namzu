import {
	providerTriggerFraction,
	resolveContextWindow,
	resolveTriggerThreshold,
} from '../../../../compaction/context-window.js'
import { findDanglingMessages } from '../../../../compaction/dangling.js'
import {
	askPreCompact,
	postCompactSummary,
	startAfterCompaction,
} from '../../../../compaction/hooks.js'
import {
	LOADED_SKILLS_ENTRY_KEY,
	type RenderedSkills,
	adoptableSkills,
	handledSkillNames,
	renderLoadedSkills,
} from '../../../../compaction/loaded-skills.js'
import { replaceableSummaries, summarizeWithModel } from '../../../../compaction/model-summary.js'
import {
	type CompactionPlan,
	DEFAULT_SOFT_TARGET,
	canShedSalienceWorkingSet,
	planCompaction,
	planSalienceWorkingSet,
} from '../../../../compaction/plan.js'
import { precomputeStoreFor } from '../../../../compaction/precompute.js'
import type { ContextReducer, ContextReduction } from '../../../../compaction/reducer.js'
import { createSlidingWindowReducer } from '../../../../compaction/reducer.js'
import {
	carriedWorkingCommands,
	collectToolsUsed,
	keptInstructionFiles,
	renderRestoredContext,
} from '../../../../compaction/restore.js'
import { fitRetainedImages } from '../../../../compaction/retained-images.js'
import { findRetainedIndices } from '../../../../compaction/retention.js'
import { serializeState } from '../../../../compaction/serializer.js'
import {
	COMPACTION_RECOVERY_NOTE,
	buildCompactionMessage,
	collectRevealedTools,
	isCompactionMessage,
} from '../../../../compaction/summary.js'
import {
	estimateMessagesTokens,
	estimateMessagesTokensForModel,
} from '../../../../compaction/token-estimate.js'
import { clearStaleToolResults } from '../../../../compaction/tool-result-editing.js'
import { buildVerifiedSummaryWithBoundedProvider } from '../../../../compaction/verifier.js'
import type { CompactionConfig } from '../../../../config/runtime.js'
import { CHARS_PER_TOKEN } from '../../../../constants/limits.js'
import { NAMZU } from '../../../../constants/telemetry/index.js'
import { invariants } from '../../../../invariants/index.js'
import { resolveTaskModel } from '../../../../model-router/task-router.js'
import {
	type Message,
	createTurnContextEntry,
	turnContextEntries,
} from '../../../../types/message/index.js'
import { applyLifecycleHookResults } from '../../plugin-hooks.js'
import {
	COMPACTION_REFILL_MESSAGE,
	compactionBreaker,
	estimateRefillTokens,
} from './compaction-breaker.js'
import type { IterationContext } from './context.js'
import { armPrecompute, bookPreparedSpend, takePrepared } from './precompute.js'
import { isWorkingMemoryMessage } from './working-memory.js'

// `isCompactionMessage` and the header moved to `compaction/summary.ts` —
// this phase is a layer ABOVE that module, so nothing down there could
// reach them, and a host-callable compaction needs both. Re-exported here
// because `runtime/query/index.ts` already imports it from this path.
export { isCompactionMessage } from '../../../../compaction/summary.js'

/** The selected request model owns the denominator, including overflow recovery. */
export function activeContextWindow(ctx: IterationContext) {
	const model = ctx.contextModel ?? ctx.turnConfig.model
	return resolveContextWindow(
		ctx.compactionConfig?.contextWindowTokens,
		model,
		model === ctx.turnConfig.model ? ctx.providerContextWindow : ctx.activeProviderContextWindow,
	)
}

/**
 * How much a forced pass must shed before the turn is worth retrying.
 *
 * Both floors, whichever is larger. The fraction is what makes the bar
 * scale: shedding 2 KB out of a 900 KB prompt is not relief, and retrying
 * on it spends a whole model call to be told the same thing again. The
 * absolute floor keeps a small prompt from being held to a meaningless
 * fraction of itself.
 */
const MIN_RELIEF_FRACTION = 0.02
const MIN_RELIEF_TOKENS = 500

/**
 * Serialized content size, only for byte-volume telemetry. This is never
 * converted to prompt tokens: compressed image bytes are not model text.
 */
function measureContentChars(content: unknown): number {
	if (typeof content === 'string') return content.length
	if (!Array.isArray(content)) return 0
	let total = 0
	for (const block of content as readonly Record<string, unknown>[]) {
		if (block.type === 'text' && typeof block.text === 'string') total += block.text.length
		else if (block.type === 'image' && typeof block.data === 'string') total += block.data.length
	}
	return total
}

/**
 * Tokens the tool catalogue occupies in every request.
 *
 * The catalogue is assembled separately from the message array and never
 * entered the estimate, so a 30-tool registry — easily 10-20k tokens of
 * JSON Schema — was invisible to the trigger. It is also the most stable
 * part of the prompt, which is exactly why forgetting it biases every
 * reading the same way rather than averaging out.
 */
function estimateToolCatalogTokens(ctx: IterationContext): number {
	try {
		const tools = ctx.tools.toLLMTools(ctx.allowedTools)
		if (tools.length === 0) return 0
		return Math.ceil(JSON.stringify(tools).length / CHARS_PER_TOKEN)
	} catch {
		// The catalogue is an optimisation of the estimate, not a
		// precondition for compacting. A registry that cannot render is a
		// problem for the model call, which will report it far better than
		// a crash inside the trigger would.
		return 0
	}
}

function estimateTokens(ctx: IterationContext): number {
	return (
		estimateMessagesTokensForModel(
			ctx.recorder.messages,
			ctx.contextModel ?? ctx.turnConfig.model,
		) + estimateToolCatalogTokens(ctx)
	)
}

type ToolResultClearPlan = Extract<CompactionPlan, { kind: 'cleared' }>

/** Replace the contents while preserving the live array identity. */
function installMessages(live: Message[], next: readonly Message[]): void {
	live.length = 0
	for (const message of next) live.push(message)
}

/**
 * Publish a status snapshot for a context edit that has already committed.
 *
 * Cumulative usage and cost do not fall when history is shed. The context
 * does, and until the next provider response there is no more authoritative
 * number than the post-edit estimate. Emitting the existing state event at
 * this boundary lets hosts update immediately without inventing a second
 * accounting channel.
 */
async function emitContextUsageSnapshot(
	ctx: IterationContext,
	contextTokens: number,
	contextWindowTokens: number,
	windowSource: 'config' | 'provider' | 'model-table' | 'default',
): Promise<void> {
	await ctx.emitEvent?.({
		type: 'token_usage_updated',
		turnId: ctx.recorder.turnId,
		usage: { ...ctx.recorder.tokenUsage },
		budget: ctx.recorder.budget?.summary(),
		cost: { ...ctx.recorder.costInfo },
		contextTokens,
		contextMeasuredBy: 'estimate',
		contextWindowTokens,
		windowSource,
	})
}

async function emitToolResultClear(
	ctx: IterationContext,
	plan: ToolResultClearPlan,
): Promise<void> {
	ctx.log.info('Cleared stale tool results instead of compacting', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.cleared': plan.clearedCount,
		'namzu.runtime.chars_reclaimed': plan.charsReclaimed,
		'namzu.runtime.reclaimed_tokens': plan.reclaimedTokens,
	})

	await ctx.emitEvent?.({
		type: 'compaction_tool_results_cleared',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		clearedCount: plan.clearedCount,
		...(plan.stubbedCount !== undefined ? { stubbedCount: plan.stubbedCount } : {}),
		charsReclaimed: plan.charsReclaimed,
		reclaimedTokens: plan.reclaimedTokens,
		reliefWasEnough: plan.reliefWasEnough,
	})
}

/**
 * Keep the skills this conversation loaded where the pass cannot cut them.
 * Called before a pass edits the history: whatever the messages show of a
 * skill now goes into the working state, which outlives the messages.
 */
function adoptLoadedSkills(ctx: IterationContext): void {
	ctx.workingStateManager?.adoptSkillBodies(adoptableSkills(ctx.recorder.messages))
	for (const message of ctx.recorder.messages) {
		if (message.role === 'system' && typeof message.content === 'string')
			ctx.workingStateManager?.adoptWorkingCommands(carriedWorkingCommands(message.content))
	}
}

/**
 * After a pass that cut or cleared history: if a loaded skill's instructions
 * are no longer in it, say them again, as reference.
 *
 * The entry goes at the END of the history, after everything the pass left.
 * A clear already rewrites the request from the first result it cut, so the
 * cached start of the request ends no earlier than it did; putting the skills
 * anywhere before that point would move it further forward. At the end it
 * also reads as the latest guidance, and the entry is never edited after, so
 * later requests start with it unchanged.
 */
async function carryLoadedSkills(
	ctx: IterationContext,
	contextWindowTokens: number,
): Promise<void> {
	const manager = ctx.workingStateManager
	const loaded = manager?.getState().restorable?.skills
	if (!loaded || loaded.length === 0) return
	const handled = handledSkillNames(ctx.recorder.messages)
	const missing = loaded.filter((skill) => !handled.has(skill.name))
	if (missing.length === 0) return
	const rendered = renderLoadedSkills(missing, { contextWindowTokens })
	if (!rendered.text) return
	const earlier = turnContextEntries(ctx.recorder.messages, LOADED_SKILLS_ENTRY_KEY)
	ctx.recorder.pushMessage(
		createTurnContextEntry(LOADED_SKILLS_ENTRY_KEY, rendered.text, new Date(), {
			later: earlier.length > 0,
		}),
	)
	await emitSkillsCarried(ctx, rendered)
}

async function emitSkillsCarried(
	ctx: IterationContext,
	rendered: {
		carried: readonly string[]
		cut: readonly string[]
		left: readonly string[]
	},
): Promise<void> {
	await ctx.emitEvent?.({
		type: 'compaction_skills_carried',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		skills: [...rendered.carried],
		cut: [...rendered.cut],
		leftOut: [...rendered.left],
	})
}

/** Install a clear-only pass and publish the state it established. */
async function commitToolResultClear(
	ctx: IterationContext,
	plan: ToolResultClearPlan,
	contextWindowTokens: number,
	windowSource: 'config' | 'provider' | 'model-table' | 'default',
	reason: 'threshold' | 'overflow' | 'manual',
): Promise<void> {
	// A shorter replacement also removes evidence. Preserve its original
	// content in the same archive used by whole-message compaction before
	// changing the live history or publishing the clear.
	await recordShed(ctx, [...ctx.recorder.messages], plan.messages, reason)
	adoptLoadedSkills(ctx)
	installMessages(ctx.recorder.messages, plan.messages)
	// The provider counted the pre-edit prompt. Leaving that measurement live
	// makes the next trigger compare the old prompt against the new history.
	ctx.recorder.clearLastPromptTokens?.()
	await emitToolResultClear(ctx, plan)
	await carryLoadedSkills(ctx, contextWindowTokens)
	await emitContextUsageSnapshot(ctx, estimateTokens(ctx), contextWindowTokens, windowSource)
	// A host-requested pass is not the kernel's own relief of a full context,
	// so it must not reset the breaker's failure streak.
	if (reason !== 'manual') compactionBreaker(ctx)?.recordRelief()
}

/**
 * The first request of a turn, for a host that said the prompt cache is gone:
 * shed old, large tool results now, since the prefix is re-read at full price
 * either way. Does nothing unless `clearStaleToolResultsAtStart` is set and the
 * clear would save at least its floor. Reuses the in-turn clear, so the same
 * results are protected, the originals are recorded before they are replaced,
 * and the host gets the same `compaction_tool_results_cleared` event. It is
 * not a threshold pass: the `pre_compact` / `post_compact` hooks, the
 * near-limit and busy guards and the circuit breaker's relief count do not
 * see it.
 */
export async function runStaleResultClear(ctx: IterationContext): Promise<void> {
	const config = ctx.compactionConfig
	const option = config?.clearStaleToolResultsAtStart
	if (!config || !option) return
	if (config.strategy === 'disabled' || config.clearToolResults === false) return
	// The pass promises the originals stay in the log. With the log switched
	// off, replacing them would lose them, so the pass does not run.
	if (config.recordShedHistory === false) return

	const live = ctx.recorder.messages
	const edit = clearStaleToolResults(live, {
		keepRecentToolResults: option.keepRecentToolResults ?? config.keepRecentToolResults,
		minCharsToClear: config.minToolResultCharsToClear,
		...(config.preserveToolResultsFrom ? { preserveTools: config.preserveToolResultsFrom } : {}),
	})
	if (edit.clearedCount === 0) return
	const reclaimedTokens = estimateMessagesTokens(live) - estimateMessagesTokens(edit.messages)
	if (reclaimedTokens < option.minSavedTokens) return

	const window = activeContextWindow(ctx)
	await commitToolResultClear(
		ctx,
		{
			kind: 'cleared',
			messages: edit.messages,
			clearedCount: edit.clearedCount,
			charsReclaimed: edit.charsReclaimed,
			reclaimedTokens,
			reliefWasEnough: true,
		},
		window.tokens,
		window.source,
		'manual',
	)
}

/**
 * How full the context is, in tokens.
 *
 * Prefer the provider's own count of the last prompt — it is a measurement,
 * not a guess, and it includes everything the heuristic cannot see (tool
 * schemas, system blocks, image tokens, per-message framing). The chars/4
 * estimate remains the fallback for iteration 1, before any turn has
 * reported, and for providers that do not return usage.
 *
 * The measurement describes the prompt as it was SENT, so everything the
 * turn appended afterwards — the assistant message and every one of its
 * tool results — falls outside it. Reading it verbatim therefore reported
 * a context one full turn stale, and staleness is largest on precisely the
 * turns that add the most: a turn that returns 200 KB of tool output was
 * counted as if it had returned nothing. That error and the missing tool
 * catalogue both point the same way — under-count — so the trigger did not
 * jitter around the threshold, it sat systematically late. The tail is
 * estimated rather than measured because no provider in the repo exposes a
 * token-count call; an approximate tail beats a certain omission.
 */
/**
 * How large the context being sent is right now, and whether that number was
 * counted or estimated.
 *
 * Exported because it is the only honest answer to "how much room is left",
 * and the surfaces that ask are outside this file. It was internal, so a host
 * wanting the figure had to derive one — and a host did, from cumulative run
 * spend divided by a window guessed from a model name, which is neither term
 * of the right fraction.
 */
export function measureContext(ctx: IterationContext): {
	tokens: number
	source: 'provider' | 'estimate'
} {
	const reported = ctx.recorder.lastPromptTokens
	if (reported !== undefined && reported > 0) {
		const measuredThrough = ctx.recorder.lastPromptMessageCount ?? ctx.recorder.messages.length
		const appended = ctx.recorder.messages.slice(measuredThrough)
		return {
			tokens:
				reported +
				estimateMessagesTokensForModel(appended, ctx.contextModel ?? ctx.turnConfig.model),
			source: 'provider',
		}
	}
	return { tokens: estimateTokens(ctx), source: 'estimate' }
}

/**
 * Reactive compactions allowed for one overflow: the first relief, then at most one deeper pass.
 */
export const OVERFLOW_RELIEF_LIMIT = 2

/** Round-groups that must remain for the deeper pass to be worth running. */
export const DEEPER_PASS_MIN_GROUPS = 3

export interface OverflowReliefOptions {
	/**
	 * The second rung. Keep only the newest round-group verbatim instead of the
	 * configured recent window (when at least {@link DEEPER_PASS_MIN_GROUPS}
	 * groups remain), and clear oversized tool results even inside the recent
	 * window, with the same placeholder and spill pointer a stale result gets.
	 */
	readonly deeper?: boolean
}

/**
 * A round-group starts at each assistant message and runs to the next one, so
 * its tool results stay with the call that made them. The newest group is the
 * last assistant message and everything after it; the opening user messages
 * ride with the first group.
 */
function roundGroups(messages: readonly Message[]): number {
	let groups = 0
	for (const message of messages) if (message.role === 'assistant') groups++
	return groups
}

/**
 * The deeper rung's configuration: no tool result protected, and a recent
 * window no larger than the first rung's. With three or more groups the
 * window shrinks to the newest group, but never grows past what the
 * configuration already kept: a newest group bigger than that would make the
 * "deeper" pass shed less than the first one.
 */
export function deepenConfig(
	config: CompactionConfig,
	messages: readonly Message[],
): CompactionConfig {
	let lastAssistant = -1
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === 'assistant') {
			lastAssistant = i
			break
		}
	}
	const deeper = { ...config, keepRecentToolResults: 0 }
	if (lastAssistant < 0 || roundGroups(messages) < DEEPER_PASS_MIN_GROUPS) return deeper
	const newest = messages.slice(lastAssistant)
	if (config.keepRecentTokens !== undefined) {
		return {
			...deeper,
			keepRecentTokens: Math.max(
				1,
				Math.min(config.keepRecentTokens, estimateMessagesTokens(newest)),
			),
		}
	}
	return {
		...deeper,
		keepRecentMessages: Math.max(1, Math.min(config.keepRecentMessages, newest.length)),
	}
}

/**
 * Shed history because the PROVIDER said the prompt is too long.
 *
 * The threshold path guesses when to compact and can guess low — the
 * estimate is a heuristic, and a turn carrying images or a language the
 * chars-per-token ratio does not fit will hit the real window while still
 * reading as comfortable. When that happens the provider tells us exactly
 * what is wrong, and the kernel already classifies it precisely and then
 * did nothing with it: the call was correctly marked non-retryable
 * (resending the identical prompt cannot help) and the turn died holding a
 * compaction subsystem that could have made room.
 *
 * Forced rather than threshold-gated, because the threshold is the thing
 * that was just proven wrong.
 *
 * @returns whether anything was actually shed. `false` means retrying would
 *   send the same prompt again, so the caller must not.
 */
export async function relieveOverflow(
	ctx: IterationContext,
	options: OverflowReliefOptions = {},
): Promise<boolean> {
	// The cause belongs to the rung that is about to run: an earlier rung's
	// summary failure must not be blamed for a later rung that compacted cleanly.
	clearCompactionErrorNote(ctx)
	const before = ctx.recorder.messages.length
	const beforeChars = totalChars(ctx.recorder.messages)
	const beforeTokens = estimateMessagesTokens(ctx.recorder.messages)

	await runCompactionCheck(ctx, { force: true, ...(options.deeper ? { deeper: true } : {}) })

	const shed = beforeChars - totalChars(ctx.recorder.messages)
	const tokensShed = beforeTokens - estimateMessagesTokens(ctx.recorder.messages)
	// A shed has to be big enough to plausibly change the provider's verdict.
	// Any positive number used to count, so clearing a single short tool
	// result reported success, the turn was retried against a prompt that was
	// still over the window, and the retry burned a call to learn nothing.
	// The floor is a fraction of what was there rather than a constant: what
	// counts as meaningful scales with the prompt.
	const meaningful = Math.max(MIN_RELIEF_TOKENS, beforeTokens * MIN_RELIEF_FRACTION)
	if (tokensShed < meaningful) {
		ctx.log.warn('Context overflow with too little left to shed — the prompt is irreducible', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.messages': before,
			'namzu.runtime.chars_shed': shed,
			'namzu.runtime.tokens_shed': tokensShed,
			'namzu.runtime.needed_at_least': Math.ceil(meaningful),
		})
		return false
	}

	ctx.log.info('Relieved a context overflow by compacting', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.messages_before': before,
		'namzu.runtime.messages_after': ctx.recorder.messages.length,
		'namzu.runtime.chars_shed': shed,
		'namzu.runtime.tokens_shed': tokensShed,
	})
	return true
}

/**
 * Why the last compaction attempt errored, kept for the turn so that when
 * relief runs out the failure it ends on can say so, and it reads
 * " · automatic compaction failed: <cause>".
 */
const compactionErrors = new WeakMap<object, string>()
const MAX_COMPACTION_CAUSE_CHARS = 300
/** The sentence the cause is appended with. */
export const AUTOMATIC_COMPACTION_FAILED = ' · automatic compaction failed: '

function noteCompactionError(ctx: IterationContext, error: unknown): void {
	const text = error instanceof Error ? error.message : String(error)
	if (text.length > 0) compactionErrors.set(ctx.recorder, text.slice(0, MAX_COMPACTION_CAUSE_CHARS))
}

/** The turn's last compaction error, or `undefined` when none errored. */
export function compactionErrorNote(ctx: IterationContext): string | undefined {
	return compactionErrors.get(ctx.recorder)
}

/** A turn that got through has nothing left to explain. */
export function clearCompactionErrorNote(ctx: IterationContext): void {
	compactionErrors.delete(ctx.recorder)
}

function totalChars(messages: readonly { content: unknown }[]): number {
	let total = 0
	for (const msg of messages) total += measureContentChars(msg.content)
	return total
}

/**
 * Run a reducer and install what it returns, or leave the history alone.
 *
 * Three ways to decline, all of them ending the same way — the turn keeps its
 * full history. `undefined` is the reducer saying so; a throw is treated as
 * the same answer, because a broken reduction hook should not kill a healthy
 * run any more than a broken `prepareStep` should; and a result that splits a
 * tool pair is REFUSED rather than repaired.
 *
 * That last one is the least obvious and the most important. `tool_result`
 * without its `tool_use` is a provider 400 on the next turn, so quietly
 * repairing it would trade a clear "this reducer split a tool pair" for an
 * opaque rejection a call later, with the reducer never implicated. The
 * invariant is written on {@link ContextReducer}; enforcing it where it is
 * violated is what makes it true rather than aspirational — and, below, it
 * is registered as `compaction:no-split-tool-pair` on the shared invariant
 * registry, so an operator can ask whether this build still holds it and
 * how many times it has not.
 */
/**
 * Put a compaction that shed nothing on the wire.
 *
 * All three decline paths reached a log line and stopped there. Every
 * command-line entry point silences the logger, so the outcome was invisible
 * to the user, to the host and to the model at once — and the turn carried on
 * at full context toward a provider rejection several turns later that named
 * none of this. A shed that did not happen is as consequential as one that
 * did, and only one of them was observable.
 *
 * The history is untouched on every path, so this reports rather than repairs.
 */
async function declined(
	ctx: IterationContext,
	cause: 'reducer_threw' | 'shed_nothing' | 'split_tool_pair',
	messages: number,
	error?: string,
): Promise<void> {
	compactionBreaker(ctx)?.recordFailure()
	await ctx.emitEvent?.({
		type: 'compaction_failed',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		cause,
		messages,
		...(error !== undefined ? { error } : {}),
	})
}

/**
 * The third refill in a row: stop the turn instead of compacting again.
 * Returns true when this pass must not run. Only with `circuitBreaker`.
 * The loop also asks it before the first reactive relief of an overflow, so a re-read loop made
 * only of overflows is counted too.
 */
export async function stopOnRefill(ctx: IterationContext): Promise<boolean> {
	const breaker = compactionBreaker(ctx)
	if (!breaker) return false
	// Already announced: the turn is on its way out; do not say it twice.
	if (breaker.stop !== undefined) return true
	if (
		!breaker.wouldTrip(ctx.recorder.currentIteration, estimateRefillTokens(ctx.recorder.messages))
	)
		return false
	ctx.log.warn('Compaction keeps refilling — stopping the turn', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		[NAMZU.ITERATION]: ctx.recorder.currentIteration,
	})
	breaker.stopTurn(COMPACTION_REFILL_MESSAGE)
	await ctx.emitEvent?.({
		type: 'compaction_failed',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		cause: 'refilling',
		messages: ctx.recorder.messages.length,
		error: COMPACTION_REFILL_MESSAGE,
	})
	return true
}

/**
 * Ctx for `compaction:no-split-tool-pair`, registered just below: the
 * candidate history a reducer just returned, not yet installed. Passed on
 * every live call, in `applyReducer`; `namzu doctor` calls the same check
 * with no ctx at all and reads `unknown` back, because there is no
 * candidate reduction to ask about outside a live compaction pass.
 */
interface ToolPairInvariantContext {
	readonly messages: readonly Message[]
}

/**
 * `compaction:no-split-tool-pair` — the same {@link findDanglingMessages}
 * call the inline `if` used to make, registered so `namzu doctor` can list
 * it and a violation counts somewhere an operator can read. The check
 * itself, and the decision `applyReducer` makes with its answer, are
 * unchanged.
 */
invariants.register<ToolPairInvariantContext | undefined>(
	'compaction',
	'no-split-tool-pair',
	(ctx) => {
		if (!ctx) {
			return {
				state: 'unknown',
				reason: 'no candidate reduction to check outside a live compaction pass',
			}
		}
		return findDanglingMessages([...ctx.messages]).isValid
			? { state: 'holds' }
			: {
					state: 'violated',
					detail: 'reducer output splits a tool_use/tool_result pair across the cut',
				}
	},
)

async function applyReducer(
	ctx: IterationContext,
	reducer: ContextReducer,
	reduction: ContextReduction,
	measurement: {
		measuredBy: 'provider' | 'estimate'
		windowSource: 'config' | 'provider' | 'model-table' | 'default'
	},
): Promise<void> {
	const startedAt = performance.now()
	const messages = ctx.recorder.messages
	const before = messages.length
	const beforeChars = totalChars(messages)
	const beforeTokens = estimateRefillTokens(messages)

	let next: readonly Message[] | undefined
	try {
		next = await reducer(reduction)
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error)
		ctx.log.warn('Context reducer threw — keeping the full history', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.reason': reduction.reason,
			'exception.message': message,
		})
		noteCompactionError(ctx, error)
		await declined(ctx, 'reducer_threw', before, message)
		return
	}

	if (!next || next.length >= before) {
		ctx.log.debug('Context reducer shed nothing', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.reason': reduction.reason,
			'namzu.runtime.messages': before,
		})
		await declined(ctx, 'shed_nothing', before)
		return
	}

	const toolPairOutcome = await invariants.evaluate('compaction:no-split-tool-pair', {
		messages: next,
	})
	if (toolPairOutcome.state === 'violated') {
		ctx.log.warn('Context reducer split a tool pair — refusing its result', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.reason': reduction.reason,
			'namzu.runtime.hint':
				'use findSafeTrimIndex to move a cut off a tool_use/tool_result boundary',
			'namzu.runtime.detail': toolPairOutcome.detail,
		})
		await declined(ctx, 'split_tool_pair', before)
		return
	}

	await recordShed(ctx, [...messages], next, reduction.reason)

	installMessages(messages, next)

	// The provider's count described the pre-reduction prompt. Same reasoning
	// as the structured path: leaving it would have the next trigger check
	// compare an old size against the new history and reduce again.
	ctx.recorder.clearLastPromptTokens?.()

	ctx.log.info('Context reduced', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.reason': reduction.reason,
		'namzu.runtime.old_message_count': before,
		'namzu.runtime.new_message_count': messages.length,
		'namzu.runtime.chars_shed': beforeChars - totalChars(messages),
	})

	// This path emitted NOTHING on success, and it is the path a host-supplied
	// reducer and `strategy: 'sliding-window'` both take. So the event whose own
	// docstring says it exists because "a host could not show the user that
	// context was dropped" was never reaching the hosts most likely to need it —
	// the same mechanism-exists-and-one-site-does-not-use-it shape as the
	// silence on the decline paths above, in the opposite direction.
	//
	// Found by a test written for the decline paths asserting that success does
	// NOT report a failure, which is the only reason anybody looked here.
	const tokensAfter = estimateTokens(ctx)
	const durationMs = Math.max(0, Math.round(performance.now() - startedAt))
	ctx.recorder.noteCompaction?.({
		trigger: 'auto',
		tokensBefore: reduction.estimatedTokens,
		tokensAfter,
		durationMs,
	})
	await ctx.emitEvent?.({
		type: 'compaction_completed',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		messagesBefore: before,
		messagesAfter: messages.length,
		tokensBefore: reduction.estimatedTokens,
		tokensAfter,
		measuredBy: measurement.measuredBy,
		contextWindowTokens: reduction.contextWindowTokens,
		windowSource: measurement.windowSource,
		trigger: 'auto',
		durationMs,
	})
	await emitContextUsageSnapshot(
		ctx,
		tokensAfter,
		reduction.contextWindowTokens,
		measurement.windowSource,
	)
	compactionBreaker(ctx)?.recordCompaction(
		ctx.recorder.currentIteration,
		beforeTokens,
		estimateRefillTokens(messages),
	)
}

/**
 * Record what a pass is about to remove, before it removes it.
 *
 * The ordering is the whole mechanism. `transcript.jsonl` is append-only
 * and `emitEvent` reaches it synchronously with the pass, while `persist()`
 * overwrites `messages.json` wholesale later in the loop — so emitting HERE
 * makes the record durable before the deletion is. Emitted after the array
 * install, a crash between the two loses exactly what this exists to keep.
 *
 * Diffed by identity, not by index. Both shed paths can retain messages
 * from the middle of the history — the structured one keeps whatever the
 * working-memory pass re-pinned — so "everything before the cut" would
 * record messages that are still there.
 */
async function recordShed(
	ctx: IterationContext,
	before: readonly Message[],
	after: readonly Message[],
	reason: 'threshold' | 'overflow' | 'manual',
): Promise<void> {
	if (ctx.compactionConfig?.recordShedHistory === false) return

	const kept = new Set<Message>(after)
	const shed = before.filter((m) => !kept.has(m))
	// Nothing shed, nothing to record. A pass that only rewrote the floor
	// emits no event rather than an empty one nobody can distinguish from a
	// real record of nothing.
	if (shed.length === 0) return

	await ctx.emitEvent?.({
		type: 'compaction_shed',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		messages: shed,
		reason,
	})
}

/**
 * A pass, once the check decided to run one, is bracketed by the
 * `pre_compact` and `post_compact` hooks. A hook sees the numbers and may
 * cancel a pass the threshold asked for (`skip`), and cannot stop one the
 * provider forced, because a context the provider will reject is not a thing
 * a hook may insist on.
 */
interface CompactionPass {
	attempted: boolean
	reason: 'threshold' | 'overflow'
	/** What the `pre_compact` hooks said the summary should keep. */
	hookInstructions?: string
	/** The summary the pass installed, for `post_compact`. */
	summary?: string
	/** The summary was written ahead of time and installed at once. */
	precomputed?: boolean
	/** A turn that started after the prompt cache lapsed asked for it. */
	cause?: 'cache_expired'
	tokensBefore: number
	contextWindowTokens: number
}

export async function runCompactionCheck(
	ctx: IterationContext,
	options?: { force?: boolean; deeper?: boolean; preparedOnly?: boolean },
): Promise<void> {
	const pass: CompactionPass = {
		attempted: false,
		reason: options?.force ? 'overflow' : 'threshold',
		...(options?.preparedOnly ? { cause: 'cache_expired' as const } : {}),
		tokensBefore: 0,
		contextWindowTokens: 0,
	}
	try {
		await runCompactionCheckInner(ctx, pass, options)
	} finally {
		if (pass.attempted && ctx.pluginManager) {
			const results = await ctx.pluginManager.executeHooks(
				'post_compact',
				{
					sessionId: ctx.recorder.sessionId,
					turnId: ctx.recorder.turnId,
					iteration: ctx.recorder.currentIteration,
					compaction: {
						reason: pass.reason,
						trigger: 'auto',
						tokensBefore: pass.tokensBefore,
						tokensAfter: estimateTokens(ctx),
						contextWindowTokens: pass.contextWindowTokens,
						...postCompactSummary(pass.summary),
					},
					signal: ctx.abortController.signal,
				},
				ctx.emitEvent,
			)
			applyLifecycleHookResults('post_compact', results)
			await startAfterCompaction(ctx.pluginManager, {
				sessionId: ctx.recorder.sessionId,
				turnId: ctx.recorder.turnId,
				iteration: ctx.recorder.currentIteration,
				signal: ctx.abortController.signal,
				emitEvent: ctx.emitEvent,
			})
		}
	}
}

async function runCompactionCheckInner(
	ctx: IterationContext,
	pass: CompactionPass,
	options?: { force?: boolean; deeper?: boolean; preparedOnly?: boolean },
): Promise<void> {
	const startedAt = performance.now()
	// What summaries prepared earlier cost, before any early return below.
	bookPreparedSpend(ctx)
	const configured = ctx.compactionConfig
	if (!configured) return
	if (configured.strategy === 'disabled') return
	// Automatic compaction off: only a pass the provider forced (an overflow) runs.
	if (configured.autoCompact === false && !options?.force) return
	if (options?.preparedOnly) {
		// Only a summary already written, and only where one could be used: a
		// reducer owns reduction, and nothing prepared means nothing to install.
		if (configured.precompute === false || !ctx.compactionSummaryRoute) return
		if (ctx.contextReducer || configured.strategy === 'sliding-window') return
		if (precomputeStoreFor(ctx.recorder.sessionId).entry?.status !== 'ready') return
	}
	const deepened = options?.deeper ? deepenConfig(configured, ctx.recorder.messages) : configured

	const measured = measureContext(ctx)
	const estimatedTokens = measured.tokens

	// The divisor is a WINDOW, never `turnConfig.tokenBudget`. The old
	// fallback compared a live context size against a cumulative spend cap
	// — dimensionally the wrong quantity, and self-defeating: the guard
	// force-finalizes at 0.9 x tokenBudget while this needs 0.7 x the same
	// number. Nothing in the estate ever set `contextWindowTokens`, so the
	// fallback WAS the behavior, and the shipped CLI's 1M budget put the
	// trigger at ~700k. See `compaction/context-window.ts`.
	const window = activeContextWindow(ctx)
	const budget = window.tokens

	// The provider's own compaction limit, when its service stated one, is the trigger:
	// min(limit, 90% of the window). A host that set a threshold or an auto-compact window
	// keeps what it set. Folding it into the config means the planners below read the same
	// trigger this pass does.
	const model = ctx.contextModel ?? ctx.turnConfig.model
	const providerLimit =
		model === ctx.turnConfig.model
			? ctx.providerAutoCompactLimit
			: ctx.activeProviderAutoCompactLimit
	const providerFraction =
		deepened.triggerThreshold === undefined &&
		deepened.autoCompactWindowTokens === undefined &&
		window.source !== 'config'
			? providerTriggerFraction(providerLimit, budget)
			: undefined
	const config =
		providerFraction !== undefined ? { ...deepened, triggerThreshold: providerFraction } : deepened

	const usage = estimatedTokens / budget

	// A forced pass skips the threshold: it runs because the provider
	// rejected the prompt, which is stronger evidence than any estimate.
	// The salience strategy starts holding the context at `softTarget`,
	// well before the summary trigger; every other strategy waits for it.
	const salience = config.strategy === 'salience'
	const maxOutputTokens = ctx.providerCapabilities?.maxOutputTokens
	const trigger = resolveTriggerThreshold(
		config.triggerThreshold,
		budget,
		maxOutputTokens,
		config.autoCompactWindowTokens,
	)
	const startAt = salience ? Math.min(config.softTarget ?? DEFAULT_SOFT_TARGET, trigger) : trigger
	if (!options?.force && !options?.preparedOnly && usage < startAt) {
		// Short of the trigger. Near it, a summary starts in the background so it
		// is ready by the time the trigger is reached; far from it, nothing runs.
		armPrecompute(ctx, {
			config,
			usage,
			trigger,
			budget,
			estimatedTokens,
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			source: 'estimate',
		})
		return
	}

	// A pass that can shed nothing and has not reached the summary trigger
	// does nothing but announce itself: two hooks, a started event and a log
	// line around a plan with no action. From the soft target until the
	// trigger it ran on every iteration of every turn once every narration
	// was cut and every large result cleared. Not asked of a forced pass, of
	// a turn with a reducer (it owns the reduction), or at the trigger, where
	// the summary path is what the pass is for.
	if (
		salience &&
		!options?.force &&
		!options?.preparedOnly &&
		!ctx.contextReducer &&
		usage < trigger &&
		!canShedSalienceWorkingSet(ctx.recorder.messages, config)
	) {
		// Nothing to shed yet, but the summary can still start near the trigger.
		armPrecompute(ctx, {
			config,
			usage,
			trigger,
			budget,
			estimatedTokens,
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			source: 'estimate',
		})
		return
	}

	// Three failed passes in a row: stop proactive compaction for the rest of
	// the turn. A pass the provider forced is never gated.
	const breaker = compactionBreaker(ctx)
	if (breaker?.failuresOpen && !options?.force) {
		if (breaker.takeFailureNotice()) {
			// Silent for the person: a log line and the
			// event for a host that wants it, but no sentence to show. Only the
			// proactive pass stops; a real overflow still runs the reactive ladder.
			ctx.log.warn('Compaction failed three times in a row — switched off for this turn', {
				[NAMZU.TURN_ID]: ctx.recorder.turnId,
			})
			await ctx.emitEvent?.({
				type: 'compaction_failed',
				turnId: ctx.recorder.turnId,
				iteration: ctx.recorder.currentIteration,
				cause: 'breaker_open',
				messages: ctx.recorder.messages.length,
			})
		}
		return
	}

	pass.attempted = true
	pass.tokensBefore = estimatedTokens
	pass.contextWindowTokens = budget
	if (ctx.pluginManager) {
		const answer = await askPreCompact(
			ctx.pluginManager,
			{
				sessionId: ctx.recorder.sessionId,
				turnId: ctx.recorder.turnId,
				iteration: ctx.recorder.currentIteration,
				signal: ctx.abortController.signal,
				emitEvent: ctx.emitEvent,
			},
			{
				reason: pass.reason,
				trigger: 'auto',
				instructions: null,
				tokensBefore: estimatedTokens,
				contextWindowTokens: budget,
			},
		)
		// What the hooks said the summary should keep is heard even when a
		// forced pass overrides a refusal. A reducer or the extracted state
		// alone has no place for it (see `docs/sdk/hooks.md`).
		if (answer.instructions !== undefined) pass.hookInstructions = answer.instructions
		const refusal = answer.refusal !== undefined ? { reason: answer.refusal } : undefined
		if (refusal) {
			// A threshold pass is the context's own housekeeping and a hook may
			// postpone it. A forced pass runs because the provider rejected the
			// prompt: a context it will reject is not something a hook may insist
			// on, so the refusal is reported and the pass runs.
			if (!options?.force) {
				pass.attempted = false
				ctx.log.info('A pre_compact hook cancelled the compaction pass', {
					[NAMZU.TURN_ID]: ctx.recorder.turnId,
					'namzu.hook.reason': refusal.reason,
				})
				return
			}
			ctx.log.warn('A pre_compact hook asked to cancel a compaction the provider forced; it ran', {
				[NAMZU.TURN_ID]: ctx.recorder.turnId,
				'namzu.hook.reason': refusal.reason,
			})
		}
	}

	// Tell the host the pass is starting: summarising can take many seconds
	// and every other compaction event arrives after the work.
	await ctx.emitEvent?.({
		type: 'compaction_started',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		reason: pass.reason,
		tokensBefore: estimatedTokens,
		contextWindowTokens: budget,
	})

	// A reducer, when the turn has one, OWNS reduction — the structured pass
	// below does not also run. `strategy: 'sliding-window'` resolves to the
	// built-in one; a host-supplied reducer outranks the strategy entirely,
	// because someone who wrote a reducer has said what they want more
	// specifically than an enum can.
	const reducer =
		ctx.contextReducer ??
		(config.strategy === 'sliding-window' ? createSlidingWindowReducer() : undefined)
	if (reducer) {
		if (!options?.force && (await stopOnRefill(ctx))) return
		await applyReducer(
			ctx,
			reducer,
			{
				messages: ctx.recorder.messages,
				reason: options?.force ? 'overflow' : 'threshold',
				estimatedTokens,
				contextWindowTokens: budget,
				model: ctx.turnConfig.model,
				keepRecentMessages: config.keepRecentMessages,
			},
			{ measuredBy: measured.source, windowSource: window.source },
		)
		return
	}

	const manager = ctx.workingStateManager
	if (!manager) return

	ctx.log.info('Compaction threshold reached — compacting context', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.context_tokens': estimatedTokens,
		'namzu.runtime.measured_by': measured.source,
		'namzu.runtime.window': budget,
		'namzu.runtime.window_source': window.source,
		'namzu.runtime.usage': Math.round(usage * 100),
		'namzu.runtime.trigger_threshold': trigger,
		'namzu.runtime.slot_count': manager.slotCount(),
	})

	// Try the cheap, NON-destructive reclaim first: clear the output of old,
	// large tool results in place. Compaction paraphrases the agent's own
	// reasoning away, which is a heavy price for a context problem usually
	// caused by something dumber — a few enormous tool outputs the agent
	// already read and moved past. Clearing those keeps every message
	// verbatim, and keeps `tool_use` ↔ `tool_result` pairing intact by
	// construction, because nothing moves.
	//
	// The decision is `planCompaction`'s; installing it is this file's. The
	// planner touches no `ctx` at all, which is what lets the boundary
	// arithmetic be tested without a turn.
	if (salience && !options?.preparedOnly) {
		let openTasks: string[] | undefined
		if (ctx.taskStore) {
			try {
				const tasks = await ctx.taskStore.list({ sessionId: ctx.recorder.sessionId })
				openTasks = tasks
					.filter((t) => t.status !== 'completed')
					.map((t) => t.description)
					.filter((d): d is string => typeof d === 'string' && d.length > 0)
			} catch {
				// The goal is measured without the plan items; a task store
				// that cannot answer must not stop the pass.
			}
		}
		const working = planSalienceWorkingSet({
			messages: ctx.recorder.messages,
			config,
			contextWindowTokens: budget,
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			estimatedTokens,
			...(openTasks ? { openTasks } : {}),
		})
		if (working.reclaimedTokens > 0) {
			await commitToolResultClear(ctx, working, budget, window.source, pass.reason)
		}
		// Under the trigger, the working set was the whole pass: the summary
		// path is for the trigger, not for the soft target.
		if (!options?.force && (estimatedTokens - working.reclaimedTokens) / budget < trigger) {
			armPrecompute(ctx, {
				config,
				usage: (estimatedTokens - working.reclaimedTokens) / budget,
				trigger,
				budget,
				estimatedTokens: estimatedTokens - working.reclaimedTokens,
				...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
				source: 'estimate',
			})
			return
		}
	}
	const fitWithoutSummary = async (candidate: readonly Message[]): Promise<boolean> => {
		if (options?.preparedOnly) return false
		const copy = [...candidate]
		const fitted = fitRetainedImages(
			copy,
			Math.floor(budget * config.resetThreshold) - estimateToolCatalogTokens(ctx),
			model,
		)
		if (fitted === copy) return false

		const live = ctx.recorder.messages
		await recordShed(ctx, live, fitted, pass.reason)
		installMessages(live, fitted)
		ctx.recorder.clearLastPromptTokens?.()
		const tokensAfter = estimateTokens(ctx)
		const durationMs = Math.max(0, Math.round(performance.now() - startedAt))
		ctx.recorder.noteCompaction?.({
			trigger: 'auto',
			tokensBefore: estimatedTokens,
			tokensAfter,
			durationMs,
		})
		await ctx.emitEvent?.({
			type: 'compaction_completed',
			turnId: ctx.recorder.turnId,
			iteration: ctx.recorder.currentIteration,
			messagesBefore: live.length,
			messagesAfter: live.length,
			tokensBefore: estimatedTokens,
			tokensAfter,
			measuredBy: measured.source,
			contextWindowTokens: budget,
			windowSource: window.source,
			reachedResetThreshold: tokensAfter / budget <= config.resetThreshold,
			trigger: 'auto',
			durationMs,
		})
		await emitContextUsageSnapshot(ctx, tokensAfter, budget, window.source)
		breaker?.recordRelief()
		return true
	}
	const clearPlan = planCompaction({
		model,
		messages: ctx.recorder.messages,
		config,
		contextWindowTokens: budget,
		...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
		estimatedTokens,
		...(options?.force ? { force: true } : {}),
		// Installing a prepared summary leaves the tool results to the stale clear.
		...(options?.preparedOnly ? { skipToolResultClear: true } : {}),
	})

	if (clearPlan.kind === 'cleared') {
		// If that was enough, stop here and keep the history verbatim. The
		// measurement is an estimate either way; the provider's own count for
		// the NEXT turn will correct it, and an over-eager summarization is
		// far more costly than one late pass.
		if (clearPlan.reliefWasEnough) {
			await commitToolResultClear(ctx, clearPlan, budget, window.source, pass.reason)
			return
		}
	}

	// Second call, over the cleared CANDIDATE when there is one. An
	// insufficient clear stays off the live turn until summary verification
	// succeeds. If that side call stalls, fails or is cancelled, the turn keeps
	// one coherent pre-edit history instead of publishing half a pass.
	const stagedClear = clearPlan.kind === 'cleared' ? clearPlan : undefined
	const messages = stagedClear?.messages ?? ctx.recorder.messages
	const plan = planCompaction({
		model,
		messages,
		config,
		contextWindowTokens: budget,
		...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
		estimatedTokens,
		skipToolResultClear: true,
		...(options?.force ? { force: true } : {}),
	})

	if (plan.kind !== 'plan') {
		if (await fitWithoutSummary(messages)) return
		// One log line per reason, with the fields each one was already
		// reporting. The planner names the reason; what it means to an
		// operator reading a turn is this file's to say.
		if (plan.kind === 'skip') {
			switch (plan.reason) {
				case 'too_few_messages':
					ctx.log.debug('Not enough messages to compact', {
						'namzu.runtime.message_count': messages.length,
						'namzu.runtime.keep_recent_messages': config.keepRecentMessages,
					})
					break
				case 'no_safe_cut':
					ctx.log.debug('Skipping compaction — no safe cut at or below the naive boundary', {
						[NAMZU.TURN_ID]: ctx.recorder.turnId,
						'namzu.runtime.system_messages': messages.filter((m) => m.role === 'system').length,
						'namzu.runtime.message_count': messages.length,
					})
					break
				case 'too_few_older':
					ctx.log.debug('Skipping compaction — too few older messages', {
						[NAMZU.TURN_ID]: ctx.recorder.turnId,
					})
					break
				case 'no_system_floor':
					break
			}
		}
		// Clearing may have been useful even though no safe summary cut exists.
		// There is no opaque provider wait on this path, so publish that single
		// complete edit now rather than discarding it.
		if (stagedClear) {
			await commitToolResultClear(ctx, stagedClear, budget, window.source, pass.reason)
		}
		return
	}

	if (!options?.force && (await stopOnRefill(ctx))) {
		// A clear staged for this pass is still a useful edit.
		if (stagedClear) {
			await commitToolResultClear(ctx, stagedClear, budget, window.source, pass.reason)
		}
		return
	}

	let { olderMessages, recentMessages, keepStart } = plan
	const { systemMessages } = plan

	let compactedContent: string

	// A summary written ahead of time stands in for the one this pass would
	// write, when it still describes the start of the conversation. What was
	// said after it was armed stays verbatim after the summary.
	const prepared =
		ctx.compactionSummaryRoute && config.precompute !== false && !ctx.contextReducer
			? await takePrepared(ctx, {
					messages,
					floorLength: systemMessages.length,
					hookInstructions: pass.hookInstructions,
					overheadTokens: estimateToolCatalogTokens(ctx),
					budget,
					triggerTokens: trigger * budget,
					...(options?.preparedOnly ? { readyOnly: true } : {}),
				})
			: undefined
	// A turn that starts after the cache lapsed installs a summary that is
	// ready, and writes none: a refusal is a skip.
	if (options?.preparedOnly && !prepared) return
	if (prepared) {
		keepStart = prepared.keepStart
		olderMessages = messages.slice(systemMessages.length, keepStart)
		recentMessages = messages.slice(keepStart)
		pass.precomputed = true
	}

	// A model the host set aside writes the summary when it can. Its own cost
	// goes on the turn's ledger at the price of the model that answered. When
	// there is no such model, or its call does not give a summary, the
	// extracted state below is used, with its verifier step where that applies.
	let modelRoute: { providerId: string; model: string } | undefined
	const modelWritten = prepared
		? prepared.summary
		: !ctx.compactionSummaryRoute
			? undefined
			: await summarizeWithModel({
					manager,
					olderMessages,
					previousSummaries: replaceableSummaries(systemMessages),
					config,
					...(pass.hookInstructions !== undefined
						? { hookInstructions: pass.hookInstructions }
						: {}),
					resolveRoute: async (signal) => {
						const route = await ctx.compactionSummaryRoute?.(signal)
						if (route) {
							modelRoute = {
								providerId: route.providerId ?? ctx.recorder.servingProviderId,
								model: route.model,
							}
						}
						return route
					},
					onUsage: (usage) => {
						if (modelRoute) ctx.recorder.accumulateUsage(usage, modelRoute)
					},
					signal: ctx.abortController.signal,
					onFallback: (reason, error) => {
						if (reason === 'no_route') return
						if (error !== undefined) noteCompactionError(ctx, error)
						ctx.log.warn(
							'The model-written compaction summary was not used — using the extracted state',
							{
								[NAMZU.TURN_ID]: ctx.recorder.turnId,
								'namzu.runtime.reason': reason,
								...(error !== undefined
									? { 'exception.message': error instanceof Error ? error.message : String(error) }
									: {}),
							},
						)
					},
				})

	if (modelWritten !== undefined) {
		compactedContent = modelWritten
	} else if (
		pass.hookInstructions !== undefined ||
		(config.llmVerification && manager.slotCount() < config.richStateThreshold)
	) {
		// Named once and used twice on purpose. The model the summariser is
		// asked for is also the model its tokens are priced at, and computing
		// the two separately is how they drift — a router that sends compaction
		// to a cheap model while the bill is written against the expensive one
		// is a mistake with no symptom.
		const compactionModel = resolveTaskModel('compaction', ctx.taskRouter, ctx.turnConfig.model)
		try {
			compactedContent = await buildVerifiedSummaryWithBoundedProvider(
				manager,
				olderMessages as Message[],
				ctx.provider,
				config,
				(usage) =>
					ctx.recorder.accumulateUsage(usage, {
						providerId: ctx.recorder.servingProviderId,
						model: compactionModel,
					}),
				// The one model call a turn makes that the user never asked for. It
				// reads a transcript and writes a summary, which is the cheapest
				// thing a small model does well, and it fires on exactly the long
				// runs where the primary model is most expensive. `taskRouter` had
				// been accepted, validated and threaded through four types since it
				// was added, and nothing ever consulted it.
				compactionModel,
				ctx.abortController.signal,
				undefined,
				pass.hookInstructions,
			)
		} catch (error) {
			// The model step only ADDS to the extracted state, so a failed one (a
			// timeout, a provider error, its own overflow after the ladder in the
			// verifier ran out) is not a reason to leave the history as it is. Cancellation
			// is the caller's, and still stops the pass.
			if (ctx.abortController.signal.aborted) throw error
			noteCompactionError(ctx, error)
			ctx.log.warn('The compaction summary call failed — using the extracted state alone', {
				[NAMZU.TURN_ID]: ctx.recorder.turnId,
				'exception.message': error instanceof Error ? error.message : String(error),
			})
			compactedContent = serializeState(manager.getState())
		}
	} else {
		compactedContent = serializeState(manager.getState())
	}

	// Skills the model loaded and files it read go back verbatim after the
	// summary, with whatever the host wants carried across (its plan file).
	// The skills come from the conversation as it stands, so a skill loaded in
	// an earlier turn, or before a resume, is put back too.
	adoptLoadedSkills(ctx)
	let hostNote: string | undefined
	try {
		hostNote = await ctx.postCompactionContext?.()
	} catch (error) {
		// A host note is an addition; the pass does not depend on it.
		ctx.log.warn('The host note for a compaction could not be read — leaving it out', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'exception.message': error instanceof Error ? error.message : String(error),
		})
	}
	// Drop a replaceable PRIOR `[COMPACTED CONTEXT]` summary from this turn's
	// leading floor — `serializeState` is cumulative, so the new summary
	// supersedes it. A retained summary came from outside this manager's state
	// horizon (for example a host-triggered pass between turns) and remains
	// opaque; deleting it would erase the only surviving record of that span.
	const preservedSystem = systemMessages.filter(
		(m) =>
			!isCompactionMessage(typeof m.content === 'string' ? m.content : null) || m.retain === true,
	)

	// Pinned turns from the older window survive verbatim, in order, between
	// the summary and the recent window. They are also described by the
	// summary, which is the point rather than a waste: a paraphrase is what
	// the pin exists to refuse.
	const retained = findRetainedIndices(messages)
	const retainedOlder =
		retained.size === 0
			? []
			: messages
					.slice(systemMessages.length, keepStart)
					.filter((_, offset) => retained.has(systemMessages.length + offset))

	// A skill whose instructions are in what the pass keeps as it is, whole or
	// shown by an earlier pass, is not put back a second time.
	const wholeSkills = handledSkillNames([...preservedSystem, ...retainedOlder, ...recentMessages])
	const putBack: { rendered?: RenderedSkills } = {}
	const mounted = new Set(ctx.tools?.listNames?.() ?? [])
	const restored = renderRestoredContext(manager.getState(), {
		contextWindowTokens: budget,
		wholeSkills,
		onSkills: (rendered) => {
			putBack.rendered = rendered
		},
		// What the model was working with, named so it keeps using it: the tools it
		// called (this pass's span and what earlier summaries listed) and the
		// project instructions that stay whole after the summary.
		toolsUsed: collectToolsUsed(messages),
		instructionFiles: keptInstructionFiles([
			...preservedSystem,
			...retainedOlder,
			...recentMessages,
		]),
		// The roster of agents is in the description of the tool that hands work to
		// them, which every request carries; say so instead of copying it.
		...(mounted.has('create_task') ? { agentsTool: 'create_task' } : {}),
		...(hostNote ? { hostNote } : {}),
	})
	if (restored) compactedContent = `${compactedContent}\n\n${restored}`

	// The pointer is only worth a line when both tools it names are mounted.
	const compactionMessage = buildCompactionMessage(
		compactedContent,
		mounted.has('search_conversation') && mounted.has('read_conversation')
			? COMPACTION_RECOVERY_NOTE
			: undefined,
		// The tools the model had loaded stay loaded: the messages that loaded
		// them are what this pass cuts.
		collectRevealedTools(messages),
		{
			// The summary was written without the messages kept after it.
			keptTail: retainedOlder.length + recentMessages.length > 0,
			toolsUsed: collectToolsUsed(messages),
			...(ctx.sessionFile ? { sessionFile: ctx.sessionFile } : {}),
			...(ctx.compactionAskWhenUnclear ? { askWhenUnclear: true } : {}),
		},
	)

	const newMessages = fitRetainedImages(
		[...preservedSystem, compactionMessage, ...retainedOlder, ...recentMessages],
		Math.floor(budget * config.resetThreshold) - estimateToolCatalogTokens(ctx),
		model,
		config.keepRecentTokens === undefined
			? undefined
			: {
					start: preservedSystem.length + 1 + retainedOlder.length,
					tokens: config.keepRecentTokens,
				},
	)

	// OPAQUE survival guard: the pinned working-memory slot is a
	// leading system message, so it is kept in `preservedSystem` (the compaction
	// filter only drops prior `[COMPACTED CONTEXT]` summaries, never the WM slot)
	// and survives for free — this branch is DEFENSIVE-ONLY, exercised only if a
	// future change drops the slot from the rebuilt set. It re-pins the block
	// already present in `messages` (the one `refreshWorkingMemory` placed).
	// Identity is the sentinel HEADER only — no path parsing, no second provider
	// call, no host format knowledge in the SDK.
	const survives = newMessages.some((m) => m.role === 'system' && isWorkingMemoryMessage(m.content))
	if (!survives) {
		const priorSlot = messages.find((m) => m.role === 'system' && isWorkingMemoryMessage(m.content))
		if (priorSlot) {
			// Re-pin as the last leading system message, before the summary.
			newMessages.splice(preservedSystem.length, 0, priorSlot)
			ctx.log.warn('Re-pinned working-memory slot dropped by compaction', {
				[NAMZU.TURN_ID]: ctx.recorder.turnId,
			})
		}
	}

	const live = ctx.recorder.messages
	const oldCount = live.length
	const beforeTokens = estimateRefillTokens(live)
	// Retained history can survive in full while a summary adds another copy
	// of its facts. Even an unretained span may be smaller than the cumulative
	// summary. Compare both candidates with the same estimator, rather than
	// comparing provider usage against an estimate or trusting message count.
	// When a clear was staged, require the summary itself to improve on it;
	// otherwise publish the useful clear without consuming its savings.
	if (
		estimateMessagesTokensForModel(newMessages, model) >=
		estimateMessagesTokensForModel(messages, model)
	) {
		if (await fitWithoutSummary(messages)) return
		if (stagedClear && stagedClear.reclaimedTokens > 0) {
			await commitToolResultClear(ctx, stagedClear, budget, window.source, pass.reason)
		} else {
			await declined(ctx, 'shed_nothing', oldCount)
		}
		return
	}
	await recordShed(ctx, [...live], newMessages, options?.force ? 'overflow' : 'threshold')

	installMessages(live, newMessages)
	pass.summary = compactedContent

	const newEstimate = estimateTokens(ctx)
	// Said before anything below emits: an emit reconciles the log with the new
	// context, and the `compaction` record it writes carries what was said here.
	const durationMs = Math.max(0, Math.round(performance.now() - startedAt))
	ctx.recorder.noteCompaction?.({
		trigger: pass.precomputed ? 'prepared' : 'auto',
		tokensBefore: estimatedTokens,
		tokensAfter: newEstimate,
		durationMs,
		...(pass.precomputed ? { precomputed: true } : {}),
	})

	// The provider's count described the PRE-compaction prompt; the window
	// it just shrank to has not been sent yet, so the post number is
	// necessarily an estimate. Invalidate the stale reading so the next
	// trigger check does not compare the old prompt size against the new
	// context and compact again immediately.
	ctx.recorder.clearLastPromptTokens?.()
	// The clear and the summary were one staged state transition. Publish the
	// clear first for chronological audit semantics, but only now that both
	// edits are installed and no verifier can still fail between them.
	if (stagedClear) await emitToolResultClear(ctx, stagedClear)

	// Report remaining pressure after a useful edit. This diagnostic does not
	// suppress future passes: appended evidence may become reclaimable even
	// when the protected floor and recent history remain above the target.
	const reachedReset = newEstimate / budget <= config.resetThreshold
	if (!reachedReset) {
		ctx.log.warn('Compaction did not reach its reset threshold — context may still be tight', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.after_usage': Math.round((newEstimate / budget) * 100),
			'namzu.runtime.reset_threshold': Math.round(config.resetThreshold * 100),
			'namzu.runtime.hint':
				'lower keepRecentMessages, or raise the context window if the model supports one',
		})
	}

	ctx.log.info('Context compacted', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.old_message_count': oldCount,
		'namzu.runtime.new_message_count': live.length,
		'namzu.runtime.removed_messages': oldCount - live.length,
		'namzu.runtime.old_token_estimate': estimatedTokens,
		'namzu.runtime.new_token_estimate': newEstimate,
		'namzu.runtime.reduction_percent': Math.round((1 - newEstimate / estimatedTokens) * 100),
		'namzu.runtime.reached_reset': reachedReset,
		'namzu.runtime.slot_count': manager.slotCount(),
	})

	// Compaction is destructive and was, until now, completely silent: no
	// event, no transcript record, nothing a host could surface. Emit the
	// loss so it is observable.
	await ctx.emitEvent?.({
		type: 'compaction_completed',
		turnId: ctx.recorder.turnId,
		iteration: ctx.recorder.currentIteration,
		messagesBefore: oldCount,
		messagesAfter: live.length,
		tokensBefore: estimatedTokens,
		tokensAfter: newEstimate,
		measuredBy: measured.source,
		contextWindowTokens: budget,
		windowSource: window.source,
		reachedResetThreshold: reachedReset,
		trigger: pass.precomputed ? 'prepared' : 'auto',
		durationMs,
		...(pass.precomputed ? { precomputed: true } : {}),
		...(pass.cause ? { cause: pass.cause } : {}),
	})
	await emitContextUsageSnapshot(ctx, newEstimate, budget, window.source)
	if (putBack.rendered && putBack.rendered.carried.length > 0) {
		await emitSkillsCarried(ctx, putBack.rendered)
	}
	compactionBreaker(ctx)?.recordCompaction(
		ctx.recorder.currentIteration,
		beforeTokens,
		estimateRefillTokens(live),
	)
}
