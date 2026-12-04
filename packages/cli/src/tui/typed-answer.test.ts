import { describe, expect, it } from 'vitest'

import {
	cursorPlace,
	eraseAfter,
	eraseBefore,
	eraseWordBefore,
	insertAt,
	wrapTyped,
} from './typed-answer.js'

describe('editing a typed answer', () => {
	it('inserts and erases at the cursor, by character', () => {
		expect(insertAt('abcd', 2, 'XY')).toEqual({ text: 'abXYcd', offset: 4 })
		expect(eraseBefore('abcd', 2)).toEqual({ text: 'acd', offset: 1 })
		expect(eraseBefore('abcd', 0)).toEqual({ text: 'abcd', offset: 0 })
		expect(eraseAfter('abcd', 1)).toEqual({ text: 'acd', offset: 1 })
		expect(eraseAfter('abcd', 4)).toEqual({ text: 'abcd', offset: 4 })
	})
	it('counts an emoji with a modifier as one character', () => {
		expect(eraseBefore('a👍🏽', 2)).toEqual({ text: 'a', offset: 1 })
		expect(insertAt('a👍🏽b', 2, 'x')).toEqual({ text: 'a👍🏽xb', offset: 3 })
	})
	it('turns a pasted line break into a space', () => {
		expect(insertAt('', 0, 'a\nb\r\nc').text).toBe('a b c')
	})
	it('erases a word with the spaces after it', () => {
		expect(eraseWordBefore('one two  ', 9)).toEqual({ text: 'one ', offset: 4 })
	})
})

describe('wrapping a typed answer', () => {
	const words = Array.from({ length: 20 }, (_, i) => `word${i}`).join(' ')

	it('never drops a character: the lines rejoin to the text', () => {
		for (const columns of [8, 13, 30, 80]) {
			expect(
				wrapTyped(words, columns)
					.map((line) => line.text)
					.join(''),
			).toBe(words)
		}
	})
	it('keeps every line inside the width, with one cell left for the cursor', () => {
		for (const line of wrapTyped(words, 20)) expect(line.text.length).toBeLessThanOrEqual(19)
	})
	it('breaks at a space where it can and inside a word where it must', () => {
		expect(wrapTyped('aaa bbb ccc', 9).map((line) => line.text)).toEqual(['aaa bbb ', 'ccc'])
		expect(wrapTyped('abcdefghij', 5).map((line) => line.text)).toEqual(['abcd', 'efgh', 'ij'])
	})
	it('keeps runs of spaces as typed', () => {
		expect(wrapTyped('a  b', 20)[0]?.text).toBe('a  b')
	})
	it('is one empty line for no text', () => {
		expect(wrapTyped('', 10)).toEqual([{ text: '', start: 0, end: 0 }])
	})
})

describe('where the cursor is drawn', () => {
	it('is on the last line, after the text, when it is at the end', () => {
		const lines = wrapTyped('abcdefghij', 5)
		expect(cursorPlace(lines, 10)).toEqual({ line: 2, before: 'ij', at: '', after: '' })
	})
	it('moves to the start of the next line at a break', () => {
		const lines = wrapTyped('abcdefghij', 5)
		expect(cursorPlace(lines, 4)).toEqual({ line: 1, before: '', at: 'e', after: 'fgh' })
	})
	it('sits inside a line on its character', () => {
		const lines = wrapTyped('hello', 20)
		expect(cursorPlace(lines, 1)).toEqual({ line: 0, before: 'h', at: 'e', after: 'llo' })
	})
})
