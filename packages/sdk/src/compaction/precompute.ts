import type { TokenUsage } from '../types/common/index.js'
import type { Message } from '../types/message/index.js'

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
	/** The user message the conversation was on when it was armed. */
	readonly prompt: Message | undefined
	readonly controller: AbortController
	/** Settles when the summary is ready, failed or stopped. Never rejects. */
	done: Promise<void>
	summary?: string
	hookInstructions?: string
	readonly spend: PreparedSpend[]
}

export class PrecomputeStore {
	#entry: PrecomputeEntry | undefined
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

	/** Stop the summary in flight and wait until it has stopped. */
	async cancel(): Promise<void> {
		const entry = this.#entry
		if (!entry) return
		this.#entry = undefined
		entry.controller.abort()
		await entry.done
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
		if (id !== sessionId && old.entry?.status !== 'pending') stores.delete(id)
	}
	return store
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

export type PreparedAssessment =
	| { readonly ok: true; readonly keepStart: number }
	| { readonly ok: false; readonly reason: PrecomputeRefusal }

/**
 * Whether a ready summary still describes the start of the conversation.
 *
 * `floorLength` is the count of leading system messages. The summary stands
 * for the run of messages right after them: every message it covered must
 * still be there, in order. What came after stays as it is, so the new cut is
 * just past the covered run.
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
	},
): PreparedAssessment {
	if (entry.status !== 'ready' || entry.summary === undefined) {
		return { ok: false, reason: 'summary_failed' }
	}
	const covered = entry.covered
	if (covered.length === 0 || !sameMessage(live[input.floorLength], covered[0])) {
		const present = live.some((message) => sameMessage(message, covered[0]))
		return { ok: false, reason: present ? 'covered_changed' : 'boundary_missing' }
	}
	for (let i = 0; i < covered.length; i++) {
		if (!sameMessage(live[input.floorLength + i], covered[i])) {
			return { ok: false, reason: 'covered_changed' }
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
