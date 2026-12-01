/**
 * The rate limit of a watch: how many updates it accepted in the current
 * hour. A watch that is told faster than its limit is a loop or an attack,
 * not news, and its job is paused with the reason.
 */

import type { ScheduleWatchState } from '../types.js'

const HOUR_MS = 60 * 60_000

export function countUpdate(
	current: ScheduleWatchState['window'],
	now: number,
	maxPerHour: number,
): { readonly window: NonNullable<ScheduleWatchState['window']>; readonly over: boolean } {
	const started = current ? Date.parse(current.startedAt) : Number.NaN
	const fresh = !current || !Number.isFinite(started) || now - started >= HOUR_MS || now < started
	const window = fresh
		? { startedAt: new Date(now).toISOString(), count: 1 }
		: {
				startedAt: (current as NonNullable<typeof current>).startedAt,
				count: (current as NonNullable<typeof current>).count + 1,
			}
	return { window, over: window.count > maxPerHour }
}
