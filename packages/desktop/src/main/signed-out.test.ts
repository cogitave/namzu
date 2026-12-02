import { expect, it } from 'vitest'
import { isSignedOutRefusal } from './signed-out.js'

it('reads an authentication refusal as the signed-out state', () => {
	expect(isSignedOutRefusal(new Error('Authentication failed: sign in first.'), 'pals')).toBe(true)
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

it('keeps a credential storage or permission fault a fault', () => {
	for (const message of [
		'credential directory must be a real directory',
		'icacls.exe could not secure C:\\Users\\a\\.namzu: namzu will not keep a credential in a file it cannot prove is private',
		'Credential store is locked',
		'unauthorized credential directory access',
		'C:\\h\\pals grants access to an account other than yours (the local Administrator account (LA)) \u2014 refusing to keep a credential there.',
	])
		expect(isSignedOutRefusal(new Error(message), 'pals')).toBe(false)
})
