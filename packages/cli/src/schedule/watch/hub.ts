/**
 * The daemon's subscriptions: one per active, confirmed watch job.
 *
 * The hub knows nothing about files or runs. It keeps each watch open,
 * reads the resource when the server says it changed, and hands the text to
 * the daemon (`onEvent`), which decides whether it is news. A burst of
 * updates costs at most one read in flight and one more after it. A server
 * that cannot be reached, is not the one confirmed, or does not support the
 * watch holds the job's watch with a reason and is tried again later; a
 * confirmed job is never changed by a failed subscription.
 */

import { confirmationHolds } from '../store/jobs.js'
import type { ScheduleJob } from '../types.js'

export interface WatchHandle {
	/** The resource's text now, or null when it cannot be read. Never throws. */
	read(): Promise<string | null>
	stop(): Promise<void>
}

export type WatchOpen =
	| { readonly ok: true; readonly handle: WatchHandle }
	| { readonly ok: false; readonly reason: string }

export interface WatchConnector {
	open(
		job: ScheduleJob,
		hooks: { readonly onUpdate: () => void; readonly onLost: (reason: string) => void },
	): Promise<WatchOpen>
}

export interface WatchEventInput {
	readonly jobId: string
	readonly revision: number
	/** The text read, or null when it could not be. */
	readonly text: string | null
	/** The read made when the watch opened, not one an update asked for. */
	readonly initial: boolean
}

export type WatchStatus =
	| { readonly kind: 'watching' }
	| { readonly kind: 'held'; readonly reason: string }

export interface WatchHubOptions {
	readonly connector: WatchConnector
	readonly onEvent: (input: WatchEventInput) => Promise<void>
	readonly onStatus: (jobId: string, revision: number, status: WatchStatus) => void
	readonly now: () => number
	/** How long after a failed or lost watch it is tried again. */
	readonly retryMs?: number
	/**
	 * The least time between two reads of one resource. A server that
	 * announces an update every time it is read would otherwise keep the
	 * scheduler reading; updates inside the gap are remembered and read once,
	 * when the gap has passed (at the next {@link WatchHub.sync}).
	 */
	readonly readGapMs?: number
	/** Called when an update was held back by the gap, so the daemon looks again in time. */
	readonly onDeferred?: () => void
	readonly log?: (message: string, error: string) => void
}

export const WATCH_RETRY_MS = 60_000
export const WATCH_READ_GAP_MS = 5_000
/** The most watches open at once: each is a connection, and a child process for a local server. */
export const MAX_OPEN_WATCHES = 16

interface Entry {
	readonly jobId: string
	readonly revision: number
	handle?: WatchHandle
	opening: boolean
	retryAt: number
	reading: boolean
	/** An update arrived that has not been read yet. */
	dirty: boolean
	lastReadAt: number
	closed: boolean
}

/** Whether a job is one the hub should be listening for. */
export function isWatched(job: ScheduleJob): boolean {
	return (
		job.schedule.kind === 'watch' &&
		job.watch !== undefined &&
		job.state === 'active' &&
		confirmationHolds(job)
	)
}

export class WatchHub {
	readonly #o: WatchHubOptions
	readonly #entries = new Map<string, Entry>()
	readonly #work = new Set<Promise<void>>()

	constructor(options: WatchHubOptions) {
		this.#o = options
	}

