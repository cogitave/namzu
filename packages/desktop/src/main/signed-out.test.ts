import { expect, it } from 'vitest'
import { isSignedOutRefusal } from './signed-out.js'

it('reads an authentication refusal as the signed-out state', () => {
	expect(isSignedOutRefusal(new Error('Authentication failed: no credential.'), 'pals')).toBe(true)
	expect(isSignedOutRefusal(new Error('401 Unauthorized'), 'pals')).toBe(true)
})

it('keeps a network or engine failure a failure', () => {
	const refused = Object.assign(new Error('authentication request failed'), {
		code: 'ECONNREFUSED',
	})
	expect(isSignedOutRefusal(refused, 'pals')).toBe(false)
	expect(isSignedOutRefusal(new Error('The Namzu connection was closed.'), 'pals')).toBe(false)
	expect(
		isSignedOutRefusal(new Error('Update Namzu to a version that supports Pals.'), 'pals'),
	).toBe(false)
	expect(isSignedOutRefusal('nonsense', 'pals')).toBe(false)
})
