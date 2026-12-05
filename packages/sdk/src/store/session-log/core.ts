import {
	SessionLogLineError,
	formatSessionLogLine,
	parseSessionLogLine,
} from '../../session/log-hash.js'
import type { SessionId, TurnId } from '../../types/ids/index.js'
import type { Message } from '../../types/message/index.js'
import { persistedTokenUsage } from '../../types/session/checkpoint.js'
import {
	type RecordPointer,
	SESSION_RECORD_MAX_BYTES,
	SESSION_RECORD_SCHEMA_VERSION,
	type SessionRecord,
	SessionRecordSchema,
} from '../../types/session/records.js'
import {
	type ActiveTurnState,
	TurnInProgressError,
	type TurnSettlement,
} from '../../types/session/turn.js'
import { generateRecordId } from '../../utils/id.js'
import { cloneJsonValue } from '../../utils/json-snapshot.js'
import { STRUCTURED_RESULT_MAX_BYTES } from '../../utils/structured-result-json.js'
import {
	LineSplitter,
	type LogBytes,
	SessionLogChain,
	type SessionLogEntry,
	SessionLogIntegrityError,
	verifyPointer,
} from './chain.js'
import {
	type ActiveTurnRecord,
	MESSAGES_WITHDRAWN_DETAIL,
	SessionTurnState,
	TurnRuleError,
	foldSessionMessages,
} from './fold.js'
import { repairRecordDraft } from './heal.js'
import {
	type HeldSessionLease,
	SessionLeasesReleasedError,
	sessionLeasesReleasedForExit,
	trackHeldSessionLease,
	untrackHeldSessionLease,
} from './held-leases.js'
import {
	type ClaimSessionOptions,
	type SessionLease,
	type SessionLeaseStore,
	StaleSessionLeaseError,
	isLeaseLive,
} from './lease.js'
import type { SpillReadOptions, SpillRef, SpillStore } from './spill.js'
import { TOOL_INPUT_RECORD_TYPES, spilledInput, toolInputSlots } from './spilled-input.js'
import {
	type VerifiedPrefix,
	rehashPrefix,
	startVerifiedPrefix,
	verifiedPrefixOf,
} from './verified-prefix.js'

// ─── public types ─────────────────────────────────────────────────────────

type EnvelopeKey = 'v' | 'id' | 'sessionId' | 'seq' | 'ts' | 'prev' | 'prevText' | 'gen'

type DraftOf<R> = R extends SessionRecord ? Omit<R, EnvelopeKey> : never

/**
 * A record as a caller appends it: everything but the envelope. The log
 * assigns `v`, `id`, `sessionId`, `seq`, `ts`, `prev` and `gen`; the caller
 * gives the `type`, the payload and, inside a turn, the `turnId`.
 */
export type SessionRecordDraft = DraftOf<SessionRecord>

/** The payload of a `turn_started` record, as `beginTurn` takes it. */
export type TurnStartedDraft = Omit<Extract<SessionRecordDraft, { type: 'turn_started' }>, 'type'>

/** The last record of a log and the log's size in bytes. */
export interface SessionLogHead {
	readonly pointer: RecordPointer
	readonly gen: number
	/** Bytes of the log through the head record (a torn tail is not counted). */
	readonly bytes: number
}

/** A session's active turn and its state (spec §4.5). */
export interface ActiveTurn extends ActiveTurnRecord {
	readonly state: ActiveTurnState
}

export interface ReadSessionLogOptions {
	/**
	 * `strict` (the default) throws {@link SessionLogIntegrityError} at the
	 * first break. `tolerant` stops there and reports `intact: false` with
	 * everything before the break.
	 */
	readonly mode?: 'strict' | 'tolerant'
	/** Resume after this record: its bytes are checked, then the walk continues from it. */
	readonly after?: RecordPointer
	/**
	 * With `after`, and in `strict` mode only: also confirm that every byte
	 * before the cursor is what this process verified. The prefix is read and
	 * hashed line by line against what was remembered (no parsing, nothing
	 * kept); when this process remembers nothing of the log, or any byte
	 * differs, it is verified in full from byte 0, which refuses a broken chain
	 * as a read from byte 0 does. Without it a resumed read trusts the records
	 * before the cursor, as a reduction that is advanced rather than recomputed
	 * does. Ignored when the medium has no `identity`.
	 */
	readonly reverify?: boolean
	/**
	 * The record the log must hold at `expectHead.seq`, byte for byte. Anchors
	 * the tail, which no later record vouches for.
	 */
	readonly expectHead?: RecordPointer
	/** Stop after this seq. */
	readonly throughSeq?: number
}

/** What a read established, returned when the walk ends. */
export interface SessionLogReadSummary {
	/** False when a tolerant read stopped at a break. */
	readonly intact: boolean
	/** The last seq read and verified (0 for an empty log). */
	readonly throughSeq: number
	readonly head: SessionLogHead | null
	/** Bytes after the last complete line: a torn tail, which a writer truncates. */
	readonly tornBytes: number
	/** The break a tolerant read stopped at. */
	readonly break?: SessionLogIntegrityError
}

export interface SessionLogRead extends SessionLogReadSummary {
	readonly entries: readonly SessionLogEntry[]
}

export interface BeginTurnOptions {
	/**
	 * Close an `interrupted` active turn with `turn_failed{failure.code:
	 * 'interrupted'}` before beginning. A `running` or `paused` turn is never
	 * closed this way.
	 */
	readonly abandonInterrupted?: boolean
}

export interface AbandonTurnLogOptions {
	/**
	 * The caller hands the turn's messages back to the person (a client that
	 * puts the prompt back in its message box). The fold then leaves them out
	 * of the next turn's context; the records stay in the log. Absent: the
	 * abandoned turn's messages remain in the context, as they always have.
	 */
	readonly withdrawMessages?: boolean
}

export interface ActiveTurnOptions {
	/** The lease the caller holds; the default asks the store for the current one. */
	readonly lease?: SessionLease
	/** Clock, for tests. */
	readonly now?: number
}

export interface SessionLogClaimOptions extends ClaimSessionOptions {
	/** Defer torn-tail repair until the first append, after caller admission checks. */
	readonly repairTornTail?: boolean
}

/**
 * One session's append-only, hash-chained log: the source of truth for
 * everything the session did (spec §4). One writer at a time holds its
 * lease; every append presents it.
 */
export interface SessionLog {
	readonly sessionId: SessionId

	/**
	 * Take or renew the writer lease. `null` when it is live and this instance
	 * does not hold it — whatever the holder name, so a second instance under
	 * the same name waits like any other. This instance renews its own holding
	 * under the same fence, late or not, unless somebody took the session in
	 * between. A new fence is above the log's highest `gen`. Taking it
	 * repairs a torn tail first (`log_repaired`) unless `repairTornTail` is false.
	 * A caller validating a log owner should defer repair until after that check.
	 */
	claim(options: SessionLogClaimOptions): Promise<SessionLease | null>
	/** Give the lease up; a stale lease releases nothing. */
	release(lease: SessionLease): Promise<void>
	/** The current holding, or `null` when never claimed. */
	lease(): Promise<SessionLease | null>

