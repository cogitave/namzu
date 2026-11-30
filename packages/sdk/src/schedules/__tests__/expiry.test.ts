import { describe, expect, it } from 'vitest'
import { evaluateJob } from '../evaluate.js'
import { parseScheduleExpiry, parseScheduleSpec } from '../spec.js'
import type { ScheduleEvaluationJob, ScheduleSpec } from '../types.js'

const daily: ScheduleSpec = { kind: 'cron', expr: '0 3 * * *', tz: 'UTC' }

function job(over: Partial<ScheduleEvaluationJob> = {}): ScheduleEvaluationJob {
	return {
		spec: daily,
		state: 'active',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		revision: 1,
		...over,
	}
}

function at(j: ScheduleEvaluationJob, lastEvaluatedAt: string, now: string) {
	return evaluateJob({
		job: j,
		state: { lastEvaluatedAt, jobRevision: j.revision },
		now: new Date(now),
		daemon: { startedAt: new Date('2026-01-01T00:00:00Z') },
	})
}

describe('a job with an expiry', () => {
	const expiresAt = '2026-09-25T03:00:00.000Z'

	it('fires before the instant and shows no next run once the next one is at or after it', () => {
		const d = at(job({ expiresAt }), '2026-09-24T02:59:30Z', '2026-09-24T03:00:03Z')
		expect(d.fire?.scheduledFor.toISOString()).toBe('2026-09-24T03:00:00.000Z')
		expect(d.jobTransition).toBeUndefined()
		// The next 03:00 is exactly the expiry: not a run.
		expect(d.nextState.nextFireAt).toBeUndefined()
	})

	it('keeps a next run that is strictly before the instant', () => {
		const d = at(job({ expiresAt }), '2026-09-23T02:59:30Z', '2026-09-23T03:00:03Z')
		expect(d.nextState.nextFireAt?.toISOString()).toBe('2026-09-24T03:00:00.000Z')
	})

	it('never fires the occurrence that falls exactly on the instant, and expires the job', () => {
		const d = at(job({ expiresAt }), '2026-09-25T02:59:30Z', '2026-09-25T03:00:00Z')
		expect(d.fire).toBeUndefined()
		expect(d.skip).toEqual([])
		expect(d.jobTransition).toBe('expired')
		expect(d.nextState.nextFireAt).toBeUndefined()
	})

	it('does not expire one millisecond before the instant', () => {
		const d = at(job({ expiresAt }), '2026-09-25T02:59:00Z', '2026-09-25T02:59:59.999Z')
		expect(d.jobTransition).toBeUndefined()
		expect(d.fire).toBeUndefined()
	})

	it('does not catch up an occurrence that was missed before the instant', () => {
		// The scheduler was down over 03:00 on the 24th and 25th, and comes back on the 26th.
		const d = at(job({ expiresAt }), '2026-09-24T02:00:00Z', '2026-09-26T10:00:00Z')
		expect(d.fire).toBeUndefined()
		expect(d.jobTransition).toBe('expired')
		expect(d.skip).toEqual([
			{
				scheduledFor: new Date('2026-09-24T03:00:00.000Z'),
				reason: 'job-expired',
				count: 1,
			},
		])
	})

	it('expires a paused or unconfirmed job the same way', () => {
		for (const state of ['paused', 'pending-confirmation'] as const) {
			const d = at(job({ expiresAt, state }), '2026-09-25T02:00:00Z', '2026-09-25T04:00:00Z')
			expect(d.jobTransition).toBe('expired')
			expect(d.fire).toBeUndefined()
		}
	})

	it('leaves an expired job alone', () => {
		const d = at(
			job({ expiresAt, state: 'expired' }),
			'2026-09-25T04:00:00Z',
			'2026-09-26T04:00:00Z',
		)
		expect(d.jobTransition).toBeUndefined()
		expect(d.fire).toBeUndefined()
	})

	it('a job without an expiry behaves as before', () => {
		const d = at(job(), '2026-09-25T02:59:30Z', '2026-09-25T03:00:03Z')
		expect(d.fire).toBeDefined()
		expect(d.jobTransition).toBeUndefined()
	})

	it('a one-shot that expires before its time never runs', () => {
		const oneShot: ScheduleSpec = { kind: 'at', at: '2026-09-25T12:00:00.000Z' }
		const d = at(job({ spec: oneShot, expiresAt }), '2026-09-25T02:00:00Z', '2026-09-26T00:00:00Z')
		expect(d.fire).toBeUndefined()
		expect(d.jobTransition).toBe('expired')
	})

	it('an expiry in a New York week follows the instant, not the wall clock, across DST', () => {
		// 2026-11-01 is the fall-back day in New York: 01:30 happens twice.
		const ny: ScheduleSpec = { kind: 'cron', expr: '30 1 * * *', tz: 'America/New_York' }
		const box = '2026-11-01T06:00:00.000Z' // 01:00 EST, after both 01:30s
		const first = at(
			job({ spec: ny, expiresAt: box }),
			'2026-11-01T05:29:00Z',
			'2026-11-01T05:30:03Z',
		)
		expect(first.fire?.scheduledFor.toISOString()).toBe('2026-11-01T05:30:00.000Z')
		const after = at(
			job({ spec: ny, expiresAt: box }),
			'2026-11-01T05:30:03Z',
			'2026-11-01T06:00:00Z',
		)
		expect(after.jobTransition).toBe('expired')
	})
})

