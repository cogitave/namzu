import { createHash } from 'node:crypto'

import { RECALLED_MEMORY_ENTRY_KEY } from '../turn/memory-recall.js'
import type { TokenUsage } from '../types/common/index.js'
import { type Message, turnContextKey } from '../types/message/index.js'

/**
 * A compaction summary written before it is needed.
 *
 * When the context nears the trigger, one summary request starts in the
 * background for the span the pass would summarise. At the trigger the pass
 * installs it at once when it is still valid for the conversation as it
 * stands, and writes a fresh one when it is not. Two rules hold everywhere:
 *
 * - A prepared summary only ever replaces the messages it was written from.
 *   Anything said after it was armed stays verbatim after the summary, so no
 *   message the summary did not see is dropped.
 * - One conversation has at most one summary in flight. A pass that finds one
 *   waits for it instead of starting another, and a pass a person asked for
 *   stops it first.
 *
 * The store lives in the process, per session. It holds no secrets beyond the
 * summary text the session would have written anyway, and is never written to
 * disk.
 */

/** Consecutive prepared summaries that failed or were refused before the session stops preparing them. */
export const PRECOMPUTE_MAX_FAILURES = 3

/** How much of the way to the trigger a summary starts when the host names nothing else: see `armUsage`. */
export const PRECOMPUTE_DEFAULT_ARM_FRACTION = 0.2

/** Why a prepared summary was not used. */
export type PrecomputeRefusal =
	| 'boundary_missing'
	| 'covered_changed'
	/** An assistant reply sits among the covered messages that the summary never saw. */
	| 'unseen_reply'
	/** The model now serving the conversation has another context window than the one the summary was sized for. */
	| 'window_changed'
	/** A recalled-memory entry the summary was written from is gone or different. */
	| 'memory_withdrawn'
	/** A tool result the summary was written from is gone or different (cleared, replaced). */
	| 'tool_results_withdrawn'
	| 'hook_rewrite'
	| 'would_not_fit'
	| 'summary_failed'

/** Where the arm came from, for the log: a loop entry, a reply, an idle host. */
export type PrecomputeArmSource = 'estimate' | 'after_turn' | 'idle'

/** What a prepared summary cost, kept until a pass takes it so the spend lands on the turn that used it. */
export interface PreparedSpend {
	readonly usage: TokenUsage
	readonly route: { readonly providerId: string; readonly model: string }
}

export interface PrecomputeEntry {
	status: 'pending' | 'ready' | 'failed'
	readonly source: PrecomputeArmSource
	/** The messages the summary was written from, as they were when it was armed. */
	readonly covered: readonly Message[]
	/**
	 * What each covered message said when the summary was armed, by
	 * {@link messageDigest}. A message edited or replaced in place under the same
	 * id, or the same object changed after the summary read it, no longer matches.
	 */
	readonly coveredDigests: readonly string[]
	/** The context window the summary was sized for; a model with another window refuses it. */
	readonly windowTokens?: number
	/** The user message the conversation was on when it was armed. */
	readonly prompt: Message | undefined
	readonly controller: AbortController
	/** Settles when the summary is ready, failed or stopped. Never rejects. */
	done: Promise<void>
	summary?: string
	hookInstructions?: string
	/**
	 * What the request spent and no turn has booked yet. Spend that arrives while
	 * the arming turn is open goes onto that turn at once and never lands here.
	 */
	readonly spend: PreparedSpend[]
}

export class PrecomputeStore {
	#entry: PrecomputeEntry | undefined
	/** Spend of prepared summaries that were dropped or outlived their turn, waiting for a pass to book it. */
	readonly #unbooked: PreparedSpend[] = []
	#failures = 0
	#vetoed: Message | undefined

	get entry(): PrecomputeEntry | undefined {
		return this.#entry
	}

	get failures(): number {
		return this.#failures
	}