	/**
	 * Append one record under `lease`. Refused with
	 * {@link StaleSessionLeaseError} when the lease is not the current one,
	 * {@link TurnRuleError} when the turn rules forbid the record, and
	 * {@link InvalidSessionRecordError} when it is not a valid record. A body
	 * too large for a record is spilled first.
	 */
	append(lease: SessionLease, draft: SessionRecordDraft): Promise<SessionLogEntry>
	/**
	 * Begin a turn. Throws {@link TurnInProgressError} when a turn is active
	 * (`running`, `paused` or `interrupted`), unless it is `interrupted` and
	 * `abandonInterrupted` is set.
	 */
	beginTurn(
		lease: SessionLease,
		draft: TurnStartedDraft,
		options?: BeginTurnOptions,
	): Promise<SessionLogEntry>
	/**
	 * Close a paused or interrupted turn with `turn_failed{failure.code:'abandoned'}`.
	 * With `withdrawMessages` the closing record also says so
	 * ({@link MESSAGES_WITHDRAWN_DETAIL}), and the fold then leaves the turn's
	 * messages out of the context the next turn carries. The records stay.
	 */
	abandonTurn(
		lease: SessionLease,
		turnId: TurnId,
		reason: string,
		options?: AbandonTurnLogOptions,
	): Promise<SessionLogEntry>
	/** The active turn, if any, and whether it is running, paused or interrupted. */
	activeTurn(options?: ActiveTurnOptions): Promise<ActiveTurn | null>

	head(): Promise<SessionLogHead | null>
	/** Walk the log, verifying the chain. Returns the summary when the walk ends. */
	read(options?: ReadSessionLogOptions): AsyncGenerator<SessionLogEntry, SessionLogReadSummary>
	readAll(options?: ReadSessionLogOptions): Promise<SessionLogRead>
	/** The folded conversation (spec §4.5), spills read back. */
	messages(options?: { readonly throughSeq?: number }): Promise<Message[]>
	readSpill(ref: SpillRef, options?: SpillReadOptions): Promise<string>
	/**
	 * Be told when the log stops being able to write (the disk is full) and
	 * when it can write again. Returns the function that stops the
	 * notifications. A log that cannot degrade does not offer this.
	 */
	onWriteHealth?(listener: (change: SessionLogWriteHealth) => void): () => void
}

/** Why a log's writes are failing; each is a full or unwritable volume. */
export type SessionLogDegradedCause = 'disk_full' | 'quota_exceeded' | 'read_only'

/**
 * A change in whether a log can write. While `degraded` the session goes on
 * in memory and the records not yet written wait in a bounded buffer.
 */
export type SessionLogWriteHealth =
	| {
			readonly state: 'degraded'
			readonly cause: SessionLogDegradedCause
			/** Records waiting to be written, including the one that failed. */
			readonly bufferedRecords: number
			readonly bufferedBytes: number
			/**
			 * Set on the one notification sent when the buffer first overflowed
			 * and the oldest waiting records were discarded.
			 */
			readonly dropping?: true
	  }
	| {
			readonly state: 'recovered'
			/** Records written from the buffer, in order. */
			readonly flushedRecords: number
			/** Records discarded while the buffer was full; the log has a gap where they were. */
			readonly droppedRecords: number
	  }

/** The cause when `error` is the volume refusing writes, else `undefined`. */
export function sessionLogDegradedCause(error: unknown): SessionLogDegradedCause | undefined {
	switch ((error as NodeJS.ErrnoException | undefined)?.code) {
		case 'ENOSPC':
			return 'disk_full'
		case 'EDQUOT':
			return 'quota_exceeded'
		case 'EROFS':
			return 'read_only'
		default:
			return undefined
	}
}

/** Default bound on records held in memory while a log cannot write. */
export const DEFAULT_DEGRADED_BUFFER_BYTES = 8 * 1024 * 1024

/** A draft that is not a valid session record once enveloped. */
export class InvalidSessionRecordError extends Error {
	override readonly name = 'InvalidSessionRecordError'
}

/** The log changed under a writer in a way it cannot reconcile (a concurrent writer). */
export class SessionLogConflictError extends Error {
	override readonly name = 'SessionLogConflictError'
}

// ─── the medium ───────────────────────────────────────────────────────────

/** The bytes of one log, as the disk and in-memory backends store them. */
export interface LogMedium extends LogBytes {
	/**
	 * Append `bytes` so they start at `expectedOffset`. Throws
	 * {@link SessionLogConflictError} if the log is not `expectedOffset` long
	 * when the write is issued, or if the bytes did not land there.
	 */
	append(bytes: Uint8Array, expectedOffset: number, sync: boolean): Promise<void>
	/** Cut the log to `size` bytes, durably. Refuses if it is not `expectedSize` long. */
	truncate(size: number, expectedSize: number): Promise<void>
	/** The bytes from `offset` to the end, in chunks. */
	stream(offset: number): AsyncIterable<Uint8Array>
	/**
	 * A string that names this log's bytes for as long as the same file stands
	 * (the disk medium: device, inode and path), or `undefined` when the log
	 * has none yet or the medium cannot say. A log that has one lets a later
	 * claim in the same process re-check the bytes it already verified without
	 * parsing them again; the content is still compared, so a wrong or reused
	 * identity can only cost a full verification, never skip one.
	 */
	identity?(): Promise<string | undefined>
	/**
	 * Hand the bytes from `offset` to `visit`, chunk by chunk, until `visit`
	 * answers `true` or the log ends. The chunk is only valid for the call: the
	 * medium may fill the same buffer again for the next one, so a visitor keeps
	 * no slice of it. It lets a re-check of a long log read through one buffer
	 * instead of allocating a fresh native buffer for every megabyte, which
	 * otherwise makes the collector run on every few walks. Optional; `stream`
	 * is used when a medium has no `scan`.
	 */
	scan?(offset: number, visit: (chunk: Uint8Array) => boolean): Promise<void>
}

