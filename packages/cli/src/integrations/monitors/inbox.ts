/**
 * What a session's monitors said while no turn was reading.
 *
 * The kernel delivers a monitor's events inside a running turn, on the next
 * tool result, and tells the host which ones it actually put in front of the
 * model. Everything else is the host's: an event that arrives between turns,
 * or after the last tool result of one, must reach the model some other way,
 * and must not reach it twice. This is that ledger, shared by every host that
 * owns a session (the terminal, a single-shot run, ACP), so the rule is written
 * once.
 *
 * Pure of I/O: it holds text and ids. The text is the kernel's own
 * system-event rendering (`formatMonitorEvent`, `formatMonitorEnd`,
 * `capMonitorNotifications`), with the watched command's output inside the
 * untrusted frame.
 */

import {
	type BackgroundJob,
	type MonitorEvent,
	type RuntimeContextOrigin,
	capMonitorNotifications,
	formatJobExitNotice,
	formatMonitorEnd,
	formatMonitorEvent,
} from '@namzu/sdk'

/** A monitor event with the command it watches, which the envelope names as its source. */
export type SessionMonitorEvent = MonitorEvent & { readonly command: string }

/** The envelope for one batch of a monitor's output, or one of its own notices: the kernel's own text. */
export function monitorEventText(event: SessionMonitorEvent): string {
	return formatMonitorEvent(event, event.command)
}

/** The envelope for a monitor's end: the kernel's own text. */
export function monitorEndText(
	job: BackgroundJob,
	stats: { readonly stdoutChars: number },
): string {
	return formatMonitorEnd(job, stats)
}

/** What a finished job printed, for the notice: the registry's read of it, when there is one. */
export interface JobExitOutput {
	readonly chunk: string
	readonly nextOffset: number
	readonly droppedBytes: number
}

interface Entry {
	readonly text: string
	readonly jobId: string
	/** `job-event` for what a monitor said or its end, `job-exit` for any other job's end. */
	readonly kind: RuntimeContextOrigin['kind']
	/** Whether an idle host should start a turn for it (a stop the operator asked for does not). */
	readonly wakes: boolean
}

/** What is waiting: the ids to acknowledge, the text for the model, and the typed origins to record with it. */
export interface InboxBatch {
	readonly ids: readonly string[]
	readonly text?: string
	/** One per kind present, naming the jobs; absent when nothing is waiting. */
	readonly origins?: readonly RuntimeContextOrigin[]
}

/** One origin per kind, with every job each kind names once. */
export function mergeOrigins(origins: readonly RuntimeContextOrigin[]): RuntimeContextOrigin[] {
	const byKind = new Map<RuntimeContextOrigin['kind'], Set<string>>()
	for (const origin of origins) {
		const jobs = byKind.get(origin.kind) ?? new Set<string>()
		for (const id of origin.jobIds) jobs.add(id)
		byKind.set(origin.kind, jobs)
	}
	return [...byKind].map(([kind, jobs]) => ({ kind, jobIds: [...jobs] }))
}

/** Ids remembered for "already announced" and "already delivered"; the oldest go first. */
const MAX_REMEMBERED_IDS = 4096

function remember(set: Set<string>, id: string): void {
	set.add(id)
	if (set.size > MAX_REMEMBERED_IDS) {
		const oldest = set.values().next().value
		if (oldest !== undefined) set.delete(oldest)
	}
}

