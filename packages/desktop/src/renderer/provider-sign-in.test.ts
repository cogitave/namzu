import { expect, it } from 'vitest'
import { providerSignInRow } from './provider-sign-in.js'

it('offers sign-in, counts down while pending and clears the controls when connected', () => {
	expect(providerSignInRow(undefined, 0, 0)).toEqual({ action: 'start' })
	expect(providerSignInRow({ state: 'pending' }, 5_500, 1_000)).toEqual({
		action: 'cancel',
		seconds: 5,
	})
	expect(providerSignInRow({ state: 'pending' }, 5_500, 6_000)).toEqual({
		action: 'cancel',
		seconds: 0,
	})
	expect(providerSignInRow({ state: 'connected' }, 5_500, 2_000)).toEqual({ action: 'done' })
})

it.each(['failed', 'expired', 'cancelled'] as const)(
	'offers Retry and shows the reason after %s',
	(state) => {
		expect(providerSignInRow({ state, reason: 'Try a new request.' }, 0, 0)).toEqual({
			action: 'retry',
			reason: 'Try a new request.',
		})
	},
)
