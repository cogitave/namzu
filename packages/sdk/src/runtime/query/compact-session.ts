import type { ManualCompactionHooks } from '../../compaction/hooks.js'
import {
	type CompactNowInput,
	type CompactionResult,
	compactNow,
	compactRegion,
} from '../../compaction/manual.js'
import {
	type PrecomputeStore,
	type PreparedSpend,
	precomputeStoreFor,
} from '../../compaction/precompute.js'
import { estimateMessagesTokens } from '../../compaction/token-estimate.js'
import {
	measuredDraft,
	readCumulativeDropped,
	readFoldedHistory,
} from '../../manager/session/turn-recorder.js'
import {
	DiskSessionLog,
	type SessionLease,
	type SessionLog,
} from '../../store/session-log/index.js'
import { accumulateTokenUsage } from '../../types/common/index.js'
import { NamzuError } from '../../types/errors/index.js'
import type { MessageId, SessionId } from '../../types/ids/index.js'
import type { Message } from '../../types/message/index.js'
import { TurnInProgressError } from '../../types/session/turn.js'
import { generateMessageId } from '../../utils/id.js'
import { type SessionLocatorOptions, locateSessionLog, withSessionLease } from './abandon-turn.js'

/** A compaction a host asks for between turns. */
export interface CompactSessionParams
	extends Omit<CompactNowInput, 'messages' | 'onShed' | 'hooks'> {
	readonly sessionId: SessionId
	/**
	 * Fire `pre_compact` and `post_compact` around the pass. The session and
	 * the trigger are this call's own. See {@link CompactNowInput.hooks}.
	 */
	readonly hooks?: Omit<ManualCompactionHooks, 'sessionId' | 'trigger'>
	/**
	 * Who asked. `'manual'` (the default) is a person's request; `'idle'` is a
	 * host compacting a conversation nobody is using before its prompt cache
	 * lapses. Recorded on the `compaction` record.
	 */
	readonly trigger?: 'manual' | 'idle'
	/**
	 * What an `'idle'` pass does with a summary prepared ahead (see
	 * `CompactionConfig.precompute`). Absent: it is used when it is still valid
	 * (waiting for one still being written) and a fresh summary is written when
	 * it is not. `'only'`: used or nothing, a refusal ends the pass as a no-op
	 * (`null`). `false`: never used, and stopped first. Ignored for `'manual'`,
	 * which always stops it.
	 */
	readonly preparedSummary?: 'only' | false
	/**
	 * Close a turn whose writer is gone before a manual pass, keeping its
	 * recorded messages. Ignored for idle passes. Running and paused turns
	 * are always refused.
	 */
	readonly abandonInterrupted?: boolean
	/** Where to find the session's log, and the lease to append under. */
	readonly locator?: SessionLocatorOptions
}

/**
 * Compact a session outside any turn. Reads the session's context from its
 * log, compacts it, and appends a `compaction{ trigger }` record (`'manual'` unless the host says `'idle'`)
 * with no `turnId`: the messages the pass kept are named by id, the summary
 * is recorded in full, and the shed messages stay in the log for audit.
 *
 * Refused while a turn is active (`TurnInProgressError`), unless a manual
 * pass opts into closing an interrupted turn. `null` when there was nothing
 * to compact.
 */
