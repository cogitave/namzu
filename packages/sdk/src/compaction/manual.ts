import type { CompactionConfig } from '../config/runtime.js'
import { CHARS_PER_TOKEN, EMPTY_TOKEN_USAGE } from '../constants/limits.js'
import { resolveStreamIdleTimeoutMs } from '../provider/idle-timeout.js'
import { isOperatorUserMessage } from '../runtime/query/steering.js'
import { type TokenUsage, accumulateTokenUsage } from '../types/common/index.js'
import { NamzuError } from '../types/errors/index.js'
import { toolResultToText } from '../types/message/content.js'
import type { Message } from '../types/message/index.js'
import type { LLMProvider } from '../types/provider/index.js'
import { resolveContextWindow } from './context-window.js'
import { findDanglingMessages, findSafeTrimIndex } from './dangling.js'
import {
	extractFromAssistantMessage,
	extractFromToolCall,
	extractFromToolResult,
	extractFromUserMessage,
} from './extractor.js'
import {
	CompactionRefusedError,
	type ManualCompactionHooks,
	askPreCompact,
	messageText,
	postCompactSummary,
	startAfterCompaction,
} from './hooks.js'
import { adoptableSkills, handledSkillNames } from './loaded-skills.js'
import { WorkingStateManager } from './manager.js'
import {
	type CompactionSummaryRouter,
	replaceableSummaries,
	summarizeWithModel,
} from './model-summary.js'
import { planCompaction } from './plan.js'
import { type PreparedSpend, claimPrepared, precomputeStoreFor } from './precompute.js'
import {
	carriedWorkingCommands,
	collectToolsUsed,
	keptInstructionFiles,
	recordRestorable,
	renderRestoredContext,
} from './restore.js'
import { fitRetainedImages } from './retained-images.js'
import { findRetainedIndices } from './retention.js'
import { buildCompactionMessage, collectRevealedTools, isCompactionMessage } from './summary.js'
import { estimateMessagesTokensForModel } from './token-estimate.js'
import { type CompactionVerificationOptions, buildVerifiedSummary } from './verifier.js'

/**
 * Compaction a host can ask for, rather than one that only happens to it.
 *
 * `runCompactionCheck` was the only entry point in the kernel and it was
 * exported from nowhere. So a host could not offer "compact this
 * conversation", could not shrink an idle session sitting between turns,
 * and could not collapse a span it had chosen — every compaction had to
 * wait for the in-loop threshold or a provider overflow retry.
 *
 * These are that entry point, built on the planner rather than on a second
 * copy of the boundary arithmetic. Nothing here touches an
 * `IterationContext`: there is no turn, which is the whole point.
 */

export interface CompactionResult {
	/** The new history. A fresh array — the input is never edited. */
	readonly messages: readonly Message[]
	/** How many messages the pass removed. Always at least one. */
	readonly shed: number
	/** The summary that replaced them, as it appears in `messages`. */
	readonly summary: Message
	/**
	 * Tokens spent by this host-triggered pass: its optional verifier call and any
	 * summary prepared ahead (see `precompute.ts`) that this pass used, refused or
	 * stopped.
	 *
	 * A zero record means no verifier model call ran. The manual path has no
	 * `TurnRecorder` to account for side-channel usage, so returning it is the
	 * only way a host can include that real provider work in its own ledger.
	 */
	readonly usage: TokenUsage
	/** True when the summary was written ahead of time (see `precompute.ts`) and installed at once. */
	readonly precomputed?: boolean
}

