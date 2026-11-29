import { afterEach, describe, expect, it } from 'vitest'
import { MIN_PROSE_WIDTH, proseWidth, setMaxProseWidth } from './prose-width.js'

afterEach(() => setMaxProseWidth(undefined))

describe('prose width', () => {
	it('is the whole width until a cap is set', () => {
		expect(proseWidth(200)).toBe(200)
	})
	it('caps wide rows and leaves narrow ones', () => {
		setMaxProseWidth(80)
		expect(proseWidth(200)).toBe(80)
		expect(proseWidth(60)).toBe(60)
	})
	it('never goes under the minimum', () => {
		setMaxProseWidth(5)
		expect(proseWidth(200)).toBe(MIN_PROSE_WIDTH)
	})
})