export async function compactSession(
	params: CompactSessionParams,
): Promise<CompactionResult | null> {
	const {
		sessionId,
		locator = {},
		trigger = 'manual',
		hooks,
		preparedSummary,
		abandonInterrupted,
		...input
	} = params
	const log = await locateSessionLog(sessionId, locator)
	return withSessionLease(log, locator.lease, async (lease) => {
		await prepareCompaction(log, lease, trigger === 'manual' && abandonInterrupted)
		// One summary at a time. A host compacting an idle conversation takes the
		// summary prepared ahead when it is still valid (or waits for the one being
		// written); any other pass stops it first.
		const usePrepared = trigger === 'idle' && preparedSummary !== false
		const store = precomputeStoreFor(sessionId)
		const owed = [...store.drainUnbooked(), ...(usePrepared ? [] : await store.cancel())]
		return carrying(store, owed, async () => {
			const history = await readFoldedHistory(log)
			const ids = new Map<Message, MessageId>()
			for (const entry of history) if (entry.messageId) ids.set(entry.message, entry.messageId)
			const startedAt = performance.now()
			const result = await compactNow({
				// The session's own file, so the summary says where exact text is stored.
				...(log instanceof DiskSessionLog ? { sessionFile: log.file } : {}),
				...input,
				messages: history.map((entry) => entry.message),
				...(hooks ? { hooks: { ...hooks, sessionId, trigger } } : {}),
				...(usePrepared
					? { prepared: { sessionId, ...(preparedSummary === 'only' ? { only: true } : {}) } }
					: {}),
			})
			if (!result) return null
			const head = await log.head()
			if (!head) {
				throw new NamzuError({
					code: 'not_found',
					message: `Session ${sessionId} has an empty log; there is nothing to compact.`,
					details: { sessionId },
				})
			}
			const { summary, keptMessageIds } = compactionShape(result.messages, ids)
			await appendCompaction(log, lease, {
				strategy: input.config.strategy,
				trigger,
				replacesSeqRange: [1, head.pointer.seq],
				summary,
				keptMessageIds,
				before: history.map((entry) => entry.message),
				after: result.messages,
				startedAt,
				precomputed: result.precomputed === true,
			})
			return result
		})
	})
}

/** A compaction of one span of a session's context, asked for between turns. */
export interface CompactSessionRangeParams extends CompactSessionParams {
	/**
	 * The first message to summarise, by the id the log recorded it under.
	 * Omitted: the span starts at the beginning of the context.
	 */
	readonly from?: MessageId
	/**
	 * The message the span stops before; it and everything after it stay as
	 * they are. Omitted: the span runs to the end of the context.
	 */
	readonly until?: MessageId
}

/**
 * Compact one span of a session's context outside any turn.
 *
 * Like {@link compactSession}, but only the messages from `from` up to (not
 * including) `until` are summarised; the rest of the context stays verbatim.
 * A host uses it to fold away "everything before this message" or "this
 * message and everything after it" without touching the other side. Pinned
 * (`retain`) messages inside the span stay as they are.
 *
 * Throws `not_found` when `from` or `until` is not in the session's current
 * context (a compaction may already have folded it away), and
 * `invalid_config` when a boundary would split a tool call from its result.
 * `null` when the span holds nothing worth summarising; nothing is appended
 * then except to close an interrupted turn when explicitly requested.
 */
export async function compactSessionRange(
	params: CompactSessionRangeParams,
): Promise<CompactionResult | null> {
	const { sessionId, locator = {}, from, until, hooks, abandonInterrupted, ...input } = params
	const log = await locateSessionLog(sessionId, locator)
	return withSessionLease(log, locator.lease, async (lease) => {
		await prepareCompaction(log, lease, abandonInterrupted)
		// One summary at a time: a pass asked for between turns stops one being prepared.
		const store = precomputeStoreFor(sessionId)
		const owed = [...store.drainUnbooked(), ...(await store.cancel())]
		return carrying(store, owed, async () => {
			const history = await readFoldedHistory(log)
			const position = (id: MessageId | undefined, fallback: number): number => {
				if (id === undefined) return fallback
				const at = history.findIndex((entry) => entry.messageId === id)
				if (at < 0) {
					throw new NamzuError({
						code: 'not_found',
						message: `Message ${id} is not in session ${sessionId}'s current context; it may already have been summarised.`,
						details: { sessionId, messageId: id },
					})
				}
				return at
			}
			const start = position(from, 0)
			const end = position(until, history.length)
			const ids = new Map<Message, MessageId>()
			for (const entry of history) if (entry.messageId) ids.set(entry.message, entry.messageId)
			const startedAt = performance.now()
			const result = await compactRegion({
				// The session's own file, so the summary says where exact text is stored.
				...(log instanceof DiskSessionLog ? { sessionFile: log.file } : {}),
				...input,
				messages: history.map((entry) => entry.message),
				start,
				end,
				...(hooks ? { hooks: { ...hooks, sessionId, trigger: 'manual' as const } } : {}),
			})
			if (!result) return null
			const head = await log.head()
			if (!head) {
				throw new NamzuError({
					code: 'not_found',
					message: `Session ${sessionId} has an empty log; there is nothing to compact.`,
					details: { sessionId },
				})
			}
			const { summary, keptMessageIds } = compactionShape(result.messages, ids)
			await appendCompaction(log, lease, {
				strategy: input.config.strategy,
				trigger: 'manual',
				replacesSeqRange: [1, head.pointer.seq],
				summary,
				keptMessageIds,
				before: history.map((entry) => entry.message),
				after: result.messages,
				startedAt,
				precomputed: false,
			})
			return result
		})
	})
}

