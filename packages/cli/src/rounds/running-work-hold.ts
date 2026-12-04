/**
 * How long an automatic goal round waits for the session's running agents and
 * jobs before it starts anyway.
 *
 * A goal round started while a build, an agent or a workflow is still going
 * spends a turn asking about work whose result has not come yet. So the round
 * waits for the last piece of work to end (the screen wakes the goal driver
 * then). A job that never ends must not hold the goal for ever: after
 * {@link GOAL_HOLD_BOUND_MS} the hold lets go and stays let go until nothing is
 * running again, and the model sees what is still going in the outstanding-work
 * note that every request carries.
 *
 * The bound counts from the first look, which the screen makes only when a goal
 * round wants to start. Pure over the clock it is handed.
 */

import type { Liveness } from '@namzu/sdk'

/** The longest a goal round waits for running work: ten minutes. */
export const GOAL_HOLD_BOUND_MS = 10 * 60_000

/**
 * Whether an item is work the goal should wait for. A monitor waits for events
 * by design and an item reported dead has ended without a result, so neither
 * can be waited for.
 */
export function goalWaitsFor(item: Liveness): boolean {
	return item.kind !== 'monitor' && item.verdict !== 'dead'
}

export interface RunningWorkHoldState {
	/** The round should wait. */
	readonly holding: boolean
	/** The wait ran out on this look: the round starts although work is running. */
	readonly justReleased: boolean
	/** What is still going and was waited for. */
	readonly running: readonly Liveness[]
}

export class RunningWorkHold {
	private since: number | undefined
	private released = false

	constructor(private readonly boundMs: number = GOAL_HOLD_BOUND_MS) {}

	/** Forget the wait: no goal round wants to start any more. */
	reset(): void {
		this.since = undefined
		this.released = false
	}

	look(items: readonly Liveness[], now: number): RunningWorkHoldState {
		const running = items.filter(goalWaitsFor)
		if (running.length === 0) {
			this.since = undefined
			this.released = false
			return { holding: false, justReleased: false, running }
		}
		if (this.released) return { holding: false, justReleased: false, running }
		this.since ??= now
		if (now - this.since >= this.boundMs) {
			this.released = true
			return { holding: false, justReleased: true, running }
		}
		return { holding: true, justReleased: false, running }
	}
}