export interface SessionLogCoreOptions {
	readonly sessionId: SessionId
	readonly medium: LogMedium
	readonly leases: SessionLeaseStore
	readonly spills: SpillStore
	/** Clock for `ts` and turn timings. */
	readonly now?: () => number
	/**
	 * A `message` or `compaction` record whose line would exceed this many
	 * bytes spills its body first. Default {@link SESSION_RECORD_MAX_BYTES}.
	 */
	readonly spillAboveBytes?: number
	/**
	 * A `compaction` record whose summary would exceed this many bytes spills
	 * it even when under {@link spillAboveBytes}. A re-base summary should be
	 * small, so a large one is written beside the log rather than inline, which
	 * keeps the log compact and cheap to replay. Capped at `spillAboveBytes`.
	 * Default {@link COMPACTION_SPILL_ABOVE_BYTES}.
	 */
	readonly compactionSpillAboveBytes?: number
	/**
	 * Spill screened structured tool JSON and accepted structured output when
	 * their record exceeds spillAboveBytes. Default false preserves inline
	 * records. Each JSON body is limited to STRUCTURED_RESULT_MAX_BYTES.
	 */
	readonly structuredResultSpilling?: boolean
	/**
	 * Which appends are fsynced. `boundaries` (the default): the records
	 * others depend on — `session_started`, the turn lifecycle, checkpoints
	 * and decisions. `all` or `none` as named.
	 */
	readonly sync?: 'boundaries' | 'all' | 'none'
	/**
	 * Bytes of records kept in memory while the volume refuses writes (full,
	 * over quota, read-only). Past it the oldest are discarded. Default
	 * {@link DEFAULT_DEGRADED_BUFFER_BYTES}.
	 */
	readonly degradedBufferBytes?: number
}

const BOUNDARY_TYPES: ReadonlySet<string> = new Set([
	'session_started',
	'turn_started',
	'turn_paused',
	'turn_resuming',
	'turn_completed',
	'turn_failed',
	'checkpoint_written',
	'decision_requested',
	'decision_resolved',
	'decision_expired',
	'log_repaired',
])

/** Characters of a spilled message kept inline as its preview. */
const PREVIEW_CHARS = 2000
/** Added to a preview whose full body could not be written. */
const NOT_SAVED_NOTE = '[… the rest of this output could not be saved: the disk is full]'
/** Default byte bound above which a `compaction` record's summary is spilled. */
const COMPACTION_SPILL_ABOVE_BYTES = 256 * 1024

const ZERO_USAGE = {
	promptTokens: 0,
	completionTokens: 0,
	totalTokens: 0,
	cachedTokens: 0,
	cacheWriteTokens: 0,
}
const ZERO_COST = { totalCost: 0, cacheDiscount: 0, unpricedTokens: 0 }

/** Serialises a log's writes within one instance. */
class Mutex {
	#tail: Promise<void> = Promise.resolve()
	run<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.#tail.then(operation)
		this.#tail = result.then(
			() => undefined,
			() => undefined,
		)
		return result
	}
}

/**
 * The log's behaviour, shared by both backends so they cannot disagree. A
 * backend supplies the medium, the lease store and the spill store.
 */
export class SessionLogCore implements SessionLog {
	readonly sessionId: SessionId
	readonly #medium: LogMedium
	readonly #leases: SessionLeaseStore
	readonly #spills: SpillStore
	readonly #now: () => number
	readonly #spillAbove: number
	readonly #compactionSpillAbove: number
	readonly #structuredResultSpilling: boolean
	readonly #sync: 'boundaries' | 'all' | 'none'
	readonly #mutex = new Mutex()

	#chain = new SessionLogChain()
	#turns = new SessionTurnState()
	/** The holding this instance took, which it presents to renew. */
	#held: SessionLease | undefined
	/** This instance's entry in the process's held leases (`releaseHeldSessionLeases`). */
	readonly #holding: HeldSessionLease = { release: () => this.#releaseHeld() }
	/** Bytes of the log this instance has verified and applied. */
	#synced = 0
	/** What this process remembers of the log's verified prefix (see `verified-prefix.ts`). */
	#ledgerKey: string | undefined
	#torn = 0
	readonly #degradedBufferBytes: number
	/** Records accepted into the chain that the medium has not taken yet, oldest first. */
	#pending: { readonly bytes: Buffer; readonly sync: boolean }[] = []
	#pendingBytes = 0
	/** The verified chain on the medium while the in-memory chain is ahead. */
	#durableChain: SessionLogChain | undefined
	#unrecordedDrops = 0
	#degradedCause: SessionLogDegradedCause | undefined
	#droppedRecords = 0
	#droppedNoticeSent = false
	#flushedWhileDegraded = 0
	readonly #healthListeners = new Set<(change: SessionLogWriteHealth) => void>()