export interface CompactNowInput extends CompactionVerificationOptions {
	readonly messages: readonly Message[]
	readonly config: CompactionConfig
	readonly provider: LLMProvider
	readonly model?: string
	readonly contextWindowTokens?: number
	/**
	 * Archive removed originals before the caller can install the replacement.
	 * Awaited on both manual paths; rejection prevents publication. No call for
	 * a no-op. The callback owns persistence and must not mutate the messages.
	 */
	readonly onShed?: (messages: readonly Message[]) => void | Promise<void>
	/**
	 * A paragraph added to the end of the summary, for a host that can point the
	 * model at the originals ({@link COMPACTION_RECOVERY_NOTE}). Absent adds none.
	 */
	readonly recoveryNote?: string
	/** The file the full conversation is stored in, when the host has one; the summary says where exact text can be found. */
	readonly sessionFile?: string
	/**
	 * Close the summary with the wording that lets the model ask when something
	 * is unclear, instead of telling it to continue directly. Absent or false,
	 * it continues directly. See {@link COMPACTION_RESUME_NOTE_MAY_ASK}.
	 */
	readonly askWhenUnclear?: boolean
	/** Text the host wants carried across, such as where its plan file is; added to the restored context. */
	readonly restoreNote?: string
	/**
	 * Names the model that writes the summary. Its tokens come back in
	 * {@link CompactionResult.usage}. Absent, or when its call fails, the
	 * summary is built from the extracted state as before.
	 */
	readonly summaryRoute?: CompactionSummaryRouter
	/**
	 * Fire `pre_compact` and `post_compact` around the pass, as an automatic
	 * one does. A `pre_compact` refusal of a person's pass throws
	 * {@link CompactionRefusedError}; of an idle pass, ends it as a no-op
	 * (`null`). What the hooks print for the summariser joins the person's
	 * `instructions`. Absent, no hook runs.
	 */
	readonly hooks?: ManualCompactionHooks
	/**
	 * Use the summary prepared ahead for this session when it is still valid.
	 * The prepared one in flight is waited for. `only` makes a refusal a no-op
	 * (`null`) instead of writing a fresh summary: for a host that wants the
	 * instant swap or nothing. Absent, a prepared summary is neither used nor
	 * left running (the caller stops it).
	 */
	readonly prepared?: { readonly sessionId: string; readonly only?: boolean }
}

/** The model-written summary of `span` for a host-triggered pass, if one can be had. */
async function modelWrittenBody(
	input: CompactNowInput,
	manager: WorkingStateManager,
	span: readonly Message[],
	earlier: readonly Message[],
	onUsage: (usage: TokenUsage) => void,
	hookInstructions?: string,
): Promise<string | undefined> {
	return summarizeWithModel({
		manager,
		olderMessages: span,
		previousSummaries: replaceableSummaries(earlier),
		config: input.config,
		resolveRoute: input.summaryRoute,
		onUsage,
		signal: input.signal,
		streamIdleTimeoutMs: input.streamIdleTimeoutMs,
		instructions: input.instructions,
		...(hookInstructions !== undefined ? { hookInstructions } : {}),
	})
}

/**
 * Run `pre_compact` for a pass a host asked for. Returns what the hooks said
 * the summary should keep, or `'cancelled'` for an idle pass a hook refused.
 */
async function beforePass(
	input: CompactNowInput,
	windowTokens: number,
): Promise<{ instructions?: string } | 'cancelled'> {
	const hooks = input.hooks
	if (!hooks) return {}
	const answer = await askPreCompact(
		hooks.manager,
		{ sessionId: hooks.sessionId, signal: input.signal, emitEvent: hooks.emitEvent },
		{
			reason: 'manual',
			trigger: hooks.trigger === 'idle' ? 'auto' : 'manual',
			instructions: hooks.trigger === 'idle' ? null : input.instructions?.trim() || null,
			tokensBefore: estimateMessagesTokensForModel(input.messages, input.model),
			contextWindowTokens: windowTokens,
		},
	)
	if (answer.refusal !== undefined) {
		if (hooks.trigger === 'idle') return 'cancelled'
		throw new CompactionRefusedError(answer.refusal)
	}
	return answer.instructions !== undefined ? { instructions: answer.instructions } : {}
}

/**
 * Run `post_compact` after the pass has been published. It decides nothing: a
 * pass that is already made is not undone by a hook's answer, so the answers
 * are not read, and a hook that throws does not lose the pass.
 */