	/** The job ids with a live subscription. */
	get open(): readonly string[] {
		return [...this.#entries.values()].filter((e) => e.handle && !e.closed).map((e) => e.jobId)
	}

	/**
	 * Make the subscriptions match the jobs: open what is wanted and missing,
	 * close what is not wanted or was opened for an older revision. Returns at
	 * once; opening happens in the background (see {@link settled}).
	 */
	sync(jobs: readonly ScheduleJob[]): void {
		const wanted = new Map(jobs.filter(isWatched).map((job) => [job.id, job]))
		for (const [id, entry] of [...this.#entries]) {
			const job = wanted.get(id)
			if (!job || job.revision !== entry.revision) {
				this.#entries.delete(id)
				this.#close(entry)
			}
		}
		const now = this.#o.now()
		for (const job of wanted.values()) {
			const existing = this.#entries.get(job.id)
			if (existing && (existing.handle || existing.opening || now < existing.retryAt)) continue
			const entry: Entry = existing ?? {
				jobId: job.id,
				revision: job.revision,
				opening: false,
				retryAt: 0,
				reading: false,
				dirty: false,
				lastReadAt: Number.NEGATIVE_INFINITY,
				closed: false,
			}
			const live = [...this.#entries.values()].filter((e) => e.handle || e.opening).length
			if (live >= MAX_OPEN_WATCHES) {
				this.#entries.set(job.id, entry)
				entry.retryAt = now + (this.#o.retryMs ?? WATCH_RETRY_MS)
				this.#o.onStatus(job.id, job.revision, {
					kind: 'held',
					reason: `${MAX_OPEN_WATCHES} watches are already open; close or remove one to listen to this`,
				})
				continue
			}
			this.#entries.set(job.id, entry)
			this.#track(this.#openEntry(entry, job))
		}
		// An update held back by the gap is read as soon as the gap has passed.
		for (const entry of this.#entries.values()) {
			if (entry.handle && entry.dirty && !entry.reading && now >= entry.lastReadAt + this.#gap) {
				this.#track(this.#pump(entry))
			}
		}
	}

	/** When the earliest held-back update may be read, for the daemon's sleep. */
	nextReadDue(): number | undefined {
		let due: number | undefined
		for (const entry of this.#entries.values()) {
			if (!entry.handle || !entry.dirty) continue
			const at = entry.lastReadAt + this.#gap
			due = due === undefined ? at : Math.min(due, at)
		}
		return due
	}

	get #gap(): number {
		return this.#o.readGapMs ?? WATCH_READ_GAP_MS
	}

	/** Wait for every open and read under way. For tests, and for a clean stop. */
	async settled(): Promise<void> {
		while (this.#work.size > 0) await Promise.allSettled([...this.#work])
	}

	async closeAll(): Promise<void> {
		await this.settled()
		const entries = [...this.#entries.values()]
		this.#entries.clear()
		await Promise.all(entries.map((entry) => this.#close(entry)))
	}

	#track(work: Promise<void>): void {
		const tracked = work
			.catch((error: unknown) => {
				this.#o.log?.('a watch failed', error instanceof Error ? error.message : String(error))
			})
			.finally(() => this.#work.delete(tracked))
		this.#work.add(tracked)
	}

	async #close(entry: Entry): Promise<void> {
		entry.closed = true
		const handle = entry.handle
		entry.handle = undefined
		if (!handle) return
		try {
			await handle.stop()
		} catch {
			// The connection may already be gone.
		}
	}

	#lost(entry: Entry, reason: string): void {
		if (entry.closed) return
		const handle = entry.handle
		entry.handle = undefined
		if (handle) void handle.stop().catch(() => {})
		entry.retryAt = this.#o.now() + (this.#o.retryMs ?? WATCH_RETRY_MS)
		this.#o.onStatus(entry.jobId, entry.revision, { kind: 'held', reason })
	}

	async #openEntry(entry: Entry, job: ScheduleJob): Promise<void> {
		entry.opening = true
		let opened: WatchOpen
		try {
			opened = await this.#o.connector.open(job, {
				onUpdate: () => {
					entry.dirty = true
					if (entry.handle && !entry.reading && this.#o.now() >= entry.lastReadAt + this.#gap) {
						this.#track(this.#pump(entry))
					} else if (entry.handle) {
						this.#o.onDeferred?.()
					}
				},
				onLost: (reason) => this.#lost(entry, reason),
			})
		} catch (error) {
			opened = { ok: false, reason: error instanceof Error ? error.message : String(error) }
		} finally {
			entry.opening = false
		}
		if (entry.closed) {
			if (opened.ok) await opened.handle.stop().catch(() => {})
			return
		}
		if (!opened.ok) {
			entry.retryAt = this.#o.now() + (this.#o.retryMs ?? WATCH_RETRY_MS)
			this.#o.onStatus(entry.jobId, entry.revision, { kind: 'held', reason: opened.reason })
			return
		}
		entry.handle = opened.handle
		this.#o.onStatus(entry.jobId, entry.revision, { kind: 'watching' })
		// The resource may have changed while nothing was listening (the daemon
		// was down): the first read is compared with what was last accepted.
		await this.#pump(entry, true)
	}

	async #pump(entry: Entry, initial = false): Promise<void> {
		if (entry.closed || !entry.handle || entry.reading) return
		entry.reading = true
		try {
			let first = initial
			do {
				const handle = entry.handle
				if (!handle || entry.closed) return
				entry.dirty = false
				entry.lastReadAt = this.#o.now()
				let text: string | null
				try {
					text = await handle.read()
				} catch {
					text = null
				}
				if (entry.closed) return
				await this.#o.onEvent({
					jobId: entry.jobId,
					revision: entry.revision,
					text,
					initial: first,
				})
				first = false
				// Another update arrived while this one was read: read again only
				// when the gap since this read has passed, else leave it for the
				// next sync.
			} while (entry.dirty && !entry.closed && this.#o.now() >= entry.lastReadAt + this.#gap)
			if (entry.dirty) this.#o.onDeferred?.()
		} finally {
			entry.reading = false
		}
	}
}
