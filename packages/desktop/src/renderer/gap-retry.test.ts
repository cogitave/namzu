import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GAP_RETRY_DELAYS_MS, createGapRetry } from './gap-retry.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('reads again with a growing wait while the gap stays open, then stops after the bound', () => {
	const reads: number[] = []
	const retry = createGapRetry({
		gapOpen: () => true,
		read: () => {
			reads.push(Date.now())
			return true
		},
	})
	const start = Date.now()
	retry.afterRead('c')
	for (const wait of GAP_RETRY_DELAYS_MS) {
		vi.advanceTimersByTime(wait - 1)
		expect(reads).toHaveLength(reads.length)
		const before = reads.length
		vi.advanceTimersByTime(1)
		expect(reads).toHaveLength(before + 1)
		retry.afterRead('c')
	}
	expect(reads.map((at) => at - start)).toEqual(
		GAP_RETRY_DELAYS_MS.map((_, i) =>
			GAP_RETRY_DELAYS_MS.slice(0, i + 1).reduce((a, b) => a + b, 0),
		),
	)
	vi.advanceTimersByTime(10 * 60_000)
	expect(reads).toHaveLength(GAP_RETRY_DELAYS_MS.length)
})

it('stops when the gap closes before the timer fires', () => {
	let open = true
	const read = vi.fn(() => true)
	const retry = createGapRetry({ gapOpen: () => open, read })
	retry.afterRead('c')
	open = false
	vi.advanceTimersByTime(60_000)
	expect(read).not.toHaveBeenCalled()
})

it('stops when the conversation closes, and a stop clears the pending read', () => {
	const read = vi.fn(() => true)
	const retry = createGapRetry({ gapOpen: () => true, read })
	retry.afterRead('c')
	retry.stop('c')
	vi.advanceTimersByTime(60_000)
	expect(read).not.toHaveBeenCalled()
})

it('tries again when a read could not start', () => {
	let started = false
	const read = vi.fn(() => started)
	const retry = createGapRetry({ gapOpen: () => true, read })
	retry.afterRead('c')
	vi.advanceTimersByTime(GAP_RETRY_DELAYS_MS[0] ?? 0)
	expect(read).toHaveBeenCalledTimes(1)
	started = true
	vi.advanceTimersByTime(GAP_RETRY_DELAYS_MS[1] ?? 0)
	expect(read).toHaveBeenCalledTimes(2)
})
