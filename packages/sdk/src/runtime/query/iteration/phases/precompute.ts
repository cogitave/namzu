import { askPreCompact } from '../../../../compaction/hooks.js'
import { replaceableSummaries, summarizeWithModel } from '../../../../compaction/model-summary.js'
import { planCompaction } from '../../../../compaction/plan.js'
import {
	PRECOMPUTE_DEFAULT_ARM_FRACTION,
	type PrecomputeArmSource,
	type PrecomputeEntry,
	type PrecomputeRefusal,
	armUsage,
	assessPrepared,
	precomputeStoreFor,
} from '../../../../compaction/precompute.js'
import { estimateMessagesTokens } from '../../../../compaction/token-estimate.js'
import type { CompactionConfig } from '../../../../config/runtime.js'
import { CHARS_PER_TOKEN } from '../../../../constants/limits.js'
import { NAMZU } from '../../../../constants/telemetry/index.js'
import type { Message } from '../../../../types/message/index.js'
import type { IterationContext } from './context.js'

/** The message the conversation is on: the last one the person's side wrote. */
function currentPrompt(messages: readonly Message[]): Message | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === 'user') return messages[i]
	}
	return undefined
}

export interface ArmInput {
	readonly config: CompactionConfig
	/** Context size and trigger, as shares of the window. */
	readonly usage: number
	readonly trigger: number
	readonly budget: number
	readonly estimatedTokens: number
	readonly maxOutputTokens?: number
	readonly source: PrecomputeArmSource
}

/**
 * Start a summary in the background when the context is near the trigger.
 *
 * Costs nothing until the context passes the arm point, so a short session
 * never makes the request. Returns at once; the request runs on its own
 * controller, tied to the session and not to this turn, so a turn that ends
 * before the trigger leaves it running for the next one to use.
 */
export function armPrecompute(ctx: IterationContext, input: ArmInput): boolean {
	const { config } = input
	if (config.precompute === false) return false
	if (config.strategy === 'disabled') return false
	if (config.autoCompact === false) return false
	// A reducer owns reduction, and without a model route the extracted state
	// is free to build at the trigger: there is nothing to prepare.
	if (ctx.contextReducer || config.strategy === 'sliding-window') return false
	const route = ctx.compactionSummaryRoute
	const manager = ctx.workingStateManager
	if (!route || !manager) return false
	if (
		input.usage <
		armUsage(input.trigger, config.precomputeArmFraction ?? PRECOMPUTE_DEFAULT_ARM_FRACTION)
	)
		return false
	if (input.usage >= input.trigger) return false

	const store = precomputeStoreFor(ctx.recorder.sessionId)
	const live = [...ctx.recorder.messages]
	const prompt = currentPrompt(live)
	if (!store.canArm(prompt)) return false

	const plan = planCompaction({
		messages: live,
		config,
		contextWindowTokens: input.budget,
		...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
		estimatedTokens: input.estimatedTokens,
		skipToolResultClear: true,
	})
	if (plan.kind !== 'plan') return false

	const controller = new AbortController()
	const entry: PrecomputeEntry = {
		status: 'pending',
		source: input.source,
		covered: plan.olderMessages,
		prompt,
		controller,
		done: Promise.resolve(),
		spend: [],
	}
	store.set(entry)
	const providerFallback = ctx.recorder.servingProviderId
	let modelRoute: { providerId: string; model: string } | undefined
	const settle = (status: 'ready' | 'failed'): void => {
		entry.status = status
		if (status === 'failed') {
			store.clear(entry)
			// A stopped summary is not the summary's fault.
			if (!controller.signal.aborted) store.countFailure(prompt)
		}
	}
	entry.done = (async () => {
		try {
			if (ctx.pluginManager) {
				const answer = await askPreCompact(
					ctx.pluginManager,
					{
						sessionId: ctx.recorder.sessionId,
						turnId: ctx.recorder.turnId,
						iteration: ctx.recorder.currentIteration,
						signal: controller.signal,
						emitEvent: ctx.emitEvent,
					},
					{
						reason: 'threshold',
						trigger: 'auto',
						instructions: null,
						tokensBefore: input.estimatedTokens,
						contextWindowTokens: input.budget,
					},
				)
				if (answer.refusal !== undefined) {
					// A hook postponed this housekeeping: say so for this prompt only.
					ctx.log.info('A pre_compact hook cancelled a summary prepared ahead', {
						[NAMZU.TURN_ID]: ctx.recorder.turnId,
						'namzu.hook.reason': answer.refusal,
					})
					settle('failed')
					return
				}
				if (answer.instructions !== undefined) entry.hookInstructions = answer.instructions
			}
			const text = await summarizeWithModel({
				manager,
				olderMessages: plan.olderMessages,
				previousSummaries: replaceableSummaries(plan.systemMessages),
				config,
				...(entry.hookInstructions !== undefined
					? { hookInstructions: entry.hookInstructions }
					: {}),
				resolveRoute: async (signal) => {
					const resolved = await route(signal)
					if (resolved) {
						modelRoute = {
							providerId: resolved.providerId ?? providerFallback,
							model: resolved.model,
						}
					}
					return resolved
				},
				onUsage: (usage) => {
					if (modelRoute) entry.spend.push({ usage, route: modelRoute })
				},
				signal: controller.signal,
			})
			if (text === undefined) {
				settle('failed')
				return
			}
			entry.summary = text
			settle('ready')
		} catch {
			settle('failed')
		}
	})()
	ctx.log.info('Preparing a compaction summary ahead of the trigger', {
		[NAMZU.TURN_ID]: ctx.recorder.turnId,
		'namzu.runtime.arm_source': input.source,
		'namzu.runtime.context_tokens': input.estimatedTokens,
		'namzu.runtime.covered_messages': plan.olderMessages.length,
	})
	return true
}

