import { describe, expect, it } from 'vitest'
import { describeSchedule } from '../describe.js'
import { evaluateJob } from '../evaluate.js'
import { ScheduleValidationError, parseWatchSpec } from '../index.js'
import { countOccurrences, nextFireTime, previousFireTime } from '../next-fire.js'
import { parseScheduleExpiry } from '../spec.js'
import type { ScheduleEvaluationJob, ScheduleWatchSpec } from '../types.js'

const watch: ScheduleWatchSpec = parseWatchSpec({ server: 'tickets', uri: 'tickets://open' })
const at = (iso: string): Date => new Date(iso)

function job(over: Partial<ScheduleEvaluationJob> = {}): ScheduleEvaluationJob {
	return {
		spec: watch,
		state: 'active',
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		revision: 1,
		...over,
	}
}

describe('a watch spec', () => {
	it('is validated with defaults', () => {
		expect(watch).toEqual({
			kind: 'watch',
			server: 'tickets',
			uri: 'tickets://open',
			minIntervalMs: 300_000,
			maxEventsPerHour: 60,
		})
	})

	it.each([
		[{ server: '', uri: 'x://y' }],
		[{ server: 's', uri: '  ' }],
		[{ server: 's', uri: 'x://y\u202e' }],
		[{ server: 's\nt', uri: 'x://y' }],
		[{ server: 's', uri: 'x://y', minIntervalMs: 30_000 }],
		[{ server: 's', uri: 'x://y', minIntervalMs: 90_000 }],
		[{ server: 's', uri: 'x://y', maxEventsPerHour: 0 }],
		[{ server: 's', uri: 'x://y', maxEventsPerHour: 1.5 }],
		[{ server: 's', uri: 'x://y', maxEventsPerHour: 100_000 }],
	])('refuses %j', (options) => {
		expect(() => parseWatchSpec(options)).toThrow(ScheduleValidationError)
	})

	it('has no time: nothing next, nothing before, nothing counted', () => {
		expect(nextFireTime(watch, at('2026-01-02T00:00:00Z'))).toBeNull()
		expect(previousFireTime(watch, at('2026-01-02T00:00:00Z'))).toBeNull()
		expect(countOccurrences(watch, at('2026-01-01T00:00:00Z'), at('2026-02-01T00:00:00Z'))).toEqual(
			{
				count: 0,
				capped: false,
			},
		)
	})

	it('is described in words that name the server, the resource and the limits', () => {
		const text = describeSchedule(watch)
		expect(text).toContain('tickets://open')
		expect(text).toContain('tickets')
		expect(text).toContain('5 minutes')
		expect(text).toContain('60 updates an hour')
	})

	it('never fires from the clock, and still ends at its time box', () => {
		const idle = evaluateJob({
			job: job(),
			state: { lastEvaluatedAt: '2026-01-01T00:00:00.000Z', jobRevision: 1 },
			now: at('2026-03-01T00:00:00Z'),
			daemon: { startedAt: at('2026-01-01T00:00:00Z') },
		})
		expect(idle.fire).toBeUndefined()
		expect(idle.missed).toBeUndefined()
		expect(idle.nextState.nextFireAt).toBeUndefined()
		const boxed = evaluateJob({
			job: job({ expiresAt: '2026-02-01T00:00:00.000Z' }),
			state: { lastEvaluatedAt: '2026-01-01T00:00:00.000Z', jobRevision: 1 },
			now: at('2026-03-01T00:00:00Z'),
			daemon: { startedAt: at('2026-01-01T00:00:00Z') },
		})
		expect(boxed.jobTransition).toBe('expired')
	})

	it('takes a time box without a first run to compare to', () => {
		expect(parseScheduleExpiry('in 7d', watch, { now: at('2026-01-01T00:00:00Z') })).toBe(
			'2026-01-08T00:00:00.000Z',
		)
	})
})