/** Check and close an interrupted turn under the same lease used for compaction. */
async function prepareCompaction(
	log: SessionLog,
	lease: SessionLease,
	abandonInterrupted?: boolean,
): Promise<void> {
	const active = await log.activeTurn({ lease })
	if (!active) return
	if (active.state === 'interrupted' && abandonInterrupted) {
		await log.abandonTurn(
			lease,
			active.turnId,
			'The reply was interrupted before manual compaction.',
		)
		return
	}
	throw new TurnInProgressError({
		sessionId: log.sessionId,
		activeTurnId: active.turnId,
		state: active.state,
	})
}

/**
 * Run a between-turns pass that owes a ledger what prepared summaries spent
 * (one this pass stopped, one that outlived its turn): the cost joins the
 * result's `usage`, and a pass that ends without a result, or fails, leaves it
 * with the session for the next pass or turn to book. Every prepared summary
 * is booked once.
 */
async function carrying(
	store: PrecomputeStore,
	owed: readonly PreparedSpend[],
	run: () => Promise<CompactionResult | null>,
): Promise<CompactionResult | null> {
	try {
		const result = await run()
		if (!result) {
			store.addUnbooked(owed)
			return null
		}
		let usage = result.usage
		for (const spent of owed) usage = accumulateTokenUsage(usage, spent.usage)
		return { ...result, usage }
	} catch (error) {
		store.addUnbooked(owed)
		throw error
	}
}

/**
 * Append a between-turns pass: the `compaction` record, in the shape an
 * earlier release reads (real sizes, a trigger it knows), then the
 * `compaction_measured` record with what only this release records. A refused
 * second write loses only the measures.
 */
async function appendCompaction(
	log: SessionLog,
	lease: Parameters<SessionLog['append']>[0],
	pass: {
		readonly strategy: string
		readonly trigger: 'manual' | 'idle'
		readonly replacesSeqRange: [number, number]
		readonly summary: Message[]
		readonly keptMessageIds: MessageId[]
		readonly before: readonly Message[]
		readonly after: readonly Message[]
		readonly startedAt: number
		readonly precomputed: boolean
	},
): Promise<void> {
	const tokensBefore = estimateMessagesTokens(pass.before)
	const tokensAfter = estimateMessagesTokens(pass.after)
	const compactionId = generateMessageId()
	const priorDropped = await readCumulativeDropped(log)
	await log.append(lease, {
		type: 'compaction',
		compactionId,
		strategy: pass.strategy,
		trigger: pass.trigger,
		replacesSeqRange: pass.replacesSeqRange,
		summary: pass.summary,
		keptMessageIds: pass.keptMessageIds,
		tokensBefore,
		tokensAfter,
	})
	await log
		.append(
			lease,
			measuredDraft(
				compactionId,
				{
					trigger: pass.trigger,
					tokensBefore,
					tokensAfter,
					durationMs: Math.max(0, Math.round(performance.now() - pass.startedAt)),
					precomputed: pass.precomputed,
				},
				priorDropped + Math.max(0, tokensBefore - tokensAfter),
			),
		)
		.catch(() => undefined)
}

/**
 * Express a compacted context as a `compaction` record: the new messages
 * before the first recorded one are its summary and the recorded ones are
 * kept, when they are still in log order; otherwise the whole context is the
 * summary.
 */
function compactionShape(
	messages: readonly Message[],
	ids: ReadonlyMap<Message, MessageId>,
): { summary: Message[]; keptMessageIds: MessageId[] } {
	const order = new Map([...ids.values()].map((id, index) => [id, index]))
	const first = messages.findIndex((message) => ids.has(message))
	if (first < 0) return { summary: [...messages], keptMessageIds: [] }
	const kept = messages.slice(first)
	let previous = -1
	for (const message of kept) {
		const id = ids.get(message)
		const position = id === undefined ? -1 : (order.get(id) ?? -1)
		if (id === undefined || position <= previous) {
			return { summary: [...messages], keptMessageIds: [] }
		}
		previous = position
	}
	return {
		summary: messages.slice(0, first),
		keptMessageIds: kept.map((message) => ids.get(message) as MessageId),
	}
}
