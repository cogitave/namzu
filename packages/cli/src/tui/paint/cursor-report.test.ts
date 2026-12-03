import { describe, expect, it } from 'vitest'

import {
	CURSOR_QUERY,
	askCursorRow,
	cursorReplyArrived,
	cursorReplyExpected,
} from './cursor-report.js'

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

	it('drops an answer that comes after the asker gave up, and stops expecting once it has', () => {
		const rows: number[] = []
		const giveUp = askCursorRow(
			() => undefined,
			(row) => rows.push(row),
		)
		giveUp()
		// The answer is still expected, so it is never typed into the message box.
		expect(cursorReplyExpected()).toBe(true)
		cursorReplyArrived(4)
		expect(rows).toEqual([])
		expect(cursorReplyExpected()).toBe(false)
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