async function afterPass(
	input: CompactNowInput,
	result: CompactionResult,
	windowTokens: number,
): Promise<void> {
	const hooks = input.hooks
	if (!hooks) return
	input.signal?.throwIfAborted()
	try {
		await hooks.manager.executeHooks(
			'post_compact',
			{
				sessionId: hooks.sessionId,
				compaction: {
					reason: 'manual',
					trigger: hooks.trigger === 'idle' ? 'auto' : 'manual',
					tokensBefore: estimateMessagesTokensForModel(input.messages, input.model),
					tokensAfter: estimateMessagesTokensForModel(result.messages, input.model),
					contextWindowTokens: windowTokens,
					...postCompactSummary(messageText(result.summary.content)),
				},
				...(input.signal ? { signal: input.signal } : {}),
			},
			hooks.emitEvent,
		)
	} catch (error) {
		if (input.signal?.aborted) throw error
	}
	await startAfterCompaction(hooks.manager, {
		sessionId: hooks.sessionId,
		...(input.signal ? { signal: input.signal } : {}),
		...(hooks.emitEvent ? { emitEvent: hooks.emitEvent } : {}),
	})
}

async function publishManualCompaction(
	input: CompactNowInput,
	result: CompactionResult,
): Promise<CompactionResult> {
	input.signal?.throwIfAborted()
	const kept = new Set(result.messages)
	const removed = input.messages.filter((message) => !kept.has(message))
	if (removed.length > 0) await input.onShed?.(removed)
	input.signal?.throwIfAborted()
	return result
}

function admitManualCompaction(input: CompactionVerificationOptions): void {
	input.signal?.throwIfAborted()
	// Validate at the public boundary even when the history is too short to
	// call the verifier. A malformed liveness policy is not a successful no-op.
	resolveStreamIdleTimeoutMs(input.streamIdleTimeoutMs)
}

/** Assembles the new history from a plan's partition plus its summary. */
function preservedSystemFloor(systemMessages: readonly Message[]): Message[] {
	// A replaceable in-run summary may be superseded. A pinned summary may not:
	// `retain` is the public promise that compaction leaves the message alone,
	// and a prior manual summary is opaque state rather than redundant prose.
	return systemMessages.filter(
		(m) =>
			!isCompactionMessage(typeof m.content === 'string' ? m.content : null) || m.retain === true,
	)
}

function splice(
	preservedSystem: readonly Message[],
	summaryBody: string,
	retainedOlder: readonly Message[],
	recentMessages: readonly Message[],
	recoveryNote?: string,
	cut: readonly Message[] = [],
	sessionFile?: string,
	askWhenUnclear?: boolean,
): { messages: Message[]; summary: Message } {
	// A host-triggered pass has no turn-scoped WorkingStateManager to carry the
	// summary into a later query. Pin this summary itself: until a future turn
	// has rebuilt equivalent state, this message is the only surviving record
	// of what the pass removed.
	// `cut` is every message the pass read: the tools it loaded are still loaded
	// once the messages that loaded them are gone.
	const summary = {
		...buildCompactionMessage(summaryBody, recoveryNote, collectRevealedTools(cut), {
			keptTail: retainedOlder.length + recentMessages.length > 0,
			toolsUsed: collectToolsUsed(cut),
			...(sessionFile ? { sessionFile } : {}),
			...(askWhenUnclear ? { askWhenUnclear } : {}),
		}),
		retain: true,
	}
	return { messages: [...preservedSystem, summary, ...retainedOlder, ...recentMessages], summary }
}

/** The summary with the loaded skills and read files put back after it. */
function withRestoredContext(
	body: string,
	manager: WorkingStateManager,
	input: CompactNowInput,
	kept: readonly Message[],
	cut: readonly Message[],
): string {
	const window = resolveContextWindow(
		input.contextWindowTokens ?? input.config.contextWindowTokens,
		input.model,
	)
	const restored = renderRestoredContext(manager.getState(), {
		contextWindowTokens: window.tokens,
		// Instructions already whole in what the pass keeps are not put back twice.
		wholeSkills: handledSkillNames(kept),
		toolsUsed: collectToolsUsed(cut),
		instructionFiles: keptInstructionFiles(kept),
		...(input.restoreNote ? { hostNote: input.restoreNote } : {}),
	})
	return restored ? `${body}\n\n${restored}` : body
}

