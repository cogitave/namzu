import { describe, expect, it } from 'vitest'
import { plainErrorText } from '../shared/plain-error.js'
import { SLOW_COMPARE_MESSAGE, unlessSlow } from './compare-reply.js'

describe('a slow read of the changes', () => {
	it('fails the pane the way it did before, with the same sentence', () => {
		let caught: unknown
		try {
			unlessSlow({ op: 'slow' })
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(Error)
		expect((caught as Error).message).toBe(SLOW_COMPARE_MESSAGE)
		expect(plainErrorText(caught, 'read the changes')).toBe(
			plainErrorText(new Error('Reading the changes took too long.'), 'read the changes'),
		)
	})

	it('passes every other answer through', () => {
		expect(unlessSlow(null)).toBeNull()
		const reply = { op: 'commits' as const, commits: [], total: 0 }
		expect(unlessSlow(reply)).toBe(reply)
	})
})
