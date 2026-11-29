/**
 * What the daemon does with a watch's updates, apart from holding the
 * subscriptions (`../watch/hub.ts`) and from running anything (the daemon's
 * dispatch, unchanged: a watch run is a queued occurrence like any other,
 * with the trigger `event`).
 *
 * Every function here runs inside the daemon's serialized state section.
 */

import { createHash } from 'node:crypto'
import type { ScheduleWatchSpec } from '@namzu/sdk'
import { sanitizeLine } from '../../integrations/notifications/desktop/sanitize.js'
import type { SchedulePaths } from '../paths.js'
import { isClaimed } from '../store/claims.js'
import { appendHistory } from '../store/history.js'
import { confirmationHolds, readJob, updateJob } from '../store/jobs.js'
import { readState, withoutUndefined, writeState } from '../store/state.js'
import type { ScheduleJob, ScheduleJobState, ScheduleWatchState } from '../types.js'
import { capPayload, contentDigest, writeWatchEvent } from '../watch/event.js'
import type { WatchEventInput, WatchStatus } from '../watch/hub.js'
import { countUpdate } from '../watch/limit.js'

export type WatchUpdateOutcome =
	| { readonly kind: 'ignored' }
	| { readonly kind: 'baseline' }
	| { readonly kind: 'unchanged' }
	| { readonly kind: 'accepted' }
	| { readonly kind: 'paused'; readonly reason: string }

function watchSpec(job: ScheduleJob): ScheduleWatchSpec | undefined {
	return job.schedule.kind === 'watch' ? job.schedule : undefined
}

/** Which resource a job's watch state belongs to: server name, resource and pinned definition. */
export function watchSourceKey(job: ScheduleJob): string | undefined {
	const spec = watchSpec(job)
	if (!spec) return undefined
	return createHash('sha256')
		.update(`${spec.server}\0${spec.uri}\0${job.watch?.serverDigest ?? ''}`)
		.digest('hex')
		.slice(0, 16)
}

/**
 * The watch state that may be used for this job: what was kept for another
 * source (the job was edited to another resource or server) is dropped, apart
 * from the live status, and the rest is stamped with the current source.
 */
function currentWatchState(job: ScheduleJob, state: ScheduleJobState): ScheduleWatchState {
	const source = watchSourceKey(job)
	const kept = state.watch ?? {}
	if (kept.source === source) return kept
	return { ...(kept.status ? { status: kept.status } : {}), ...(source ? { source } : {}) }
}

/**
 * Decide what one read of the resource means. The marker is the digest of
 * the content last accepted: a read that matches it is not news (a restart,
 * a duplicate notification, a server that says "updated" and changed
 * nothing), the first read of a watch only sets it, and anything else is an
 * update to run for, counted against the hour's limit.
 */
export function acceptWatchUpdate(
	paths: SchedulePaths,
	input: WatchEventInput,
	now: number,
): WatchUpdateOutcome {
	const job = readJob(paths, input.jobId)
	const spec = job ? watchSpec(job) : undefined
	if (!job || !spec || job.revision !== input.revision) return { kind: 'ignored' }
	if (job.state !== 'active' || !confirmationHolds(job)) return { kind: 'ignored' }
	const state = readState(paths, job.id)
	const watch: ScheduleWatchState = currentWatchState(job, state)
	const at = new Date(now).toISOString()
	const digest = input.text === null ? undefined : contentDigest(input.text)

	if (input.initial) {
		if (digest === undefined) return { kind: 'ignored' }
		if (!watch.lastSeen) {
			writeState(paths, { ...state, watch: { ...watch, lastSeen: { digest, at } } })
			return { kind: 'baseline' }
		}
	}
	if (digest !== undefined && watch.lastSeen?.digest === digest) return { kind: 'unchanged' }

	const { window, over } = countUpdate(watch.window, now, spec.maxEventsPerHour)
	if (over) {
		const reason = `${window.count} updates to ${spec.uri} in an hour, more than the ${spec.maxEventsPerHour} it is allowed; resume it with namzu schedule resume ${job.name} once the source settles`
		updateJob(paths, job.id, job.revision, (j) => ({
			...j,
			state: 'paused',
			pausedAt: at,
			pausedBy: 'auto-event-rate',
		}))
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'job',
			at,
			action: 'paused',
			by: 'auto-event-rate',
			detail: reason,
		})
		writeState(
			paths,
			withoutUndefined({
				...state,
				watch: { ...watch, pending: undefined, window: undefined },
			}),
		)
		return { kind: 'paused', reason }
	}

	const capped = input.text === null ? undefined : capPayload(input.text)
	const pending: NonNullable<ScheduleWatchState['pending']> = {
		count: (watch.pending?.count ?? 0) + 1,
		firstAt: watch.pending?.firstAt ?? at,
		lastAt: at,
		...(capped
			? { payload: capped.payload, ...(capped.truncated ? { truncated: true as const } : {}) }
			: { unreadable: true as const }),
	}
	writeState(
		paths,
		withoutUndefined({
			...state,
			watch: {
				...watch,
				window,
				pending,
				...(digest !== undefined ? { lastSeen: { digest, at } } : {}),
			},
		}),
	)
	return { kind: 'accepted' }
}