export interface MonitorInbox {
	/** A batch of output, or a notice the monitor wrote. Ignored when already delivered. */
	addEvent(event: SessionMonitorEvent): void
	/** A monitor ended. `operatorStopped` ends are kept for the next turn but never wake one. */
	addEnd(job: BackgroundJob, stats: { readonly stdoutChars: number }): void
	/**
	 * Any other background job ended (a command the model ran with
	 * `run_in_background`, or another kind the registry runs). Told once, in the
	 * kernel's own notice. A stop (`status: 'killed'`) is kept for the next turn
	 * and never wakes one. A job the model already read to its end (`wait_for_job`,
	 * `job read`) is acknowledged by the kernel with the same id, before or after
	 * this call, and is then neither kept nor woken for.
	 */
	addExit(job: BackgroundJob, output?: JobExitOutput): void
	/** The kernel put these ids in front of the model; they are never offered again. */
	acknowledge(ids: readonly string[]): void
	/** Everything not yet delivered, without taking it. */
	peek(): InboxBatch
	/** Everything not yet delivered, taken: it will not be offered again. */
	take(): InboxBatch
	/** Whether anything pending should start a turn by itself. */
	wakes(): boolean
	readonly size: number
	/** Told whenever something arrives, so a waiting host looks again. */
	onChange(listener: () => void): () => void
	/**
	 * Told once about each event the first time the session hears it, whether
	 * or not a turn has already put it in front of the model: this is for the
	 * screen, which draws what the monitor said, not for delivery.
	 */
	onEvent?(listener: (event: SessionMonitorEvent) => void): () => void
}

export function createMonitorInbox(): MonitorInbox {
	const pending = new Map<string, Entry>()
	// An id the kernel acknowledged before the host's own listener saw it
	// (subscription order differs between hosts) must not be added afterwards.
	const delivered = new Set<string>()
	const listeners = new Set<() => void>()
	const eventListeners = new Set<(event: SessionMonitorEvent) => void>()
	const announced = new Set<string>()
	const changed = (): void => {
		for (const listener of [...listeners]) {
			try {
				listener()
			} catch {
				// A listener cannot make the ledger stop.
			}
		}
	}
	// Rendered and bounded exactly as the kernel bounds an in-turn delivery:
	// whole events, the middle of a pile-up announced and dropped. What is
	// handed over is therefore everything pending, so every id is taken with
	// it; the ledger never keeps back an event the text did not carry.
	const render = (): InboxBatch => {
		if (pending.size === 0) return { ids: [] }
		const byKind = new Map<RuntimeContextOrigin['kind'], Set<string>>()
		for (const entry of pending.values()) {
			const jobs = byKind.get(entry.kind) ?? new Set<string>()
			jobs.add(entry.jobId)
			byKind.set(entry.kind, jobs)
		}
		return {
			ids: [...pending.keys()],
			text: capMonitorNotifications([...pending.values()].map((entry) => entry.text).join('\n')),
			origins: [...byKind].map(([kind, jobs]) => ({ kind, jobIds: [...jobs] })),
		}
	}
	return {
		addEvent(event) {
			if (!announced.has(event.id)) {
				remember(announced, event.id)
				for (const listener of [...eventListeners]) {
					try {
						listener(event)
					} catch {
						// A screen that cannot draw an event does not stop delivery.
					}
				}
			}
			if (delivered.has(event.id)) return
			pending.set(event.id, {
				text: monitorEventText(event),
				jobId: event.jobId,
				kind: 'job-event',
				wakes: true,
			})
			changed()
		},
		addEnd(job, stats) {
			if (delivered.has(job.id)) return
			pending.set(job.id, {
				text: monitorEndText(job, stats),
				jobId: job.id,
				kind: 'job-event',
				// A stop is reported with the next turn but starts none. Expiry and
				// too-much-output also end `killed`, yet each sent a notice event
				// first, which is what wakes the host.
				wakes: job.stopReason !== 'stopped' && job.status !== 'killed',
			})
			changed()
		},
		addExit(job, output) {
			if (delivered.has(job.id)) return
			pending.set(job.id, {
				text: formatJobExitNotice(job, output),
				jobId: job.id,
				kind: 'job-exit',
				// A stop is kept for the next turn but starts none: whoever stopped it knows.
				wakes: job.status !== 'killed',
			})
			changed()
		},
		acknowledge(ids) {
			let any = false
			for (const id of ids) {
				remember(delivered, id)
				any = pending.delete(id) || any
			}
			if (any) changed()
		},
		peek: render,
		take() {
			const taken = render()
			for (const id of taken.ids) {
				remember(delivered, id)
				pending.delete(id)
			}
			return taken
		},
		wakes: () => [...pending.values()].some((entry) => entry.wakes),
		get size() {
			return pending.size
		},
		onChange(listener) {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		onEvent(listener) {
			eventListeners.add(listener)
			return () => {
				eventListeners.delete(listener)
			}
		},
	}
}
