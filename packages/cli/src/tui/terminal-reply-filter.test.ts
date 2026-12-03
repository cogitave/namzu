import { PassThrough } from 'node:stream'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LATE_REPLY_MS, askCursorRow, cursorReplyExpected } from './paint/cursor-report.js'
import {
	ANSWER_HOLD_MS,
	CURSOR_HOLD_MS,
	SHORT_HOLD_MS,
	createTerminalReplyFilter,
	installTerminalReplyFilter,
	stripTerminalReplies,
} from './terminal-reply-filter.js'

const ESC = '\u001b'
const KITTY = `${ESC}[?0u`
const BG = `${ESC}]11;rgb:0000/0000/0000\u0007`
const BG_ST = `${ESC}]11;rgb:ffff/ffff/ffff${ESC}\\`

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => {
	vi.useRealTimers()
})

function reader(listening = false) {
	const out: string[] = []
	const state = { listening }
	const filter = createTerminalReplyFilter(
		() => {
			const released = filter.read(null)
			if (released !== null) out.push(released)
		},
		() => state.listening,
	)
	return {
		state,
		out,
		send(chunk: string) {
			const passed = filter.read(chunk)
			if (passed !== null) out.push(passed)
		},
		get text() {
			return out.join('')
		},
	}
}

describe('stripTerminalReplies', () => {
	it('removes the keyboard and background answers and nothing else', () => {
		expect(stripTerminalReplies(`a${KITTY}b${BG}c${BG_ST}d${ESC}[?27u`)).toBe('abcd')
	})
	it('leaves real keys alone, modified F-keys included', () => {
		const keys = `${ESC}[1;5R${ESC}[A${ESC}[13;5u${ESC}[200~hi${ESC}[201~${ESC}OP${ESC}b`
		expect(stripTerminalReplies(keys)).toBe(keys)
	})
})

describe('the filter', () => {
	it('drops a whole answer', () => {
		const r = reader()
		r.send(KITTY)
		r.send(BG)
		expect(r.text).toBe('')
	})

	it('drops an answer between typed keys', () => {
		const r = reader()
		r.send(`ab${KITTY}cd`)
		expect(r.text).toBe('abcd')
	})

	it.each([
		['kitty', KITTY],
		['background (BEL)', BG],
		['background (ST)', BG_ST],
	])('drops a %s answer split at every point, even right after the ESC', (_name, answer) => {
		for (let at = 1; at < answer.length; at += 1) {
			const r = reader()
			r.send(`x${answer.slice(0, at)}`)
			r.send(`${answer.slice(at)}y`)
			expect(r.text, `split at ${String(at)}`).toBe('xy')
		}
	})

	it('lets real keys through, and holds nothing for them', () => {
		const r = reader()
		r.send(`${ESC}[1;5R`)
		r.send(`${ESC}[A`)
		r.send('hello')
		expect(r.text).toBe(`${ESC}[1;5R${ESC}[Ahello`)
	})

	it('releases a held lone ESC as the Escape key when nothing follows', () => {
		const r = reader()
		r.send(ESC)
		expect(r.text).toBe('')
		vi.advanceTimersByTime(SHORT_HOLD_MS)
		expect(r.text).toBe(ESC)
	})

	it('releases a torn answer unchanged after its bound', () => {
		const r = reader()
		r.send(`${ESC}[?0`)
		vi.advanceTimersByTime(ANSWER_HOLD_MS - 1)
		expect(r.text).toBe('')
		vi.advanceTimersByTime(1)
		expect(r.text).toBe(`${ESC}[?0`)
	})

	it('passes everything while something waits for an answer', () => {
		const r = reader(true)
		r.send(KITTY)
		r.send(BG)
		expect(r.text).toBe(KITTY + BG)
	})
})

