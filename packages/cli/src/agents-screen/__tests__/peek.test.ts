import { describe, expect, it } from 'vitest'
import { lastLines, numberedAnswers } from '../peek.js'

describe('what the reply panel reads off a screen', () => {
	it('finds the last run of numbered answers and the line above it', () => {
		const rows = [
			'earlier text',
			'1. not this one',
			'',
			'Run migration 0042?',
			'  1. Yes, once',
			'❯ 2. Yes, always',
			'  3. No',
			'',
			'─────',
			'❯ ',
		]
		expect(numberedAnswers(rows)).toEqual({
			question: 'Run migration 0042?',
			options: ['Yes, once', 'Yes, always', 'No'],
		})
	})

	it('finds nothing when the numbers do not count up from 1 or there are none', () => {
		expect(numberedAnswers(['2. two', '3. three']).options).toEqual([])
		expect(numberedAnswers(['plain', 'text']).options).toEqual([])
	})

	it('cuts a secret out of an answer and a question before they can be shown', () => {
		const out = numberedAnswers([
			'Use token=abcdef123456789 here?',
			'1. Yes with password=hunter2hunter2',
		])
		expect(out.question).toBe('Use … here?')
		expect(out.options[0]).toBe('Yes with …')
	})

	it('takes the last lines of text, skipping rules, box edges and the prompt line', () => {
		expect(lastLines(['one', 'two', '', '╭──╮', '─────', '❯ typing', 'three'], 2)).toEqual([
			'two',
			'three',
		])
	})
})

describe('numbered text that is not the prompt card', () => {
	it('offers nothing for a transcript list above an approval card', () => {
		const rows = [
			'Here are the options I considered:',
			'1. Rewrite the module',
			'2. Patch the bug',
			'3. Leave it',
			'',
			'╭────────────────────────╮',
			'│ Run rm -rf build?      │',
			'│ [y] allow [a] always [n] no │',
			'╰────────────────────────╯',
			'❯ ',
		]
		expect(numberedAnswers(rows)).toEqual({ question: undefined, options: [] })
	})

	it('still reads a card whose key hint sits under the answers', () => {
		const rows = [
			'Pick one',
			'1. A',
			'2. B',
			'Enter to select · ↑/↓ to navigate · Esc to cancel',
			'❯ ',
		]
		expect(numberedAnswers(rows).options).toEqual(['A', 'B'])
	})
})

describe('a card drawn around the question', () => {
	it('reads answers inside box edges, with a pointer and a second column left out', () => {
		const rows = [
			'╭────────────────────────╮',
			'│ Run migration 0042?    │',
			'│ Migration · Enter answers │',
			'│ ›1. Yes, once          [recommended] │',
			'│  2. Yes, always           Run it now and every time │',
			'│  3. No                    Leave staging as it is │',
			'╰────────────────────────╯',
		]
		expect(numberedAnswers(rows).options).toEqual(['Yes, once', 'Yes, always', 'No'])
	})

	it('drops the transcript bullet and the status row from the last lines', () => {
		expect(lastLines(['● ok', '⏵⏵ bypass permissions on (shift+tab to cycle)'], 3)).toEqual(['ok'])
	})
})