	/** True when a prepared summary may be started for the conversation as it stands. */
	canArm(prompt: Message | undefined): boolean {
		if (this.#entry) return false
		if (this.#failures >= PRECOMPUTE_MAX_FAILURES) return false
		return !(prompt !== undefined && this.#vetoed === prompt)
	}

	set(entry: PrecomputeEntry): void {
		this.#entry = entry
	}

	/** Forget the entry (it was used, refused, or the context it described is gone). */
	clear(entry?: PrecomputeEntry): void {
		if (entry === undefined || this.#entry === entry) this.#entry = undefined
	}

	/** A prepared summary failed or was refused: count it, and do not retry for the same prompt. */
	countFailure(prompt: Message | undefined): void {
		this.#failures++
		this.#vetoed = prompt
	}

	/** A prepared summary was used: the failure run ends. */
	countSuccess(): void {
		this.#failures = 0
		this.#vetoed = undefined
	}

	/**
	 * Stop the summary in flight and wait until it has stopped. Returns what it
	 * spent that no turn had booked, which the caller owes a ledger: a stopped
	 * summary still cost the tokens it used.
	 */
	async cancel(): Promise<readonly PreparedSpend[]> {
		const entry = this.#entry
		if (!entry) return []
		this.#entry = undefined
		entry.controller.abort()
		await entry.done
		const spend = [...entry.spend]
		entry.spend.length = 0
		return spend
	}

	/** Keep spend nobody could book yet for the next pass that can. */
	addUnbooked(spend: readonly PreparedSpend[]): void {
		this.#unbooked.push(...spend)
	}

	/** Take what is waiting to be booked: spend kept by {@link addUnbooked}. Empties it. */
	drainUnbooked(): PreparedSpend[] {
		return this.#unbooked.splice(0)
	}

	/**
	 * Take every unbooked cost this session holds: the ones kept by
	 * {@link addUnbooked} and what the prepared summary in the store spent but no
	 * turn booked. The summary is left in place, so a ready one can still be used;
	 * its spend is moved out and counted once.
	 */
	takeSpend(): PreparedSpend[] {
		const taken = this.drainUnbooked()
		const entry = this.#entry
		if (entry && entry.status !== 'pending') taken.push(...entry.spend.splice(0))
		return taken
	}

	/** True when the store holds spend nobody has booked. */
	holdsSpend(): boolean {
		return this.#unbooked.length > 0 || (this.#entry?.spend.length ?? 0) > 0
	}
}

const stores = new Map<string, PrecomputeStore>()
const MAX_STORES = 32

/** The store of one session, made on first use. The oldest idle stores are dropped past a bound. */
export function precomputeStoreFor(sessionId: string): PrecomputeStore {
	let store = stores.get(sessionId)
	if (store) {
		stores.delete(sessionId)
		stores.set(sessionId, store)
		return store
	}
	store = new PrecomputeStore()
	stores.set(sessionId, store)
	for (const [id, old] of stores) {
		if (stores.size <= MAX_STORES) break
		if (id !== sessionId && old.entry?.status !== 'pending' && !old.holdsSpend()) stores.delete(id)
	}
	return store
}

/**
 * End a conversation's prepared summary: stop the one in flight or waiting and
 * return what it and any earlier one cost that no turn or pass booked. A host
 * calls it when the conversation closes, so a summary the conversation never
 * used is still on its ledger once. The session's store is forgotten.
 */
export async function releasePreparedSummary(sessionId: string): Promise<readonly PreparedSpend[]> {
	const store = stores.get(sessionId)
	if (!store) return []
	const stopped = await store.cancel()
	const spend = [...store.drainUnbooked(), ...stopped]
	stores.delete(sessionId)
	return spend
}

/** For tests: forget every store. */
export function resetPrecomputeStores(): void {
	stores.clear()
}

/**
 * The context size, as a share of the window, at which a summary starts:
 * `1 - armFraction` of the window, or the trigger when that is lower.
 */
export function armUsage(trigger: number, armFraction: number): number {
	return Math.min(1 - armFraction, trigger)
}

/** The same message: the same object, or the same recorded id (an edit copies the object and keeps the id). */
export function sameMessage(a: Message | undefined, b: Message | undefined): boolean {
	if (a === undefined || b === undefined) return false
	if (a === b) return true
	return a.id !== undefined && a.id === b.id && a.role === b.role
}

/** `value` as JSON with object keys in a fixed order, so two equal messages digest alike whatever order they were built in. */
function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, nested: unknown) => {
		if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) return nested
		const sorted: Record<string, unknown> = {}
		for (const key of Object.keys(nested).sort())
			sorted[key] = (nested as Record<string, unknown>)[key]
		return sorted
	})
}

/** A stable digest of a message as it reads now: role, content, tool calls, source, id, everything it carries. */
export function messageDigest(message: Message): string {
	return createHash('sha256')
		.update(canonicalJson(message) ?? 'null')
		.digest('hex')
}

export type PreparedAssessment =
	| { readonly ok: true; readonly keepStart: number }
	| { readonly ok: false; readonly reason: PrecomputeRefusal }

/** Why the covered message at `index` is no longer what the summary read. */
function changedReason(
	entry: PrecomputeEntry,
	live: readonly Message[],
	floorLength: number,
	index: number,
): PrecomputeRefusal {
	const covered = entry.covered
	const wanted = covered[index] as Message
	const here = live[floorLength + index]
	// An assistant reply the summary never saw, in the middle of what it covers.
	if (
		here?.role === 'assistant' &&
		!covered.some((message) => sameMessage(message, here)) &&
		live.some((message, at) => at > floorLength + index && sameMessage(message, wanted))
	) {
		return 'unseen_reply'
	}
	return withdrawnReason(wanted) ?? 'covered_changed'
}

