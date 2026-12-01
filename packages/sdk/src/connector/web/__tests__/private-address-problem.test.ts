import { describe, expect, it } from 'vitest'

import { privateAddressProblem, proxyConfigured } from '../guarded-fetch.js'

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

	it('behind a proxy a name this machine cannot resolve is not a refusal, but a private answer or literal still is', async () => {
		const gone = async (): Promise<readonly string[]> => {
			throw new Error('ENOTFOUND')
		}
		expect(
			await privateAddressProblem('inside.corp.test', { resolve: gone, proxied: true }),
		).toBeUndefined()
		expect(await privateAddressProblem('127.0.0.1', { resolve: gone, proxied: true })).toContain(
			'inside this host',
		)
		expect(
			await privateAddressProblem('local.test', {
				resolve: async () => ['10.1.2.3'],
				proxied: true,
			}),
		).toContain('10.1.2.3')
	})

	it('reads a proxy from the environment in either spelling', () => {
		expect(proxyConfigured({})).toBe(false)
		expect(proxyConfigured({ HTTPS_PROXY: ' ' })).toBe(false)
		expect(proxyConfigured({ https_proxy: 'http://p:3128' })).toBe(true)
		// A value the CLI's own connection setup ignores does not count as a proxy.
		expect(proxyConfigured({ ALL_PROXY: 'socks5://p:1080' })).toBe(false)
		expect(proxyConfigured({ HTTPS_PROXY: 'socks5://p:1080' })).toBe(false)
		expect(proxyConfigured({ HTTPS_PROXY: 'http://p:3128' })).toBe(true)
		// A host on NO_PROXY goes direct, so nothing resolves it for us.
		const env = { HTTPS_PROXY: 'http://p:3128', NO_PROXY: 'corp.example,.lan' }
		expect(proxyConfigured(env, 'api.corp.example')).toBe(false)
		expect(proxyConfigured(env, 'x.lan')).toBe(false)
		expect(proxyConfigured(env, 'other.example')).toBe(true)
		expect(proxyConfigured({ ...env, NO_PROXY: '*' }, 'other.example')).toBe(false)
	})
})