/** Build the state a host-triggered pass is about to replace. */
function populateWorkingState(
	manager: WorkingStateManager,
	messages: readonly Message[],
	config: CompactionConfig,
): void {
	let firstUser = true
	// Skills an earlier pass put back (an entry, or a summary's restored
	// section) are not tool results, so they are read from the messages whole.
	manager.adoptSkillBodies(adoptableSkills(messages))
	for (const message of messages) {
		if (
			message.role === 'system' &&
			typeof message.content === 'string' &&
			isCompactionMessage(message.content)
		)
			manager.adoptWorkingCommands(carriedWorkingCommands(message.content))
	}
	const toolNames = new Map<string, string>()
	const toolInputs = new Map<string, unknown>()

	for (const message of messages) {
		switch (message.role) {
			case 'user':
				// Project instructions, step context and reminders are runtime
				// text in the user role. They are neither the task nor a
				// requirement the operator stated.
				if (!isOperatorUserMessage(message)) break
				extractFromUserMessage(manager, message, firstUser)
				firstUser = false
				break
			case 'assistant':
				if (message.content) extractFromAssistantMessage(manager, message.content, config)
				for (const call of message.toolCalls ?? []) {
					toolNames.set(call.id, call.function.name)
					try {
						toolInputs.set(call.id, JSON.parse(call.function.arguments))
					} catch {
						// Unparseable arguments restore nothing.
					}
					extractFromToolCall(manager, call.function.name, call.function.arguments)
				}
				break
			case 'tool': {
				const toolName = toolNames.get(message.toolCallId) ?? 'tool'
				const text = toolResultToText(message.content)
				extractFromToolResult(manager, toolName, text, message.isError === true)
				recordRestorable(manager, {
					toolName,
					input: toolInputs.get(message.toolCallId),
					output: text,
					success: message.isError !== true,
				})
				break
			}
			case 'system':
				break
		}
	}
}

/**
 * Compact a history now, whatever its size.
 *
 * Returns `null` when there is nothing to shed — not a zero-shed result.
 * A caller has to be able to tell "I compacted and it did nothing" from "I
 * compacted", and an outcome object reporting zero is the shape that gets
 * logged as a successful pass and shown to a user as work done.
 */
