import { describe, expect, it } from 'vitest'

import { plainTerminalText } from './plain-terminal-text.js'

const E = '\u001b'

describe('plainTerminalText', () => {
	it('returns ordinary text, newlines and tabs untouched', () => {
		const text = 'plain\n\tindented ünïcode 日本\n'
		expect(plainTerminalText(text)).toBe(text)
	})

	it('drops colour and other CSI sequences', () => {
		expect(
			plainTerminalText(`${E}[1;32mPASS${E}[0m src/a.test.ts${E}[?25l${E}[3A${E}[38;5;12m!${E}[m`),
		).toBe('PASS src/a.test.ts!')
	})

	it('drops an OSC title and keeps the text of an OSC 8 link, with either terminator', () => {
		expect(plainTerminalText(`${E}]0;title\u0007after`)).toBe('after')
		expect(
			plainTerminalText(`see ${E}]8;;https://example.com${E}\\the docs${E}]8;;${E}\\ now`),
		).toBe('see the docs now')
		expect(plainTerminalText(`${E}]8;id=1;https://x.test\u0007link${E}]8;;\u0007`)).toBe('link')
	})

	it('drops DCS and APC strings and two-byte escapes', () => {
		expect(plainTerminalText(`a${E}Pq#0;2${E}\\b${E}_app${E}\\c${E}7d${E}(Be`)).toBe('abcde')
	})

	it('drops a sequence cut off by the end of the text', () => {
		expect(plainTerminalText(`done ${E}[3`)).toBe('done ')
		expect(plainTerminalText(`done ${E}]8;;http://x`)).toBe('done ')
		expect(plainTerminalText(`done ${E}`)).toBe('done ')
	})

	it('shows a progress bar at its final state', () => {
		const frames = ['  0%', ' 40%', ' 90%', '100% done'].map((f) => `\r${E}[K${f}`).join('')
		expect(plainTerminalText(`building${frames}\nnext`)).toBe('100% done\nnext')
	})

	it('overwrites by column when a redraw is shorter and nothing erases', () => {
		expect(plainTerminalText('downloading 100%\rdone')).toBe('doneloading 100%')
		expect(plainTerminalText(`downloading 100%\r${E}[Kdone`)).toBe('done')
	})

	it('handles erase to start and whole line', () => {
		expect(plainTerminalText(`abc${E}[2K\rz`)).toBe('z')
		expect(plainTerminalText(`abcdef\bX${E}[1K`)).toBe('      ')
	})

	it('applies backspace as a terminal would', () => {
		expect(plainTerminalText('ab\bc')).toBe('ac')
		expect(plainTerminalText('\bx')).toBe('x')
	})

	it('treats CRLF as one line break', () => {
		expect(plainTerminalText('one\r\ntwo\r\n')).toBe('one\ntwo\n')
	})

	it('drops other control characters and C1 sequences', () => {
		expect(plainTerminalText('a\u0000b\u0007c\u009b31md')).toBe('abcd')
	})

	it('lets an ESC restart a sequence and leaves a control character after a lone ESC', () => {
		expect(plainTerminalText(`${E}${E}[31mred`)).toBe('red')
		expect(plainTerminalText(`a${E}\nb`)).toBe('a\nb')
	})

	it('never leaves half of a surrogate pair after a lone ESC', () => {
		expect(plainTerminalText(`${E}\u{1F600}x`)).toBe('\u{1F600}x')
	})
})