/** The reason that names what a covered message was, when what it carried is the kind a host withdraws. */
function withdrawnReason(message: Message | undefined): PrecomputeRefusal | undefined {
	if (message === undefined) return undefined
	if (turnContextKey(message) === RECALLED_MEMORY_ENTRY_KEY) return 'memory_withdrawn'
	if (message.role === 'tool') return 'tool_results_withdrawn'
	return undefined
}

/**
 * Whether a ready summary still describes the start of the conversation.
 *
 * `floorLength` is the count of leading system messages. The summary stands
 * for the run of messages right after them: every message it covered must
 * still be there, in order, and say what it said (compared by digest, not by
 * identity or id). What came after stays as it is, so the new cut is just past
 * the covered run.
 */
export function assessPrepared(
	entry: PrecomputeEntry,
	live: readonly Message[],
	input: {
		readonly floorLength: number
		readonly hookInstructions: string | undefined
		/** Size of the context after the swap, and the size it must stay under. */
		readonly tokensAfterSwap: (keepStart: number, summary: string) => number
		readonly limitTokens: number
		/** The window the conversation is sized for now. */
		readonly windowTokens?: number
	},
): PreparedAssessment {
	if (entry.status !== 'ready' || entry.summary === undefined) {
		return { ok: false, reason: 'summary_failed' }
	}
	const covered = entry.covered
	if (covered.length === 0 || !live.some((message) => sameMessage(message, covered[0]))) {
		return { ok: false, reason: withdrawnReason(covered[0]) ?? 'boundary_missing' }
	}
	if (
		entry.windowTokens !== undefined &&
		input.windowTokens !== undefined &&
		entry.windowTokens !== input.windowTokens
	) {
		return { ok: false, reason: 'window_changed' }
	}
	for (let i = 0; i < covered.length; i++) {
		const here = live[input.floorLength + i]
		if (
			here === undefined ||
			!sameMessage(here, covered[i]) ||
			messageDigest(here) !== entry.coveredDigests[i]
		) {
			return { ok: false, reason: changedReason(entry, live, input.floorLength, i) }
		}
	}
	if (entry.hookInstructions !== input.hookInstructions) {
		return { ok: false, reason: 'hook_rewrite' }
	}
	const keepStart = input.floorLength + covered.length
	if (input.tokensAfterSwap(keepStart, entry.summary) >= input.limitTokens) {
		return { ok: false, reason: 'would_not_fit' }
	}
	return { ok: true, keepStart }
}

export type ClaimedSummary =
	| {
			readonly ok: true
			readonly summary: string
			readonly keepStart: number
			readonly spend: readonly PreparedSpend[]
	  }
	| {
			readonly ok: false
			/** `none`: nothing was prepared. */
			readonly reason: PrecomputeRefusal | 'none'
			readonly spend: readonly PreparedSpend[]
	  }

/**
 * Take the session's prepared summary for a pass about to write one.
 *
 * A summary still in flight is waited for when `awaitPending` is set (it is
 * the one this pass would have written) and left alone otherwise. The entry is
 * consumed either way; a refusal counts toward the failure cap, a use ends it.
 * What the prepared request spent comes back for the caller to put on its
 * ledger.
 */
export async function claimPrepared(
	store: PrecomputeStore,
	live: readonly Message[],
	input: {
		readonly floorLength: number
		readonly hookInstructions: string | undefined
		readonly tokensAfterSwap: (keepStart: number, summary: string) => number
		readonly limitTokens: number
		readonly windowTokens?: number
		readonly awaitPending: boolean
		readonly waitFor?: (promise: Promise<void>) => Promise<void>
	},
): Promise<ClaimedSummary> {
	const entry = store.entry
	if (!entry) return { ok: false, reason: 'none', spend: [] }
	if (entry.status === 'pending') {
		if (!input.awaitPending) return { ok: false, reason: 'none', spend: [] }
		await (input.waitFor ? input.waitFor(entry.done) : entry.done)
	}
	// Another pass may have taken it while this one waited.
	if (store.entry !== entry) return { ok: false, reason: 'none', spend: [] }
	store.clear(entry)
	const spend = [...entry.spend]
	entry.spend.length = 0
	if (entry.status !== 'ready') return { ok: false, reason: 'summary_failed', spend }
	const assessment = assessPrepared(entry, live, input)
	if (!assessment.ok) {
		store.countFailure(entry.prompt)
		return { ok: false, reason: assessment.reason, spend }
	}
	store.countSuccess()
	return { ok: true, summary: entry.summary as string, keepStart: assessment.keepStart, spend }
}
