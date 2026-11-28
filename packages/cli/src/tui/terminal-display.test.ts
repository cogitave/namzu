import { describe, expect, it } from 'vitest'

import {
	expandTabs,
	scriptText,
	terminalDisplayText,
	withoutTerminalEscapes,
} from './terminal-display.js'

const cp = (value: number): string => String.fromCodePoint(value)

describe('terminalDisplayText', () => {
	it('keeps printable Unicode, source newlines, tabs and script joiners', () => {
		const source = `Türkçe 🙂\n\tفار${cp(0x200c)}سی 👩${cp(0x200d)}💻`
		expect(terminalDisplayText(source)).toBe(source)
	})

	it('normalizes CRLF and exposes terminal controls and deceptive formatting', () => {
		const source = [
			'a\r\nb',
			cp(0x00),
			cp(0x07),
			cp(0x08),
			cp(0x0d),
			cp(0x1b),
			cp(0x7f),
			cp(0x85),
			cp(0x9b),
			cp(0x9d),
			cp(0x9c),
			cp(0x2028),
			cp(0x2029),
			cp(0x061c),
			cp(0x200b),
			cp(0x200e),
			cp(0x200f),
			cp(0x202e),
			cp(0x2060),
			cp(0x2064),
			cp(0x2066),
			cp(0x206f),
			cp(0xfeff),
		].join('')

		expect(terminalDisplayText(source)).toBe(
			'a\nb' +
				'\\u{0000}\\u{0007}\\u{0008}\\u{000d}\\u{001b}\\u{007f}' +
				'\\u{0085}\\u{009b}\\u{009d}\\u{009c}\\u{2028}\\u{2029}' +
				'\\u{061c}\\u{200b}\\u{200e}\\u{200f}\\u{202e}' +
				'\\u{2060}\\u{2064}\\u{2066}\\u{206f}\\u{feff}',
		)
	})

	it('is idempotent, so layered render boundaries do not rewrite the view twice', () => {
		const once = terminalDisplayText(`before${cp(0x1b)}after${cp(0x202e)}`)
		expect(terminalDisplayText(once)).toBe(once)
	})
})

describe('expandTabs', () => {
	it('advances to the next tab stop line by line', () => {
		expect(expandTabs('1\t# a')).toBe('1       # a')
		expect(expandTabs('12345678\tx')).toBe('12345678        x')
		expect(expandTabs('a\tb\nc\td')).toBe('a       b\nc       d')
	})

	it('leaves a line without a tab as it is', () => {
		expect(expandTabs('plain\ntext')).toBe('plain\ntext')
	})
})

describe('scriptText', () => {
	it('spells out controls, direction overrides and zero-width characters', () => {
		const hostile = `a${cp(0x1b)}[31mb${cp(0x202e)}c${cp(0x200b)}d${cp(0x2066)}e${cp(0x7)}f`
		const shown = scriptText(hostile)
		expect(shown).toBe('a\\u{001b}[31mb\\u{202e}c\\u{200b}d\\u{2066}e\\u{0007}f')
		// biome-ignore lint/suspicious/noControlCharactersInRegex: this is the point of the test
		expect(shown).not.toMatch(/[\u0000-\u001f\u007f\u200b\u202a-\u202e\u2066-\u2069]/u)
	})

	it('puts a line break and a tab on one row', () => {
		expect(scriptText('a\r\nb\tc')).toBe('a b c')
		expect(scriptText('a\nb\tc', { newline: ' ↵ ', tab: ' ⇥ ' })).toBe('a ↵ b ⇥ c')
	})

	it('cuts at the width with an ellipsis and leaves a short text alone', () => {
		expect(scriptText('abcdefghij', { maxCells: 6 })).toBe('abcde…')
		expect(scriptText('abcdef', { maxCells: 6 })).toBe('abcdef')
		expect(scriptText('日本語日本語', { maxCells: 7 })).toBe('日本語…')
	})

	it('cuts after the controls are spelled out, so a cut never splits an escape literal in a way that hides it', () => {
		expect(scriptText(`${cp(0x1b)}${cp(0x1b)}`, { maxCells: 9 })).toBe('\\u{001b}…')
	})
})

describe('withoutTerminalEscapes', () => {
	it('removes colour codes so the live tail never shows them as text', () => {
		const line = '\u001b[32m✓\u001b[39m host.test.ts \u001b[2m(56 tests)\u001b[22m'
		expect(withoutTerminalEscapes(line)).toBe('✓ host.test.ts (56 tests)')
		expect(withoutTerminalEscapes('plain')).toBe('plain')
	})
})