describe('parseScheduleExpiry', () => {
	const now = new Date('2026-09-23T10:00:00Z')
	const spec = parseScheduleSpec('0 3 * * *', { now, tz: 'UTC' })

	it('rewrites a relative time to an absolute instant at creation', () => {
		expect(parseScheduleExpiry('in 7d', spec, { now, tz: 'UTC' })).toBe('2026-09-30T10:00:00.000Z')
	})

	it('reads a local time in the zone, with or without `at`', () => {
		const tz = 'America/New_York'
		expect(parseScheduleExpiry('at 2026-10-01 17:00', spec, { now, tz })).toBe(
			'2026-10-01T21:00:00.000Z',
		)
		expect(parseScheduleExpiry('2026-10-01 17:00', spec, { now, tz })).toBe(
			'2026-10-01T21:00:00.000Z',
		)
		expect(parseScheduleExpiry('2026-10-01T17:00:00+02:00', spec, { now, tz })).toBe(
			'2026-10-01T15:00:00.000Z',
		)
	})

	it('takes the earlier of two instants in the repeated hour and refuses the skipped one', () => {
		const tz = 'America/New_York'
		const later = new Date('2026-10-20T10:00:00Z')
		expect(parseScheduleExpiry('2026-11-01 01:30', spec, { now: later, tz })).toBe(
			'2026-11-01T05:30:00.000Z',
		)
		expect(() =>
			parseScheduleExpiry('2026-03-08 02:30', spec, { now: new Date('2026-03-01T00:00:00Z'), tz }),
		).toThrow(/does not exist in America\/New_York/)
	})

	it('refuses a past time, a repeating schedule and nonsense', () => {
		expect(() => parseScheduleExpiry('at 2026-09-01 10:00', spec, { now, tz: 'UTC' })).toThrow(
			/^expires: /,
		)
		expect(() => parseScheduleExpiry('every 1h', spec, { now, tz: 'UTC' })).toThrow(
			/not a repeating schedule|expires/,
		)
		expect(() => parseScheduleExpiry('0 3 * * *', spec, { now, tz: 'UTC' })).toThrow()
		expect(() => parseScheduleExpiry('', spec, { now, tz: 'UTC' })).toThrow(/needs a time/)
	})

	it('must be after the first run', () => {
		// The first 03:00 is 2026-09-24T03:00Z.
		expect(() => parseScheduleExpiry('at 2026-09-24 03:00', spec, { now, tz: 'UTC' })).toThrow(
			/not after the first run/,
		)
		expect(() => parseScheduleExpiry('at 2026-09-24 02:00', spec, { now, tz: 'UTC' })).toThrow(
			/not after the first run/,
		)
		expect(parseScheduleExpiry('at 2026-09-24 03:01', spec, { now, tz: 'UTC' })).toBe(
			'2026-09-24T03:01:00.000Z',
		)
	})
})
