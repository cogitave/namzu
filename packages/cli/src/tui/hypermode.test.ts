/**
 * Hypermode is an independent on/off. It names itself without a level, its
 * messages say the effort stays.
 */

import { describe, expect, it } from 'vitest'

import {
	HYPERMODE_KEYWORD_TEXT,
	HYPERMODE_ROW_LABEL,
	hypermodeOffMessage,
	hypermodeOnMessage,
	hypermodeTail,
} from './hypermode.js'

describe('what the operator reads', () => {
	it('names the picker row without a level', () => {
		expect(HYPERMODE_ROW_LABEL).toBe('hypermode (workflows)')
	})

	it('says the effort stays, and mentions workflows', () => {
		expect(hypermodeOnMessage('high')).toBe(
			'Hypermode on (this conversation): workflows on every substantial task. Effort stays high.',
		)
		expect(hypermodeOnMessage(undefined)).toContain('Effort stays at the model default.')
		expect(hypermodeOnMessage(undefined, false)).toBe(
			'Hypermode on (this conversation): workflows on every substantial task.',
		)
		expect(hypermodeOffMessage(undefined, false)).toBe('Hypermode off.')
		expect(hypermodeOffMessage('low')).toBe('Hypermode off. Effort stays low.')
		expect(hypermodeOffMessage(undefined)).toBe('Hypermode off. Effort stays at the model default.')
	})

	it('tails a level line with the mode when one pick changed both', () => {
		expect(hypermodeTail(true)).toBe(' · Hypermode on')
		expect(hypermodeTail(false)).toBe(' · Hypermode off')
	})
})

describe('the one-turn keyword', () => {
	it('opts the turn into multi-agent orchestration and sends the model to the guidance', () => {
		expect(HYPERMODE_KEYWORD_TEXT).toContain('opting this turn into multi-agent orchestration')
		expect(HYPERMODE_KEYWORD_TEXT).toContain('use the `workflow` tool')
		expect(HYPERMODE_KEYWORD_TEXT).toContain('Hypermode section')
	})

	it('does not tell the model the opt-in is weak', () => {
		expect(HYPERMODE_KEYWORD_TEXT).not.toContain('only')
		expect(HYPERMODE_KEYWORD_TEXT).not.toContain('not on for the session')
	})
})