export async function compactNow(input: CompactNowInput): Promise<CompactionResult | null> {
	admitManualCompaction(input)
	const window = resolveContextWindow(
		input.contextWindowTokens ?? input.config.contextWindowTokens,
		input.model,
	)

	// `force` because a host asked. The threshold exists to decide whether an
	// automatic pass is worth its model call; somebody clicking "compact"
	// has already answered that question.
	const plan = planCompaction({
		messages: input.messages,
		config: input.config,
		contextWindowTokens: window.tokens,
		estimatedTokens: window.tokens,
		...(input.model ? { model: input.model } : {}),
		force: true,
		allowNoSystemFloor: true,
		skipToolResultClear: true,
	})
	if (plan.kind !== 'plan') return null

	const retained = findRetainedIndices(input.messages)
	const retainedOlderOf = (older: readonly Message[], floor: number): Message[] =>
		older.filter((_, offset) => retained.has(floor + offset))
	const retainedOlderPlanned = retainedOlderOf(plan.olderMessages, plan.systemMessages.length)
	const preservedSystem = preservedSystemFloor(plan.systemMessages)
	const projectedLength =
		preservedSystem.length + 1 + retainedOlderPlanned.length + plan.recentMessages.length
	// Decide before building a summary (and before a possible verifier call).
	// A pinned older message remains verbatim, so replacing one removable
	// message with one summary has shed nothing and must be reported as a no-op.
	if (input.messages.length - projectedLength < 1) return null

	const hooked = await beforePass(input, window.tokens)
	if (hooked === 'cancelled') return null
	const hookInstructions = hooked.instructions

	let usage: TokenUsage = { ...EMPTY_TOKEN_USAGE }
	const onUsage = (reported: TokenUsage) => {
		usage = accumulateTokenUsage(usage, reported)
	}
	// A summary prepared ahead stands in for the one written here when it still
	// describes the start of the history; what came after stays verbatim.
	let olderMessages = plan.olderMessages
	let recentMessages = plan.recentMessages
	let retainedOlder = retainedOlderPlanned
	let preparedBody: string | undefined
	// What the prepared summary cost is in `usage` once the pass produces a result;
	// a pass that ends without one leaves it with the session for the next to book.
	let claimedSpend: readonly PreparedSpend[] = []
	const keepSpend = (): void => {
		if (input.prepared) precomputeStoreFor(input.prepared.sessionId).addUnbooked(claimedSpend)
	}
	if (input.prepared) {
		const claimed = await claimPrepared(
			precomputeStoreFor(input.prepared.sessionId),
			input.messages,
			{
				floorLength: plan.systemMessages.length,
				hookInstructions,
				awaitPending: true,
				// The swap must leave the history smaller than it is.
				limitTokens: estimateMessagesTokensForModel(input.messages, input.model),
				// Only a window the host stated: the one resolved here may not know the
				// provider's own figure the summary was sized for, and a guess must not
				// refuse a summary that is still good.
				...(input.contextWindowTokens !== undefined
					? { windowTokens: input.contextWindowTokens }
					: {}),
				tokensAfterSwap: (keepStart, summary) =>
					estimateMessagesTokensForModel(
						input.messages.slice(0, plan.systemMessages.length),
						input.model,
					) +
					estimateMessagesTokensForModel(input.messages.slice(keepStart), input.model) +
					Math.ceil(summary.length / CHARS_PER_TOKEN),
			},
		)
		claimedSpend = claimed.spend
		for (const { usage: spent } of claimed.spend) onUsage(spent)
		if (claimed.ok) {
			olderMessages = input.messages.slice(plan.systemMessages.length, claimed.keepStart)
			recentMessages = input.messages.slice(claimed.keepStart)
			retainedOlder = retainedOlderOf(olderMessages, plan.systemMessages.length)
			preparedBody = claimed.summary
		} else if (input.prepared.only) {
			keepSpend()
			return null
		}
	}
	if (
		preparedBody !== undefined &&
		input.messages.length -
			(preservedSystem.length + 1 + retainedOlder.length + recentMessages.length) <
			1
	) {
		keepSpend()
		return null
	}

	const manager = new WorkingStateManager(input.config)
	populateWorkingState(manager, olderMessages, input.config)
	const body =
		preparedBody ??
		(await modelWrittenBody(
			input,
			manager,
			olderMessages,
			plan.systemMessages,
			onUsage,
			hookInstructions,
		)) ??
		(await buildVerifiedSummary(
			manager,
			[...olderMessages],
			input.provider,
			input.config,
			onUsage,
			input.model ?? '',
			{
				signal: input.signal,
				streamIdleTimeoutMs: input.streamIdleTimeoutMs,
				instructions: input.instructions,
				...(hookInstructions !== undefined ? { hookInstructions } : {}),
			},
		))

	const { messages, summary } = splice(
		preservedSystem,
		withRestoredContext(
			body,
			manager,
			input,
			[...preservedSystem, ...retainedOlder, ...recentMessages],
			input.messages,
		),
		retainedOlder,
		recentMessages,
		input.recoveryNote,
		input.messages,
		input.sessionFile,
		input.askWhenUnclear,
	)
	const published = await publishManualCompaction(input, {
		messages: fitRetainedImages(
			messages,
			Math.floor(window.tokens * input.config.resetThreshold),
			input.model,
			input.config.keepRecentTokens === undefined
				? undefined
				: {
						start: preservedSystem.length + 1 + retainedOlder.length,
						tokens: input.config.keepRecentTokens,
					},
		),
		shed: input.messages.length - messages.length,
		summary,
		usage,
		...(preparedBody !== undefined ? { precomputed: true } : {}),
	})
	await afterPass(input, published, window.tokens)
	return published
}
export interface CompactRegionInput extends CompactNowInput {
	/** First index to summarise, inclusive. */
	readonly start: number
	/** One past the last index to summarise. */
	readonly end: number
}

/**
 * Compact exactly the span a host chose, or refuse.
 *
 * REFUSES rather than repairing. Snapping a bad edge to the nearest safe
 * one would return a different span than the one asked for, and the caller
 * — who picked those indices from something they were looking at — has no
 * way to notice: the result is a valid history that summarised the wrong
 * messages. `refuse-do-not-degrade`, and the offending index is named so
 * the caller can move it themselves.
 */
