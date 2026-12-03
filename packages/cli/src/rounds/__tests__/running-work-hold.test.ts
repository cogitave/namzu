import type { Liveness } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { GOAL_HOLD_BOUND_MS, RunningWorkHold } from '../running-work-hold.js'

const job = (
	verdict: Liveness['verdict'] = 'progressing',
	kind: Liveness['kind'] = 'job',
): Liveness => ({
	kind,
	id: 'j1',
	label: 'sleep 3600',
	verdict,
	idleSeconds: 0,
	ageSeconds: 0,
})

describe('the goal hold on running work', () => {
	it('waits while a job runs and lets go when the last one ends', () => {
		const hold = new RunningWorkHold()
		expect(hold.look([job()], 0).holding).toBe(true)
		expect(hold.look([job()], 60_000).holding).toBe(true)
		expect(hold.look([], 61_000).holding).toBe(false)
	})

	it('lets go after the bound, once, and does not hold again while the same work runs', () => {
		const hold = new RunningWorkHold()
		hold.look([job('stalled')], 0)
		expect(hold.look([job('stalled')], GOAL_HOLD_BOUND_MS - 1).holding).toBe(true)
		const out = hold.look([job('stalled')], GOAL_HOLD_BOUND_MS)
		expect(out).toMatchObject({ holding: false, justReleased: true })
		expect(out.running).toHaveLength(1)
		expect(hold.look([job('stalled')], GOAL_HOLD_BOUND_MS + 1)).toMatchObject({
			holding: false,
			justReleased: false,
		})
		// Quiet, then new work: a fresh wait.
		hold.look([], GOAL_HOLD_BOUND_MS + 2)
		expect(hold.look([job()], GOAL_HOLD_BOUND_MS + 3).holding).toBe(true)
	})

	it('does not wait for a monitor or for work reported dead', () => {
		const hold = new RunningWorkHold()
		expect(hold.look([job('waiting', 'monitor'), job('dead')], 0).holding).toBe(false)
	})
})

describe('the hold counts from the first look', () => {
	it('measures the bound from when a round is first held, and starts over after a reset', () => {
		const hold = new RunningWorkHold()
		const late = 5 * GOAL_HOLD_BOUND_MS
		expect(hold.look([job()], late).holding).toBe(true)
		expect(hold.look([job()], late + GOAL_HOLD_BOUND_MS - 1).holding).toBe(true)
		expect(hold.look([job()], late + GOAL_HOLD_BOUND_MS).justReleased).toBe(true)
		hold.reset()
		expect(hold.look([job()], late + GOAL_HOLD_BOUND_MS + 1).holding).toBe(true)
	})
})
