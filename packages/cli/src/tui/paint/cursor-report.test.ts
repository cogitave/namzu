import { afterEach, describe, expect, it, vi } from 'vitest'

import {
	CURSOR_QUERY,
	LATE_REPLY_MS,
	askCursorRow,
	cursorReplyArrived,
	cursorReplyExpected,
} from './cursor-report.js'

afterEach(() => {
	vi.useRealTimers()
	while (cursorReplyExpected()) cursorReplyArrived(1)
})

describe('asking the terminal for its cursor row', () => {
	it('writes the question and hands over the row, counted from zero', () => {
		const written: string[] = []
		const rows: number[] = []
		expect(cursorReplyExpected()).toBe(false)
		askCursorRow(
			(text) => written.push(text),
			(row) => rows.push(row),
		)
		expect(written).toEqual([CURSOR_QUERY])
		expect(cursorReplyExpected()).toBe(true)
		cursorReplyArrived(10)
		expect(rows).toEqual([9])
		expect(cursorReplyExpected()).toBe(false)
	})

	it('drops an answer that comes within the grace after the asker gave up', () => {
		vi.useFakeTimers()
		const rows: number[] = []
		const giveUp = askCursorRow(
			() => undefined,
			(row) => rows.push(row),
		)
		giveUp()
		vi.advanceTimersByTime(LATE_REPLY_MS - 1)
		// Still expected, so a slow answer is never typed into the message box.
		expect(cursorReplyExpected()).toBe(true)
		cursorReplyArrived(4)
		expect(rows).toEqual([])
		expect(cursorReplyExpected()).toBe(false)
	})

	it('stops expecting an abandoned question once the grace has passed', () => {
		vi.useFakeTimers()
		const giveUp = askCursorRow(
			() => undefined,
			() => undefined,
		)
		expect(cursorReplyExpected()).toBe(true)
		giveUp()
		vi.advanceTimersByTime(LATE_REPLY_MS)
		expect(cursorReplyExpected()).toBe(false)
	})

	it('keeps expecting a question that is still open however long it takes', () => {
		vi.useFakeTimers()
		askCursorRow(
			() => undefined,
			() => undefined,
		)
		vi.advanceTimersByTime(10 * LATE_REPLY_MS)
		expect(cursorReplyExpected()).toBe(true)
		cursorReplyArrived(1)
	})

	it('never expects more than a handful of answers from a terminal that does not speak', () => {
		for (let i = 0; i < 50; i++)
			askCursorRow(
				() => undefined,
				() => undefined,
			)
		let answers = 0
		while (cursorReplyExpected()) {
			cursorReplyArrived(1)
			answers += 1
		}
		expect(answers).toBeLessThanOrEqual(8)
	})
})
