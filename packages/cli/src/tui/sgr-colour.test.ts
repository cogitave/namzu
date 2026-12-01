import { describe, expect, it } from 'vitest'

import { colourLine, colourLines, plainOf, sgrSpans, wrapColoured } from './sgr-colour.js'
import { wrapWords } from './shell-cell.js'

const ESC = '\u001b'

describe('colourLines', () => {
	it('keeps colour and drops every other escape', () => {
		const [line] = colourLines(`${ESC}[2K${ESC}[1A${ESC}]0;title\u0007${ESC}[32mok${ESC}[39m done`)
		expect(plainOf(line ?? '')).toBe('ok done')
		expect(sgrSpans(line ?? '')).toEqual([
			{ text: 'ok', style: { fg: 'green' } },
			{ text: ' done', style: {} },
		])
	})

	it('drops underline and keeps what is set with it', () => {
		const [line] = colourLines(`${ESC}[4;1;31mx${ESC}[24m`)
		expect(sgrSpans(line ?? '')[0]).toEqual({ text: 'x', style: { fg: 'red', bold: true } })
	})

	it('carries a colour across the lines it spans', () => {
		const lines = colourLines(`${ESC}[33mone\ntwo${ESC}[0m\nthree`)
		expect(sgrSpans(lines[1] ?? '')[0]).toMatchObject({ text: 'two', style: { fg: 'yellow' } })
		expect(sgrSpans(lines[2] ?? '')).toEqual([{ text: 'three', style: {} }])
	})

	it('reads 256-colour and true-colour forms', () => {
		const [line] = colourLines(`${ESC}[38;5;208ma${ESC}[38;2;1;2;3mb`)
		expect(sgrSpans(line ?? []).map((span) => span.style.fg)).toEqual([
			'ansi256(208)',
			'rgb(1,2,3)',
		])
	})

	it('never leaves a code to be drawn as text, even one cut off at the end', () => {
		for (const cut of [`ok ${ESC}`, `ok ${ESC}[3`, `ok ${ESC}]0;ti`]) {
			const shown = colourLine(cut)
			expect(shown).not.toContain('\\u{001b}')
			expect(plainOf(shown)).toBe('ok ')
		}
	})

	it('shows other control characters as text instead of obeying them', () => {
		expect(plainOf(colourLine('a\u0008b'))).toBe('a\\u{0008}b')
	})
})

describe('wrapColoured', () => {
	it('gives every row the colour its words had', () => {
		const [line] = colourLines(`${ESC}[31mred red red red ${ESC}[32mgreen green${ESC}[0m`)
		const rows = wrapColoured(line ?? '', (plain) => wrapWords(plain, 10))
		expect(rows.map(plainOf)).toEqual(['red red', 'red red', 'green', 'green'])
		for (const row of rows.slice(0, 2)) expect(sgrSpans(row)[0]?.style.fg).toBe('red')
		for (const row of rows.slice(2)) expect(sgrSpans(row)[0]?.style.fg).toBe('green')
	})

	it('wraps plain text exactly as the wrapper does', () => {
		expect(wrapColoured('aaa bbb ccc', (plain) => wrapWords(plain, 7))).toEqual(
			wrapWords('aaa bbb ccc', 7),
		)
	})
})
