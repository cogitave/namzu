/**
 * The line a run reads shortly before one of its own limits ends it.
 *
 * Without it the iteration cap and the time limit cut a run off between two
 * calls with no word to the model, which is the moment it most needs to leave
 * its work in a state someone can pick up. The line is a request, never a
 * change of limit: nothing here moves the cap or the clock.
 */

/** Where the line is due: first when the remaining share is small, again when it is smaller. */
export type BudgetNudgeStage = 0 | 1 | 2

export interface BudgetLeft {
	/** Calls left before the iteration cap, counting the one being prepared. */
	iterations?: { left: number; total: number }
	/** Milliseconds left before the time limit. */
	timeMs?: { left: number; total: number }
}

const FIRST_ITERATION_FLOOR = 5
const SECOND_ITERATION_FLOOR = 2
const FIRST_TIME_FLOOR_MS = 2 * 60_000
const SECOND_TIME_FLOOR_MS = 30_000
const FIRST_SHARE = 0.1
const SECOND_SHARE = 0.03

/**
 * The larger of the fixed floor and the share, held to half of what the
 * stage before it allowed so a short budget is not nagged from its first
 * call: a ten-call run is told at four calls left, never at the start.
 */
function threshold(total: number, floor: number, share: number, ceiling: number): number {
	return Math.min(Math.max(floor, total * share), ceiling)
}

function reached(left: number, total: number, floors: [number, number], shares: [number, number]) {
	const first = threshold(total, floors[0], shares[0], total / 2)
	const second = threshold(total, floors[1], shares[1], first / 2)
	if (left <= second) return 2
	if (left <= first) return 1
	return 0
}

/** The stage the remaining budget has reached; 0 when no limit is near or none is set. */
export function budgetNudgeStage(left: BudgetLeft): BudgetNudgeStage {
	let stage: BudgetNudgeStage = 0
	if (left.iterations && left.iterations.total > 0) {
		stage = Math.max(
			stage,
			reached(
				left.iterations.left,
				left.iterations.total,
				[FIRST_ITERATION_FLOOR, SECOND_ITERATION_FLOOR],
				[FIRST_SHARE, SECOND_SHARE],
			),
		) as BudgetNudgeStage
	}
	if (left.timeMs && Number.isFinite(left.timeMs.total) && left.timeMs.total > 0) {
		stage = Math.max(
			stage,
			reached(
				left.timeMs.left,
				left.timeMs.total,
				[FIRST_TIME_FLOOR_MS, SECOND_TIME_FLOOR_MS],
				[FIRST_SHARE, SECOND_SHARE],
			),
		) as BudgetNudgeStage
	}
	return stage
}

function duration(ms: number): string {
	const seconds = Math.max(0, Math.round(ms / 1000))
	if (seconds < 90) return `${seconds} seconds`
	return `${Math.round(seconds / 60)} minutes`
}

/** The one line: how much is left, and what to do with it. */
export function budgetNudgeText(left: BudgetLeft, stage: BudgetNudgeStage): string | null {
	if (stage === 0) return null
	const parts: string[] = []
	if (left.iterations && left.iterations.total > 0) {
		const n = Math.max(0, left.iterations.left)
		parts.push(`${n} more ${n === 1 ? 'step' : 'steps'}`)
	}
	if (left.timeMs && Number.isFinite(left.timeMs.total) && left.timeMs.total > 0) {
		parts.push(`about ${duration(left.timeMs.left)}`)
	}
	if (parts.length === 0) return null
	const urgency = stage === 2 ? 'Very little is left' : 'This run is nearing its limit'
	return `${urgency}: ${parts.join(' and ')} before it is stopped. Leave the work in a working state, write down what is unfinished, then finish. The limit does not move.`
}