	constructor(options: SessionLogCoreOptions) {
		this.sessionId = options.sessionId
		this.#medium = options.medium
		this.#leases = options.leases
		this.#spills = options.spills
		if (
			options.structuredResultSpilling !== undefined &&
			typeof options.structuredResultSpilling !== 'boolean'
		) {
			throw new TypeError('structuredResultSpilling must be a boolean')
		}
		this.#structuredResultSpilling = options.structuredResultSpilling ?? false
		this.#now = options.now ?? Date.now
		this.#spillAbove = Math.min(
			options.spillAboveBytes ?? SESSION_RECORD_MAX_BYTES,
			SESSION_RECORD_MAX_BYTES,
		)
		this.#compactionSpillAbove = Math.min(
			options.compactionSpillAboveBytes ?? COMPACTION_SPILL_ABOVE_BYTES,
			this.#spillAbove,
		)
		this.#sync = options.sync ?? 'boundaries'
		this.#degradedBufferBytes = Math.max(
			0,
			options.degradedBufferBytes ?? DEFAULT_DEGRADED_BUFFER_BYTES,
		)
	}

	onWriteHealth(listener: (change: SessionLogWriteHealth) => void): () => void {
		this.#healthListeners.add(listener)
		return () => {
			this.#healthListeners.delete(listener)
		}
	}

	#notify(change: SessionLogWriteHealth): void {
		for (const listener of this.#healthListeners) {
			try {
				listener(change)
			} catch {
				// A listener that throws must not turn a survived write into a failed one.
			}
		}
	}

	/** True while records wait in memory because the volume refuses writes. */
	get degraded(): boolean {
		return this.#degradedCause !== undefined
	}

	// ── state ──

	/**
	 * Catch up with the medium: verify and apply whatever was appended since the last sync.
	 *
	 * An instance that has nothing yet (a fresh one) first asks whether this
	 * process already verified a prefix of this very log: it then re-reads and
	 * hashes every byte of that prefix, and takes it as verified only when
	 * every line's length and SHA-256 equal what was verified (no parsing, no
	 * schema check). The bytes after it, and every byte when nothing matches,
	 * are verified in full.
	 */
	async #catchUp(): Promise<void> {
		// Records waiting for the disk are ahead of it; the lease keeps others out.
		if (this.#durableChain !== undefined) return
		const size = await this.#medium.size()
		if (size === this.#synced + this.#torn && size >= this.#synced) return
		if (size < this.#synced) this.#reset()
		let ledger: VerifiedPrefix | undefined
		const key = await this.#medium.identity?.()
		this.#ledgerKey = key
		if (key !== undefined) {
			ledger = verifiedPrefixOf(key)
			if (this.#synced === 0 && this.#chain.head === null) {
				const remembered = ledger
				if (
					remembered !== undefined &&
					remembered.count > 0 &&
					remembered.sessionId === this.sessionId &&
					remembered.end <= size &&
					(await rehashPrefix(this.#medium, remembered, remembered.count))
				) {
					this.#chain = new SessionLogChain({
						head: remembered.head,
						sessionId: remembered.sessionId,
						gen: remembered.gen,
					})
					this.#turns = remembered.turns()
					this.#synced = remembered.end
				} else {
					ledger = startVerifiedPrefix(key)
				}
			}
		}
		const splitter = new LineSplitter(this.#synced)
		for await (const chunk of this.#medium.stream(this.#synced)) {
			for (const { line, offset } of splitter.push(chunk)) {
				const entry = this.#chain.accept(line, offset)
				if (this.#chain.sessionId !== this.sessionId) {
					throw new SessionLogIntegrityError(
						'session-mismatch',
						entry.pointer.seq,
						offset,
						`The log belongs to session ${this.#chain.sessionId}, not ${this.sessionId}.`,
					)
				}
				this.#turns.apply(entry.record)
				this.#synced = offset + line.byteLength
				ledger?.append(entry)
			}
		}
		this.#torn = splitter.pendingBytes
	}

	#reset(): void {
		this.#chain = new SessionLogChain()
		this.#turns = new SessionTurnState()
		this.#synced = 0
		this.#torn = 0
		this.#pending = []
		this.#pendingBytes = 0
	}

	async #requireCurrent(lease: SessionLease): Promise<void> {
		const fence = await this.#leases.fence()
		if (lease.fence !== fence) {
			const current = await this.#leases.current()
			throw new StaleSessionLeaseError(lease.fence, fence, current?.holder)
		}
	}

	/** Truncate a torn tail and record the repair. Caller holds the mutex and a current lease. */
	async #heal(lease: SessionLease): Promise<void> {
		if (this.#torn === 0) return
		const truncated = this.#torn
		await this.#medium.truncate(this.#synced, this.#synced + this.#torn)
		this.#torn = 0
		const draft = repairRecordDraft({
			truncatedBytes: truncated,
			lastGoodSeq: this.#chain.head?.seq ?? 0,
			activeTurnId: this.#turns.active?.turnId,
		})
		if (draft !== undefined) await this.#write(lease, draft)
	}

	// ── lease ──

	async claim(options: SessionLogClaimOptions): Promise<SessionLease | null> {
		if (sessionLeasesReleasedForExit()) throw new SessionLeasesReleasedError()
		// The log's own highest gen is the floor for a new fence, so lease files
		// that were lost or cleared cannot mint a fence below records already
		// written. A log that cannot be read is refused below, after the claim,
		// so that the refusal releases what it took.
		const above = await this.#mutex.run(async () => {
			await this.#catchUp().catch(() => undefined)
			return this.#chain.gen
		})
		// Renewal presents the holding this instance has; a name alone never renews.
		const lease = await this.#leases.claim(options, { renew: this.#held, above })
		if (lease === null) return null
		this.#held = lease
		trackHeldSessionLease(this.#holding)
		try {
			// A claim that was in flight when the process gave its leases back
			// must not leave a live lease behind it.
			if (sessionLeasesReleasedForExit()) throw new SessionLeasesReleasedError()
			await this.#mutex.run(async () => {
				await this.#catchUp()
				if (options.repairTornTail !== false) await this.#heal(lease)
			})
		} catch (error) {
			// A log this writer cannot append to (a broken chain, a conflict) is
			// not held: the next taker gets the same refusal instead of a wait.
			this.#held = undefined
			untrackHeldSessionLease(this.#holding)
			await this.#leases.release(lease).catch(() => undefined)
			throw error
		}
		return lease
	}

	/**
	 * In write order: a release waits for the append in flight, so it never
	 * lands between a record's fence check and its bytes.
	 */
	release(lease: SessionLease): Promise<void> {
		return this.#mutex.run(async () => {
			// One last try to save what the disk refused earlier.
			if (this.#pending.length > 0) await this.#flushPending().catch(() => undefined)
			if (this.#held?.fence === lease.fence) {
				this.#held = undefined
				untrackHeldSessionLease(this.#holding)
			}
			await this.#leases.release(lease)
		})
	}

	/** Give up this instance's holding, if it has one (`releaseHeldSessionLeases`). */
	#releaseHeld(): Promise<void> {
		return this.#mutex.run(async () => {
			const lease = this.#held
			untrackHeldSessionLease(this.#holding)
			if (lease === undefined) return
			this.#held = undefined
			await this.#leases.release(lease)
		})
	}

	lease(): Promise<SessionLease | null> {
		return this.#leases.current()
	}

	// ── writes ──

	append(lease: SessionLease, draft: SessionRecordDraft): Promise<SessionLogEntry> {
		return this.#mutex.run(async () => {
			await this.#requireCurrent(lease)
			await this.#catchUp()
			await this.#heal(lease)
			if (draft.type === 'turn_started') {
				throw new TurnRuleError('Begin a turn with beginTurn, which enforces one active turn.')
			}
			this.#checkOwnership(lease, draft)
			return this.#write(lease, draft)
		})
	}

	/**
	 * Records of an interrupted turn — one whose owner lease is gone — are
	 * refused until it is resumed or closed: a new holder does not silently
	 * continue a dead process's turn.
	 */
	#checkOwnership(lease: SessionLease, draft: SessionRecordDraft): void {
		const active = this.#turns.active
		if (active === undefined || draft.turnId !== active.turnId || active.paused) return
		if (active.ownerGen === lease.fence) return
		if (
			draft.type === 'turn_resuming' ||
			draft.type === 'turn_failed' ||
			draft.type === 'turn_completed'
		) {
			return
		}
		throw new TurnRuleError(
			`Turn ${active.turnId} was started under lease fence ${active.ownerGen} and is interrupted; resume it (turn_resuming) or close it before appending to it.`,
		)
	}

	beginTurn(
		lease: SessionLease,
		draft: TurnStartedDraft,
		options: BeginTurnOptions = {},
	): Promise<SessionLogEntry> {
		return this.#mutex.run(async () => {
			await this.#requireCurrent(lease)
			await this.#catchUp()
			await this.#heal(lease)
			const active = this.#turns.active
			if (active !== undefined) {
				const state = this.#stateFor(active, lease.fence)
				if (state !== 'interrupted' || !options.abandonInterrupted) {
					throw new TurnInProgressError({
						sessionId: this.sessionId,
						activeTurnId: active.turnId,
						state,
					})
				}
				await this.#write(
					lease,
					this.#failedDraft(
						active,
						'interrupted',
						'The process running this turn is gone; the turn was closed before the next one began.',
					),
				)
			}
			return this.#write(lease, { type: 'turn_started', ...draft } as SessionRecordDraft)
		})
	}

	abandonTurn(
		lease: SessionLease,
		turnId: TurnId,
		reason: string,
		options: AbandonTurnLogOptions = {},
	): Promise<SessionLogEntry> {
		return this.#mutex.run(async () => {
			await this.#requireCurrent(lease)
			await this.#catchUp()
			await this.#heal(lease)
			const active = this.#turns.active
			if (active === undefined || active.turnId !== turnId) {
				throw new TurnRuleError(`Turn ${turnId} is not this session's active turn.`)
			}
			const state = this.#stateFor(active, lease.fence)
			if (state === 'running') {
				throw new TurnInProgressError({ sessionId: this.sessionId, activeTurnId: turnId, state })
			}
			return this.#write(
				lease,
				this.#failedDraft(
					active,
					'abandoned',
					reason,
					options.withdrawMessages ? { [MESSAGES_WITHDRAWN_DETAIL]: true } : undefined,
				),
			)
		})
	}

	#stateFor(active: ActiveTurnRecord, fence: number): ActiveTurnState {
		if (active.paused) return 'paused'
		return active.ownerGen === fence ? 'running' : 'interrupted'
	}

	#failedDraft(
		active: ActiveTurnRecord,
		code: string,
		message: string,
		details?: Record<string, unknown>,
	): SessionRecordDraft {
		const settlement: TurnSettlement = {
			status: 'failed',
			iterations: 0,
			usage: ZERO_USAGE,
			cost: ZERO_COST,
			durationMs: Math.max(0, this.#now() - Date.parse(active.startedAt)),
			resultSource: 'model',
			abandonedTaskIds: [],
			abandonedJobIds: [],
		}
		return {
			type: 'turn_failed',
			turnId: active.turnId,
			error: message,
			failure: { code, message, retryable: false, ...(details ? { details } : {}) },
			settlement,
		} as SessionRecordDraft
	}

	/** Envelope, spill, validate, check the turn rules, write. Caller holds the mutex. */
	async #write(lease: SessionLease, draft: SessionRecordDraft): Promise<SessionLogEntry> {
		// The chain would refuse a regressed gen only after the bytes landed,
		// leaving a line no reader accepts; refuse it before writing
		// anything, a spill included.
		if (lease.fence < this.#chain.gen) {
			throw new StaleSessionLeaseError(lease.fence, this.#chain.gen)
		}
		const head = this.#chain.head
		const envelope = {
			v: SESSION_RECORD_SCHEMA_VERSION,
			id: generateRecordId(),
			sessionId: this.sessionId,
			seq: (head?.seq ?? 0) + 1,
			ts: new Date(this.#now()).toISOString(),
			prev: head,
			gen: lease.fence,
		}
		const { type, ...payload } = draft as { type: string } & Record<string, unknown>
		let candidate: Record<string, unknown> = {
			...envelope,
			type,
			...persistedUsageOf(type, payload),
		}
		candidate = await this.#spillIfLarge(candidate)
		const parsed = SessionRecordSchema.safeParse(candidate)
		if (!parsed.success) {
			throw new InvalidSessionRecordError(
				`A ${type} record is not a valid session record: ${parsed.error.issues
					.map((issue) => `${issue.path.join('.') || '(record)'}: ${issue.message}`)
					.join('; ')}`,
			)
		}
		// The candidate, not the parse output: zod may reorder or drop nothing
		// here (every schema is strict), and the bytes hashed are the bytes written.
		const record = candidate as unknown as SessionRecord
		this.#turns.check(record)
		let line: string
		try {
			line = formatSessionLogLine(record)
		} catch (error) {
			throw new InvalidSessionRecordError(
				error instanceof SessionLogLineError ? error.message : String(error),
			)
		}
		const bytes = Buffer.from(line, 'utf8')
		const sync = this.#sync === 'all' || (this.#sync === 'boundaries' && BOUNDARY_TYPES.has(type))
		const recovered = await this.#persist(bytes, sync)
		if (recovered !== undefined) {
			this.#turns.apply(recovered.record)
			return recovered
		}
		const entry = this.#chain.accept(bytes, this.#synced)
		this.#turns.apply(entry.record)
		this.#synced += bytes.byteLength
		// On the disk and fully verified: a later claim need not parse it again.
		if (this.#pending.length === 0) await this.#rememberWritten(entry)
		return entry
	}

	/** Let this process remember a record this instance just wrote and verified. */
	async #rememberWritten(entry: SessionLogEntry): Promise<void> {
		if (this.#ledgerKey === undefined) this.#ledgerKey = await this.#medium.identity?.()
		if (this.#ledgerKey === undefined) return
		const ledger =
			verifiedPrefixOf(this.#ledgerKey) ??
			(entry.pointer.seq === 1 ? startVerifiedPrefix(this.#ledgerKey) : undefined)
		ledger?.append(entry)
	}

	/**
	 * Hand a record's bytes to the medium. A volume that refuses writes (full,
	 * over quota, read-only) does not fail the record: it waits in a bounded
	 * buffer and goes out, in order, with the next record that can be written.
	 * Any other error is thrown as before. Caller holds the mutex.
	 */
	async #persist(bytes: Buffer, sync: boolean): Promise<SessionLogEntry | undefined> {
		if (this.#durableChain === undefined) {
			try {
				await this.#medium.append(bytes, this.#synced, sync)
				return undefined
			} catch (error) {
				const cause = sessionLogDegradedCause(error)
				if (cause === undefined) throw error
				this.#durableChain = new SessionLogChain({
					head: this.#chain.head,
					sessionId: this.sessionId,
					gen: this.#chain.gen,
				})
				this.#degradedCause = cause
				this.#bufferRecord(bytes, sync)
				this.#notify({
					state: 'degraded',
					cause,
					bufferedRecords: this.#pending.length,
					bufferedBytes: this.#pendingBytes,
				})
				return undefined
			}
		}
		const queued = this.#bufferRecord(bytes, sync)
		try {
			return await this.#flushPending()
		} catch (error) {
			// Only the volume refusing writes keeps the session going; anything else
			// fails this record, which must then not stay queued.
			if (sessionLogDegradedCause(error) === undefined) {
				const at = this.#pending.indexOf(queued)
				if (at !== -1) {
					this.#pending.splice(at, 1)
					this.#pendingBytes -= queued.bytes.byteLength
				}
				throw error
			}
			return undefined
		}
	}

	#bufferRecord(bytes: Buffer, sync: boolean): { readonly bytes: Buffer; readonly sync: boolean } {
		const queued = { bytes, sync }
		this.#pending.push(queued)
		this.#pendingBytes += bytes.byteLength
		let dropped = false
		// The newest record always stays, whatever the bound.
		// The first record is required even if the volume refused the session start.
		const keepStart = this.#durableChain?.head === null ? 1 : 0
		while (this.#pendingBytes > this.#degradedBufferBytes && this.#pending.length > keepStart + 1) {
			const [oldest] = this.#pending.splice(keepStart, 1)
			if (oldest === undefined) break
			this.#pendingBytes -= oldest.bytes.byteLength
			this.#droppedRecords += 1
			this.#unrecordedDrops += 1
			dropped = true
		}
		if (dropped && !this.#droppedNoticeSent && this.#degradedCause !== undefined) {
			this.#droppedNoticeSent = true
			this.#notify({
				state: 'degraded',
				cause: this.#degradedCause,
				bufferedRecords: this.#pending.length,
				bufferedBytes: this.#pendingBytes,
				dropping: true,
			})
		}
		return queued
	}

	/** Write the buffer in order, leaving a valid prefix even if a later write fails. */
	async #flushPending(): Promise<SessionLogEntry | undefined> {
		const chain = this.#durableChain
		if (chain === undefined) return
		const size = await this.#medium.size()
		if (size > chain.end) await this.#medium.truncate(chain.end, size)
		let last: SessionLogEntry | undefined
		for (;;) {
			const next = this.#pending[0]
			if (next === undefined) break
			// The pending bytes were already validated when the record was accepted.
			const record = JSON.parse(next.bytes.toString('utf8')) as SessionRecord
			if (this.#unrecordedDrops > 0 && chain.head !== null) {
				const gap = {
					v: SESSION_RECORD_SCHEMA_VERSION,
					id: generateRecordId(),
					sessionId: this.sessionId,
					ts: record.ts,
					gen: record.gen,
					type: 'log_gap',
					ignorable: true,
					seq: chain.head.seq + 1,
					prev: chain.head,
					droppedRecords: this.#unrecordedDrops,
					firstDroppedSeq: record.seq - this.#unrecordedDrops,
					lastDroppedSeq: record.seq - 1,
				}
				const bytes = Buffer.from(`${JSON.stringify(gap)}\n`, 'utf8')
				await this.#appendPendingLine(chain, bytes, this.#sync !== 'none')
				this.#unrecordedDrops = 0
			}
			const head = chain.head
			let bytes = next.bytes
			if (record.seq !== (head?.seq ?? 0) + 1 || record.prev?.sha256 !== head?.sha256) {
				// Skip links into the provisional chain are no longer valid.
				const { prevText: _prevText, ...payload } = record
				bytes = Buffer.from(
					formatSessionLogLine({ ...payload, seq: (head?.seq ?? 0) + 1, prev: head }),
					'utf8',
				)
			}
			last = await this.#appendPendingLine(chain, bytes, next.sync)
			this.#pendingBytes -= next.bytes.byteLength
			this.#flushedWhileDegraded += 1
			// Drop each durable record immediately so a retry starts after it.
			this.#pending.shift()
		}
		this.#chain = chain
		this.#synced = chain.end
		this.#durableChain = undefined
		const flushed = this.#flushedWhileDegraded
		this.#flushedWhileDegraded = 0
		const dropped = this.#droppedRecords
		this.#degradedCause = undefined
		this.#droppedRecords = 0
		this.#droppedNoticeSent = false
		this.#pendingBytes = 0
		this.#notify({ state: 'recovered', flushedRecords: flushed, droppedRecords: dropped })
		return last
	}

	async #appendPendingLine(
		chain: SessionLogChain,
		bytes: Buffer,
		sync: boolean,
	): Promise<SessionLogEntry> {
		const offset = chain.end
		await this.#medium.append(bytes, offset, sync)
		const entry = chain.accept(bytes, offset)
		if (this.#ledgerKey !== undefined) verifiedPrefixOf(this.#ledgerKey)?.append(entry)
		return entry
	}

	/**
	 * Write a message body beside the log. When the volume refuses it the body
	 * is given up (`undefined`) rather than the record,; the record's own write
	 * then meets the same refusal and degrades the log.
	 */
	async #spillOrLose(
		key: string,
		content: Parameters<SpillStore['write']>[1],
		text: string,
	): Promise<SpillRef | undefined> {
		try {
			return await this.#spills.write(key, content, text)
		} catch (error) {
			const cause = sessionLogDegradedCause(error)
			if (cause === undefined) throw error
			// The record's own write, next, finds the volume refusing and degrades the log.
			return undefined
		}
	}

	async #spillIfLarge(original: Record<string, unknown>): Promise<Record<string, unknown>> {
		const candidate = this.#structuredResultSpilling
			? await this.#spillStructuredResults(original)
			: original
		const type = candidate.type
		if (typeof type === 'string' && TOOL_INPUT_RECORD_TYPES.has(type)) {
			return this.#spillToolInputs(candidate)
		}
		if (
			type !== 'message' &&
			type !== 'message_replaced' &&
			type !== 'message_edited' &&
			type !== 'compaction' &&
			type !== 'compaction_shed' &&
			type !== 'turn_completed'
		)
			return candidate
		const size = Buffer.byteLength(`${JSON.stringify(candidate)}\n`, 'utf8')
		// A compaction summary should be small; spill it at a lower bound so a
		// single large one never sits inline and bloats the log.
		const spillAbove = type === 'compaction' ? this.#compactionSpillAbove : this.#spillAbove
		if (size <= spillAbove) return candidate
		if (type === 'compaction_shed') {
			if (!Array.isArray(candidate.messages) || candidate.messagesSpill !== undefined)
				return candidate
			const messages = candidate.messages as Message[]
			const messagesSpill = await this.#spills.write(
				`shed:${String(candidate.id)}`,
				'messages',
				JSON.stringify(messages),
			)
			// Keep the exact searchable text and tool pairing inline when they fit.
			const projected = messages.map((message) => {
				if (message.role === 'tool' && Array.isArray(message.content)) {
					return {
						...message,
						content: message.content.filter((block) => block.type === 'text'),
					}
				}
				if (message.role === 'user') return { ...message, attachments: undefined }
				return message
			})
			const record = { ...candidate, messages: projected, messagesSpill }
			return Buffer.byteLength(`${JSON.stringify(record)}\n`, 'utf8') <= this.#spillAbove
				? record
				: { ...record, messages: [] }
		}
		if (type === 'turn_completed') {
			if (typeof candidate.result !== 'string') return candidate
			const ref = await this.#spillOrLose(
				`record:${String(candidate.id)}`,
				'message',
				candidate.result,
			)
			if (ref === undefined) {
				return {
					...candidate,
					result: `${candidate.result.slice(0, PREVIEW_CHARS)}\n${NOT_SAVED_NOTE}`,
				}
			}
			const preview = `${candidate.result.slice(0, PREVIEW_CHARS)}\n[… ${ref.bytes} bytes spilled to ${ref.path}]`
			return { ...candidate, result: preview, resultSpill: ref }
		}
		if (candidate.type === 'compaction') {
			if (!Array.isArray(candidate.summary)) return candidate
			const ref = await this.#spills.write(
				`compaction:${String(candidate.compactionId)}`,
				'messages',
				JSON.stringify(candidate.summary),
			)
			return { ...candidate, summary: ref }
		}
		const content = candidate.content as Message & { toolCallId?: unknown }
		const key =
			type === 'message_replaced' || type === 'message_edited'
				? `record:${String(candidate.id)}`
				: content.role === 'tool' && typeof content.toolCallId === 'string'
					? content.toolCallId
					: `message:${String(candidate.messageId)}`
		const ref = await this.#spillOrLose(key, 'message', JSON.stringify(content))
		const text =
			typeof content.content === 'string' ? content.content : JSON.stringify(content.content)
		if (ref === undefined) {
			// The body cannot be kept: the record carries its preview alone.
			return {
				...candidate,
				content: {
					role: content.role,
					content: `${text.slice(0, PREVIEW_CHARS)}\n${NOT_SAVED_NOTE}`,
					...(typeof content.toolCallId === 'string' ? { toolCallId: content.toolCallId } : {}),
				},
			}
		}
		const preview = {
			role: content.role,
			content: `${text.slice(0, PREVIEW_CHARS)}\n[… ${ref.bytes} bytes spilled to ${ref.path}]`,
			...(typeof content.toolCallId === 'string' ? { toolCallId: content.toolCallId } : {}),
		}
		return { ...candidate, content: preview, spill: ref }
	}

	/**
	 * A record that carries tool inputs and would not fit a line: each large
	 * input goes to `tool-results/` and the record keeps a stand-in, so the
	 * person is still asked and the call is still restored on resume.
	 */
	async #spillToolInputs(candidate: Record<string, unknown>): Promise<Record<string, unknown>> {
		const sizeOf = (record: Record<string, unknown>): number =>
			Buffer.byteLength(`${JSON.stringify(record)}\n`, 'utf8')
		if (sizeOf(candidate) <= this.#spillAbove) return candidate
		const copy = structuredClone(candidate)
		const slots = toolInputSlots(copy)
		const bodies = slots.map(({ holder, key }) => JSON.stringify(holder[key]) ?? 'null')
		// Largest first, and only as many as it takes to fit.
		const order = slots.map((_, i) => i).sort((a, b) => bodies[b]!.length - bodies[a]!.length)
		for (const index of order) {
			const slot = slots[index]!
			const body = bodies[index]!
			const ref = await this.#spills.write(`input:${String(candidate.id)}:${index}`, 'text', body)
			slot.holder[slot.key] = spilledInput(ref, body)
			if (sizeOf(copy) <= this.#spillAbove) break
		}
		return copy
	}

	async #spillStructuredResults(
		candidate: Record<string, unknown>,
	): Promise<Record<string, unknown>> {
		const hasCandidate =
			candidate.type === 'tool_completed' && candidate.structuredResultJson !== undefined
		const settlement =
			candidate.type === 'turn_completed'
				? (candidate.settlement as Record<string, unknown> | undefined)
				: undefined
		const hasOutput = settlement?.structuredOutput !== undefined
		if (!hasCandidate && !hasOutput) return candidate
		// Check the original classification before removing any inline evidence.
		// Otherwise spilling could hide malformed or contradictory metadata.
		const parsed = SessionRecordSchema.safeParse(candidate)
		if (!parsed.success) throw new InvalidSessionRecordError(parsed.error.message)
		if (
			hasOutput &&
			(settlement?.status !== 'completed' || settlement.resultSource !== 'structured_output')
		) {
			throw new InvalidSessionRecordError(
				'Only a completed structured_output settlement can retain structured output.',
			)
		}
		let json: string
		try {
			json = hasCandidate
				? (candidate.structuredResultJson as string)
				: JSON.stringify(cloneJsonValue(settlement?.structuredOutput, false))
		} catch (error) {
			throw new InvalidSessionRecordError(`Structured result must be JSON-safe: ${String(error)}`)
		}
		const size = Buffer.byteLength(`${JSON.stringify(candidate)}\n`, 'utf8')
		if (size <= this.#spillAbove) return candidate
		if (Buffer.byteLength(json, 'utf8') > STRUCTURED_RESULT_MAX_BYTES) {
			throw new InvalidSessionRecordError(
				`Structured result exceeds ${STRUCTURED_RESULT_MAX_BYTES} bytes.`,
			)
		}
		// Separate from model-preview spills and from other bodies in this record.
		const field = hasCandidate ? 'structuredResult' : 'structuredOutput'
		const ref = await this.#spills.write(`record:${String(candidate.id)}:${field}`, 'text', json)
		if (hasCandidate) {
			const { structuredResultJson: _json, ...rest } = candidate
			return { ...rest, structuredResultSpill: ref }
		}
		const { structuredOutput: _output, ...rest } = settlement as Record<string, unknown>
		return { ...candidate, settlement: rest, structuredOutputSpill: ref }
	}

	// ── reads ──

	activeTurn(options: ActiveTurnOptions = {}): Promise<ActiveTurn | null> {
		return this.#mutex.run(async () => {
			await this.#catchUp()
			const active = this.#turns.active
			if (active === undefined) return null
			if (active.paused) return { ...active, state: 'paused' }
			const now = options.now ?? this.#now()
			const lease = options.lease ?? (await this.#leases.current())
			const live = options.lease !== undefined || isLeaseLive(lease, now)
			const state: ActiveTurnState =
				live && lease !== null && lease.fence === active.ownerGen ? 'running' : 'interrupted'
			return { ...active, state }
		})
	}

	head(): Promise<SessionLogHead | null> {
		return this.#mutex.run(async () => {
			await this.#catchUp()
			const pointer = this.#chain.head
			if (pointer === null) return null
			return { pointer, gen: this.#chain.gen, bytes: this.#synced }
		})
	}

	read(
		options: ReadSessionLogOptions = {},
	): AsyncGenerator<SessionLogEntry, SessionLogReadSummary> {
		return walkSessionLog(this.#medium, { ...options, sessionId: this.sessionId })
	}

	async readAll(options: ReadSessionLogOptions = {}): Promise<SessionLogRead> {
		return collect(this.read(options))
	}

	async messages(options: { readonly throughSeq?: number } = {}): Promise<Message[]> {
		const log = this
		async function* records(): AsyncGenerator<SessionRecord> {
			for await (const entry of log.read({ throughSeq: options.throughSeq })) yield entry.record
		}
		return foldSessionMessages(records(), {
			throughSeq: options.throughSeq,
			readSpill: (ref) => this.#spills.read(ref),
		})
	}

	readSpill(ref: SpillRef, options?: SpillReadOptions): Promise<string> {
		return this.#spills.read(ref, options)
	}
}