export async function compactRegion(input: CompactRegionInput): Promise<CompactionResult | null> {
	admitManualCompaction(input)
	const { messages, start, end } = input

	if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > messages.length) {
		throw new NamzuError({
			code: 'invalid_config',
			message: `compactRegion: [${start}, ${end}) is not a range inside a history of ${messages.length} messages.`,
			details: { start, end, length: messages.length },
			retryable: false,
		})
	}
	if (end - start < 1) return null

	for (const [label, index] of [
		['start', start],
		['end', end],
	] as const) {
		// `findSafeTrimIndex` returns the nearest index that does NOT split a
		// tool-call pair. Anything other than the index itself means this edge
		// sits between an assistant's `tool_use` and its `tool_result`, and
		// cutting there leaves the provider a result with no matching call —
		// which it rejects on the next turn.
		if (findSafeTrimIndex(messages as Message[], index) !== index) {
			throw new NamzuError({
				code: 'invalid_config',
				message: `compactRegion: ${label} index ${index} splits a tool_use/tool_result pair. Move it to a boundary between turns.`,
				details: { [label]: index, start, end },
				retryable: false,
			})
		}
	}

	const retained = findRetainedIndices(messages)
	const retainedSelected = messages
		.slice(start, end)
		.filter((_, offset) => retained.has(start + offset))
	// The replacement summary itself costs one slot. If the selected region
	// contains no additional removable message, the honest result is a no-op
	// and no verifier/provider work is authorized.
	if (end - start - retainedSelected.length - 1 < 1) return null

	const windowTokens = resolveContextWindow(
		input.contextWindowTokens ?? input.config.contextWindowTokens,
		input.model,
	).tokens
	const hooked = await beforePass(input, windowTokens)
	if (hooked === 'cancelled') return null
	const hookInstructions = hooked.instructions

	const manager = new WorkingStateManager(input.config)
	populateWorkingState(manager, messages.slice(start, end), input.config)
	let usage: TokenUsage = { ...EMPTY_TOKEN_USAGE }
	const onUsage = (reported: TokenUsage) => {
		usage = accumulateTokenUsage(usage, reported)
	}
	const body =
		(await modelWrittenBody(
			input,
			manager,
			messages.slice(start, end),
			[],
			onUsage,
			hookInstructions,
		)) ??
		(await buildVerifiedSummary(
			manager,
			messages.slice(start, end),
			input.provider,
			input.config,
			onUsage,
			input.model ?? '',
			{
				signal: input.signal,
				streamIdleTimeoutMs: input.streamIdleTimeoutMs,
				instructions: input.instructions,
				...(hookInstructions !== undefined ? { hookInstructions } : {}),
			},
		))

	// Same cross-run ownership as compactNow: a selected region has been
	// replaced outside a turn, so its only surviving account is pinned.
	const summary = {
		...buildCompactionMessage(
			withRestoredContext(
				body,
				manager,
				input,
				[...messages.slice(0, start), ...retainedSelected, ...messages.slice(end)],
				messages,
			),
			input.recoveryNote,
			collectRevealedTools(messages),
			{
				keptTail: retainedSelected.length + (messages.length - end) > 0,
				toolsUsed: collectToolsUsed(messages),
				...(input.sessionFile ? { sessionFile: input.sessionFile } : {}),
				...(input.askWhenUnclear ? { askWhenUnclear: true } : {}),
			},
		),
		retain: true,
	}
	const out = [...messages.slice(0, start), summary, ...retainedSelected, ...messages.slice(end)]

	// Checked after the splice, not only before it. The edges being
	// individually safe does not make the RESULT valid — a span whose
	// interior held one half of a pair straddling `start` would pass both
	// edge checks and produce an orphan.
	const dangling = findDanglingMessages(out)
	if (!dangling.isValid) {
		throw new NamzuError({
			code: 'invalid_config',
			message: `compactRegion: summarising [${start}, ${end}) would leave an unmatched tool result. Widen the span to cover the whole exchange.`,
			details: { start, end },
			retryable: false,
		})
	}

	const published = await publishManualCompaction(input, {
		messages: out,
		shed: messages.length - out.length,
		summary,
		usage,
	})
	await afterPass(input, published, windowTokens)
	return published
}
