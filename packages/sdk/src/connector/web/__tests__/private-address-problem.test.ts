import { describe, expect, it } from 'vitest'

import { privateAddressProblem } from '../guarded-fetch.js'

describe('privateAddressProblem', () => {
	it('answers nothing for a name that resolves only to public addresses', async () => {
		expect(
			await privateAddressProblem('example.com', { resolve: async () => ['93.184.216.34'] }),
		).toBeUndefined()
	})

	it('names the address when any answer is inside the host, and checks a literal without resolving', async () => {
		expect(
			await privateAddressProblem('mixed.test', {
				resolve: async () => ['93.184.216.34', '10.0.0.5'],
			}),
		).toContain('10.0.0.5')
		const never = async (): Promise<readonly string[]> => {
			throw new Error('must not resolve a literal')
		}
		expect(await privateAddressProblem('169.254.169.254', { resolve: never })).toContain(
			'inside this host',
		)
		expect(await privateAddressProblem('[::1]', { resolve: never })).toContain('inside this host')
	})

	it('refuses a name that cannot be resolved or resolves to nothing', async () => {
		expect(
			await privateAddressProblem('gone.test', {
				resolve: async () => {
					throw new Error('ENOTFOUND')
				},
			}),
		).toContain('could not be resolved')
		expect(await privateAddressProblem('empty.test', { resolve: async () => [] })).toContain(
			'no addresses',
		)
	})
})