/** Drain a walk into entries plus its summary. */
export async function collect(
	walk: AsyncGenerator<SessionLogEntry, SessionLogReadSummary>,
): Promise<SessionLogRead> {
	const entries: SessionLogEntry[] = []
	for (;;) {
		const step = await walk.next()
		if (step.done) return { ...step.value, entries }
		entries.push(step.value)
	}
}

/**
 * Walk a log's bytes, verifying the chain as it goes (spec §4.1). Shared by
 * both backends and by `readSessionLog`.
 */
export async function* walkSessionLog(
	medium: Pick<LogMedium, 'size' | 'read' | 'stream' | 'identity' | 'scan'>,
	options: ReadSessionLogOptions & { readonly sessionId?: SessionId },
): AsyncGenerator<SessionLogEntry, SessionLogReadSummary> {
	const strict = (options.mode ?? 'strict') === 'strict'
	let chain: SessionLogChain
	let start = 0
	let brokeAt: SessionLogIntegrityError | undefined
	const fail = (error: SessionLogIntegrityError): void => {
		if (strict) throw error
		brokeAt = error
	}

	// A resumed read that must also vouch for the bytes before its cursor.
	let covered = 0
	let ledger: VerifiedPrefix | undefined
	if (options.after !== undefined) {
		const after = options.after
		if (!(await verifyPointer(medium, after))) {
			const error = new SessionLogIntegrityError(
				'anchor-mismatch',
				after.seq,
				after.offset,
				`The log does not hold the record the cursor names (seq ${after.seq} at byte ${after.offset}).`,
			)
			fail(error)
			return { intact: false, throughSeq: 0, head: null, tornBytes: 0, break: error }
		}
		const key = options.reverify && strict ? await medium.identity?.() : undefined
		if (key !== undefined) {
			const remembered = verifiedPrefixOf(key)
			if (
				remembered !== undefined &&
				remembered.sessionId === options.sessionId &&
				remembered.holds(after) &&
				(await rehashPrefix(medium, remembered, after.seq))
			) {
				ledger = remembered
			} else {
				// Nothing remembered, or it no longer matches: verify from byte 0 and
				// remember it, handing the caller only what follows the cursor.
				ledger = startVerifiedPrefix(key)
				covered = after.seq
			}
		}
		if (covered > 0) {
			chain = new SessionLogChain({ head: null, sessionId: options.sessionId })
		} else {
			const parsed = parseSessionLogLine(await medium.read(after.offset, after.length))
			chain = new SessionLogChain({
				head: after,
				sessionId: options.sessionId ?? parsed.record.sessionId,
				gen: parsed.record.gen,
			})
			start = after.offset + after.length
		}
	} else {
		chain = new SessionLogChain({ head: null, sessionId: options.sessionId })
		// A whole read that asked to reverify is the first of its kind: what it verifies in
		// full is remembered, so the resumed reads after it can re-check by hash.
		if (options.reverify && strict) {
			const key = await medium.identity?.()
			if (key !== undefined) ledger = verifiedPrefixOf(key) ?? startVerifiedPrefix(key)
		}
	}

	const splitter = new LineSplitter(start)
	// A resumed walk starts past its verified cursor.
	const cursor = chain.head
	const anchor = options.expectHead
	let anchorSeen =
		cursor !== null &&
		anchor !== undefined &&
		cursor.seq === anchor.seq &&
		cursor.offset === anchor.offset &&
		cursor.length === anchor.length &&
		cursor.sha256 === anchor.sha256
	let stopped = false
	outer: for await (const chunk of medium.stream(start)) {
		let lines: Generator<{ line: Uint8Array; offset: number }>
		try {
			lines = splitter.push(chunk)
			for (const { line, offset } of lines) {
				let entry: SessionLogEntry
				try {
					entry = chain.accept(line, offset)
				} catch (error) {
					if (!(error instanceof SessionLogIntegrityError)) throw error
					fail(error)
					stopped = true
					break outer
				}
				if (options.expectHead !== undefined && entry.pointer.seq === options.expectHead.seq) {
					anchorSeen = true
					const e = options.expectHead
					if (
						e.offset !== entry.pointer.offset ||
						e.length !== entry.pointer.length ||
						e.sha256 !== entry.pointer.sha256
					) {
						fail(
							new SessionLogIntegrityError(
								'anchor-mismatch',
								e.seq,
								entry.pointer.offset,
								`The record at seq ${e.seq} is not the one the anchor names; the log was altered.`,
							),
						)
						stopped = true
						break outer
					}
				}
				ledger?.append(entry)
				if (entry.pointer.seq <= covered) continue
				yield entry
				if (options.throughSeq !== undefined && entry.pointer.seq >= options.throughSeq) {
					stopped = true
					break outer
				}
			}
		} catch (error) {
			if (!(error instanceof SessionLogIntegrityError)) throw error
			fail(error)
			stopped = true
			break
		}
	}
	if (!stopped && options.expectHead !== undefined && !anchorSeen && brokeAt === undefined) {
		const e = options.expectHead
		fail(
			new SessionLogIntegrityError(
				'anchor-mismatch',
				e.seq,
				chain.end,
				`The log ends at seq ${chain.head?.seq ?? 0}, before the anchored seq ${e.seq}; it was truncated.`,
			),
		)
	}
	const pointer = chain.head
	return {
		intact: brokeAt === undefined,
		throughSeq: pointer?.seq ?? 0,
		head: pointer === null ? null : { pointer, gen: chain.gen, bytes: chain.end },
		tornBytes: stopped ? 0 : splitter.pendingBytes,
		...(brokeAt === undefined ? {} : { break: brokeAt }),
	}
}

/**
 * Keep only the persisted usage keys in the usage of a settled turn and of an ended child
 * session (see {@link persistedTokenUsage}): a usage total carries summed fields those
 * shapes do not name, and every release reads them strictly. Other records' usage (a
 * completed message's own) has its own shape and is left as it is.
 */
function persistedUsageOf(type: string, payload: Record<string, unknown>): Record<string, unknown> {
	const project = (value: unknown) =>
		value && typeof value === 'object' && !Array.isArray(value)
			? persistedTokenUsage(value as Parameters<typeof persistedTokenUsage>[0])
			: value
	if (type === 'child_session_ended' && payload.usage !== undefined) {
		return { ...payload, usage: project(payload.usage) }
	}
	const settlement = payload.settlement
	if (
		(type === 'turn_completed' || type === 'turn_failed') &&
		settlement &&
		typeof settlement === 'object' &&
		!Array.isArray(settlement) &&
		(settlement as Record<string, unknown>).usage !== undefined
	) {
		const settled = settlement as Record<string, unknown>
		return { ...payload, settlement: { ...settled, usage: project(settled.usage) } }
	}
	return payload
}