/**
 * When the gap since the last event run has passed and nothing of this job is
 * queued or running, turn the accepted updates into one queued occurrence:
 * its update is written to its own file first, then the job's state names it.
 * Returns the state to write, and whether it queued.
 */
export function promoteWatchRun(
	paths: SchedulePaths,
	job: ScheduleJob,
	stored: ScheduleJobState,
	now: number,
	busy: boolean,
): ScheduleJobState {
	const spec = watchSpec(job)
	if (!spec) return stored
	// Kept for another resource: never run under this one's label.
	const state =
		stored.watch && stored.watch.source !== watchSourceKey(job)
			? { ...stored, watch: currentWatchState(job, stored) }
			: stored
	const pending = state.watch?.pending
	if (!pending || busy || state.queued || state.activeRun) return state
	if (job.state !== 'active' || !confirmationHolds(job)) return state
	if (job.expiresAt && now >= Date.parse(job.expiresAt)) return state
	const last = state.watch?.lastRunAt ? Date.parse(state.watch.lastRunAt) : Number.NaN
	if (Number.isFinite(last) && now >= last && now - last < spec.minIntervalMs) return state
	let stamp = now
	while (isClaimed(paths, job.id, String(stamp))) stamp++
	const key = String(stamp)
	const at = new Date(now).toISOString()
	writeWatchEvent(paths, {
		v: 1,
		kind: 'schedule-watch-event',
		jobId: job.id,
		key,
		server: spec.server,
		uri: spec.uri,
		count: pending.count,
		firstAt: pending.firstAt,
		lastAt: pending.lastAt,
		...(pending.payload !== undefined ? { payload: pending.payload } : {}),
		...(pending.truncated ? { truncated: true } : {}),
		...(pending.unreadable ? { unreadable: true } : {}),
	})
	return {
		...state,
		queued: { key, scheduledFor: pending.lastAt, trigger: 'event', queuedAt: at },
		watch: withoutUndefined({ ...state.watch, pending: undefined, lastRunAt: at }),
	}
}

/** When the next promotion is due, for the daemon's sleep; undefined when none waits. */
export function watchPromotionDue(job: ScheduleJob, state: ScheduleJobState): number | undefined {
	const spec = watchSpec(job)
	if (!spec || !state.watch?.pending || !state.watch.lastRunAt) return undefined
	return Date.parse(state.watch.lastRunAt) + spec.minIntervalMs
}

/**
 * Remember whether a job's watch is live. Returns the reason when a hold is
 * new (the status was not already held for it), so it is told once.
 */
export function recordWatchStatus(
	paths: SchedulePaths,
	jobId: string,
	revision: number,
	status: WatchStatus,
	now: number,
): string | undefined {
	const job = readJob(paths, jobId)
	if (!job || job.revision !== revision || !watchSpec(job)) return undefined
	const state = readState(paths, jobId)
	const was = state.watch?.status
	// A reason can quote what a tool server said: made safe before it is stored, shown or notified.
	const reason = status.kind === 'held' ? sanitizeLine(status.reason, 300) : undefined
	if (was?.kind === status.kind && was.reason === reason) return undefined
	writeState(paths, {
		...state,
		watch: {
			...state.watch,
			status: { kind: status.kind, ...(reason ? { reason } : {}), at: new Date(now).toISOString() },
		},
	})
	if (!reason) return undefined
	appendHistory(paths, jobId, {
		v: 1,
		kind: 'job',
		at: new Date(now).toISOString(),
		action: 'blocked',
		by: 'daemon',
		detail: `its watch is on hold: ${reason}`,
	})
	return reason
}
