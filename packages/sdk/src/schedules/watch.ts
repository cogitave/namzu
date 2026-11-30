/**
 * The watch kind of {@link ScheduleSpec}: a job that wakes when one resource
 * of one tool server changes. The SDK owns what a valid watch is; the host
 * owns the subscription, what it reads and how it starts a run.
 */

import { ScheduleValidationError } from './errors.js'
import type { ScheduleWatchSpec } from './types.js'

/** The shortest gap a watch may keep between two runs: one minute. */
export const SCHEDULE_WATCH_MIN_INTERVAL_MS = 60_000
/** The gap when none is given: five minutes. */
export const SCHEDULE_WATCH_DEFAULT_INTERVAL_MS = 5 * 60_000
/** Updates in one hour past which a watch pauses its job, when none is given. */
export const SCHEDULE_WATCH_DEFAULT_MAX_EVENTS_PER_HOUR = 60
/** The most a watch may be told to accept in an hour. */
export const SCHEDULE_WATCH_MAX_EVENTS_PER_HOUR = 3_600

export interface ParseWatchOptions {
	readonly server: string
	readonly uri: string
	readonly minIntervalMs?: number
	readonly maxEventsPerHour?: number
}

/** Control and hidden characters: no name or address a person confirms may carry one. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: that is the point
const UNSEEN = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁤﻿]/

/** A validated watch spec, or a {@link ScheduleValidationError} saying what to fix. */
export function parseWatchSpec(options: ParseWatchOptions): ScheduleWatchSpec {
	const server = options.server.trim()
	const uri = options.uri.trim()
	if (server === '') throw new ScheduleValidationError('a watch needs the tool server to watch', '')
	if (uri === '') throw new ScheduleValidationError('a watch needs the resource to watch', '')
	if (UNSEEN.test(server) || server.length > 128) {
		throw new ScheduleValidationError(
			'the tool server name has a control or hidden character, or is over 128 characters',
			server.slice(0, 40),
		)
	}
	if (UNSEEN.test(uri) || uri.length > 2_048) {
		throw new ScheduleValidationError(
			'the resource address has a control or hidden character, or is over 2048 characters',
			uri.slice(0, 40),
		)
	}
	const minIntervalMs = options.minIntervalMs ?? SCHEDULE_WATCH_DEFAULT_INTERVAL_MS
	if (
		!Number.isSafeInteger(minIntervalMs) ||
		minIntervalMs < SCHEDULE_WATCH_MIN_INTERVAL_MS ||
		minIntervalMs % 60_000 !== 0
	) {
		throw new ScheduleValidationError(
			'the gap between a watch’s runs must be a whole number of minutes, at least one',
			String(minIntervalMs),
		)
	}
	const maxEventsPerHour = options.maxEventsPerHour ?? SCHEDULE_WATCH_DEFAULT_MAX_EVENTS_PER_HOUR
	if (
		!Number.isSafeInteger(maxEventsPerHour) ||
		maxEventsPerHour < 1 ||
		maxEventsPerHour > SCHEDULE_WATCH_MAX_EVENTS_PER_HOUR
	) {
		throw new ScheduleValidationError(
			`the most updates a watch accepts in an hour must be a whole number from 1 to ${SCHEDULE_WATCH_MAX_EVENTS_PER_HOUR}`,
			String(maxEventsPerHour),
		)
	}
	return { kind: 'watch', server, uri, minIntervalMs, maxEventsPerHour }
}