describe('on a stream', () => {
	function stream() {
		const input = new PassThrough()
		input.setEncoding('utf8')
		const undo = installTerminalReplyFilter(input)
		const seen: string[] = []
		input.on('readable', () => {
			for (;;) {
				const chunk = input.read() as string | null
				if (chunk === null) return
				seen.push(chunk)
			}
		})
		return { input, undo, seen }
	}

	it('never hands an answer to the reader, however late it comes', async () => {
		const { input, seen } = stream()
		input.write(`${ESC}[?`)
		await new Promise((resolve) => setImmediate(resolve))
		input.write('0uhi')
		await new Promise((resolve) => setImmediate(resolve))
		expect(seen.join('')).toBe('hi')
	})

	it('hands the answer over while a data listener waits for it', async () => {
		const { input, seen } = stream()
		const got: string[] = []
		const onData = (chunk: string): void => {
			got.push(chunk)
		}
		input.on('data', onData)
		input.write(KITTY)
		await new Promise((resolve) => setImmediate(resolve))
		input.off('data', onData)
		expect(got.join('')).toBe(KITTY)
		seen.length = 0
		// The data listener took it from the stream; the next answer is dropped.
		input.write(`${KITTY}k`)
		await new Promise((resolve) => setImmediate(resolve))
		expect(seen.join('')).toContain('k')
		expect(seen.join('')).not.toContain('[?0u')
	})

	it('undoes cleanly', () => {
		const { input, undo } = stream()
		const patched = input.read
		undo()
		expect(input.read).not.toBe(patched)
	})
})

describe('the cursor position answer', () => {
	it('is taken out of what the reader gets while one is expected, and handed to the asker', () => {
		const rows: number[] = []
		askCursorRow(
			() => undefined,
			(row) => rows.push(row),
		)
		const r = reader()
		r.send(`ab${ESC}[12;1Rcd`)
		expect(r.text).toBe('abcd')
		expect(rows).toEqual([11])
		expect(cursorReplyExpected()).toBe(false)
	})

	it('is a key like any other when none is expected', () => {
		const r = reader()
		r.send(`${ESC}[1;5R${ESC}[12;1R`)
		expect(r.text).toBe(`${ESC}[1;5R${ESC}[12;1R`)
	})

	it('is dropped inside the grace after the asker gave up, and a key again once the grace has passed', () => {
		vi.useRealTimers()
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
		const giveUp = askCursorRow(
			() => undefined,
			() => undefined,
		)
		giveUp()
		const r = reader()
		vi.advanceTimersByTime(LATE_REPLY_MS - 1)
		// A slow answer: taken, never typed.
		r.send(`a${ESC}[12;1Rb`)
		expect(r.text).toBe('ab')
		// The terminal stayed silent: an abandoned question stops being expected after the grace.
		askCursorRow(
			() => undefined,
			() => undefined,
		)()
		vi.advanceTimersByTime(LATE_REPLY_MS)
		expect(cursorReplyExpected()).toBe(false)
		// Shift+F3, Ctrl+F3 and a read ending in a cut sequence are keys, with no hold.
		r.send(`${ESC}[1;2R${ESC}[1;5R${ESC}[3`)
		expect(r.text).toBe(`ab${ESC}[1;2R${ESC}[1;5R${ESC}[3`)
	})

	it('waits for the rest of an answer cut in two, and lets the bytes go if it never comes', () => {
		const rows: number[] = []
		askCursorRow(
			() => undefined,
			(row) => rows.push(row),
		)
		const r = reader()
		r.send(`${ESC}[12;`)
		expect(r.text).toBe('')
		r.send('1R')
		expect(r.text).toBe('')
		expect(rows).toEqual([11])
		// Nothing outstanding any more: a cut sequence is released after the short hold.
		askCursorRow(
			() => undefined,
			() => undefined,
		)
		r.send(`${ESC}[7;`)
		vi.advanceTimersByTime(CURSOR_HOLD_MS)
		expect(r.text).toBe(`${ESC}[7;`)
		// Leave nothing expected for the next test.
		const drain = reader()
		drain.send(`${ESC}[1;1R`)
	})
})
