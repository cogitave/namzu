/**
 * `schedule/state/<job-id>.json`: what the daemon remembers about a job
 * between evaluations. The daemon writes while it owns the home lease; a
 * foreground run-now or park settlement takes the same lease for its state
 * transition. Operator removal can also clear pending state explicitly, so
 * callers outside those leased paths must reread before replacing a view.
 */

import { nextFireTime } from '@namzu/sdk'
import type { SchedulePaths } from '../paths.js'
import type { ScheduleJob, ScheduleJobState } from '../types.js'
import { readVersioned, writeJsonAtomic } from './atomic.js'

export function emptyState(jobId: string): ScheduleJobState {
	return {
		v: 1,
		kind: 'schedule-state',
		jobId,
		counters: { runs: 0, failures: 0, failureStreak: 0 },
	}
}

export function readState(paths: SchedulePaths, jobId: string): ScheduleJobState {
	return (
		readVersioned<ScheduleJobState>(paths.stateOf(jobId), 'schedule-state', 1) ?? emptyState(jobId)
	)
}

export function writeState(paths: SchedulePaths, state: ScheduleJobState): void {
	writeJsonAtomic(paths.stateOf(state.jobId), state)
}

/**
 * A person who resumes, edits or confirms a job is saying "try again", so the
 * run of failures that paused it (or was heading there) starts over. Only the
 * streak is cleared; the lifetime failure count stays as history.
 */
export function restartFailureStreak(paths: SchedulePaths, jobId: string): void {
	const kept = readState(paths, jobId)
	if (kept.counters.failureStreak === 0) return
	writeState(paths, { ...kept, counters: { ...kept.counters, failureStreak: 0 } })
}

/**
 * When an active job fires next: what the scheduler last computed, or — before
 * it has looked at the job — the spec's own next time. Undefined for a job
 * that is not active, or whose next time is at or after its expiry.
 */
export function nextFireOf(
	job: Pick<ScheduleJob, 'state' | 'schedule' | 'expiresAt'>,
	state: Pick<ScheduleJobState, 'nextFireAt'>,
	now = new Date(),
): string | undefined {
	if (job.state !== 'active') return undefined
	const next =
		state.nextFireAt && Date.parse(state.nextFireAt) > now.getTime()
			? state.nextFireAt
			: nextFireTime(job.schedule, now)?.toISOString()
	// A time at or after the job's expiry is not a next run.
	if (next && job.expiresAt && Date.parse(next) >= Date.parse(job.expiresAt)) return undefined
	return next
}

/** Drop optional keys whose value is undefined, so a spread can remove a field. */
export function withoutUndefined<T extends object>(value: T): T {
	return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T
}