export interface TakeInput {
	/** The messages the pass is about to cut; a staged clear, when there is one. Same positions as the live context. */
	readonly messages: readonly Message[]
	/** The leading system messages. */
	readonly floorLength: number
	readonly hookInstructions: string | undefined
	/** Tokens the request carries beyond its messages (the tool catalogue). */
	readonly overheadTokens: number
	readonly budget: number
	/** The trigger as tokens: a swap that leaves the context at or above it is refused. */
	readonly triggerTokens: number
}

export interface TakenSummary {
	readonly summary: string
	/** The new cut: everything before it is summarised, everything from it on stays. */
	readonly keepStart: number
}

/**
 * Take the prepared summary for the pass that is about to write one.
 *
 * Waits for one still in flight (it is the summary this pass would have
 * written). A refusal consumes the entry, counts toward the failure cap and
 * returns `undefined`, and the caller writes a fresh summary as before. What
 * the prepared request spent goes onto the turn that takes it.
 */
export async function takePrepared(
	ctx: IterationContext,
	input: TakeInput,
): Promise<TakenSummary | undefined> {
	const store = precomputeStoreFor(ctx.recorder.sessionId)
	const entry = store.entry
	if (!entry) return undefined
	if (entry.status === 'pending') {
		ctx.log.info('Waiting for the summary prepared ahead', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
		})
		await raceWithAbort(entry.done, ctx.abortController.signal)
	}
	// Another pass may have taken it while this one waited.
	if (store.entry !== entry) return undefined
	store.clear(entry)
	for (const { usage, route } of entry.spend) ctx.recorder.accumulateUsage(usage, route)
	entry.spend.length = 0
	if (entry.status !== 'ready') return undefined

	const live = ctx.recorder.messages
	const refuse = (reason: PrecomputeRefusal): undefined => {
		store.countFailure(entry.prompt)
		ctx.log.info('The summary prepared ahead was not used — writing a fresh one', {
			[NAMZU.TURN_ID]: ctx.recorder.turnId,
			'namzu.runtime.reason': reason,
		})
		return undefined
	}
	const assessment = assessPrepared(entry, live, {
		floorLength: input.floorLength,
		hookInstructions: input.hookInstructions,
		limitTokens: input.triggerTokens,
		tokensAfterSwap: (keepStart, summary) =>
			estimateMessagesTokens(input.messages.slice(0, input.floorLength)) +
			estimateMessagesTokens(input.messages.slice(keepStart)) +
			Math.ceil(summary.length / CHARS_PER_TOKEN) +
			input.overheadTokens,
	})
	if (!assessment.ok) return refuse(assessment.reason)
	store.countSuccess()
	return { summary: entry.summary as string, keepStart: assessment.keepStart }
}

/** Wait for `promise`, or throw when `signal` aborts first. Neither outcome stops `promise`. */
async function raceWithAbort(promise: Promise<void>, signal: AbortSignal): Promise<void> {
	signal.throwIfAborted()
	let onAbort: (() => void) | undefined
	const aborted = new Promise<never>((_, reject) => {
		onAbort = () => reject(signal.reason ?? new Error('aborted'))
		signal.addEventListener('abort', onAbort, { once: true })
	})
	try {
		await Promise.race([promise, aborted])
	} finally {
		if (onAbort) signal.removeEventListener('abort', onAbort)
	}
}
