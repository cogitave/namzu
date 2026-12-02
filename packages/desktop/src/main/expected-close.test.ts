import { expect, it } from 'vitest'
import { ExpectedRuntimeCloseError, isQuitRefusal } from './expected-close.js'

it('names the two refusals a request gets when the app is quitting, and nothing else', () => {
	expect(isQuitRefusal(new ExpectedRuntimeCloseError())).toBe(true)
	expect(isQuitRefusal(new Error('Namzu is closing.'))).toBe(true)
	expect(isQuitRefusal(new Error('That terminal is not open.'))).toBe(false)
	expect(isQuitRefusal('Namzu is closing.')).toBe(false)
})
