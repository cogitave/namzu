import { describe, expect, it, vi } from 'vitest'

import type { Logger } from '../../utils/logger.js'
import { createCapabilityBridge } from '../hook-module/capabilities.js'

const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger

function bridge(
	fetchImpl: typeof fetch,
	extra: {
		resolve?: (name: string) => Promise<readonly string[]>
		allowLoopbackHttp?: boolean
	} = {},
) {
	return createCapabilityBridge({
		root: '/tmp/plugin-root',
		projectDir: '/tmp/project',
		envNames: [],
		log,
		pluginName: 'p',
		fetch: fetchImpl,
		resolve: extra.resolve ?? (async () => ['93.184.216.34']),
		...(extra.allowLoopbackHttp !== undefined
			? { allowLoopbackHttp: extra.allowLoopbackHttp }
			: {}),
	})
}

const ok = () => new Response('hello', { status: 200 })

describe('$.http.fetch', () => {
	it('fetches a public https address', async () => {
		const fetchImpl = vi.fn(async () => ok())
		const result = (await bridge(fetchImpl as unknown as typeof fetch).call('http', 'fetch', [
			'https://example.com/a',
		])) as { status: number; text: string }
		expect(result).toMatchObject({ status: 200, text: 'hello' })
	})

	it('refuses plain http', async () => {
		const fetchImpl = vi.fn(async () => ok())
		await expect(
			bridge(fetchImpl as unknown as typeof fetch).call('http', 'fetch', ['http://example.com/']),
		).rejects.toThrow(/only https/)
		expect(fetchImpl).not.toHaveBeenCalled()
	})

	it('refuses a name that resolves inside the machine and an address literal for the metadata service', async () => {
		const fetchImpl = vi.fn(async () => ok())
		const inside = bridge(fetchImpl as unknown as typeof fetch, {
			resolve: async () => ['10.0.0.5'],
		})
		await expect(inside.call('http', 'fetch', ['https://internal.example/'])).rejects.toThrow(
			/10\.0\.0\.5/,
		)
		await expect(
			bridge(fetchImpl as unknown as typeof fetch).call('http', 'fetch', [
				'https://169.254.169.254/latest/meta-data/',
			]),
		).rejects.toThrow(/inside this host/)
		expect(fetchImpl).not.toHaveBeenCalled()
	})

	it('refuses a redirect from a public address into the machine', async () => {
		const seen: string[] = []
		const fetchImpl = vi.fn(async (url: URL | string) => {
			seen.push(String(url))
			return new Response(null, { status: 302, headers: { location: 'https://169.254.169.254/x' } })
		})
		await expect(
			bridge(fetchImpl as unknown as typeof fetch).call('http', 'fetch', ['https://example.com/a']),
		).rejects.toThrow(/inside this host/)
		expect(seen).toEqual(['https://example.com/a'])
	})

	it('drops a metadata header and Host, keeps another header', async () => {
		let sent: Record<string, string> = {}
		const fetchImpl = vi.fn(async (_url: URL | string, init?: RequestInit) => {
			sent = init?.headers as Record<string, string>
			return ok()
		})
		await bridge(fetchImpl as unknown as typeof fetch).call('http', 'fetch', [
			'https://example.com/',
			{ headers: { Metadata: 'true', 'Metadata-Flavor': 'Google', Host: 'x', 'X-Thing': '1' } },
		])
		expect(sent).toEqual({ 'X-Thing': '1' })
	})

	it('allows plain http to loopback only when the test option says so', async () => {
		const fetchImpl = vi.fn(async () => ok())
		const result = await bridge(fetchImpl as unknown as typeof fetch, {
			allowLoopbackHttp: true,
		}).call('http', 'fetch', ['http://127.0.0.1:9/'])
		expect(result).toMatchObject({ status: 200 })
		await expect(
			bridge(fetchImpl as unknown as typeof fetch, { allowLoopbackHttp: true }).call(
				'http',
				'fetch',
				['http://example.com/'],
			),
		).rejects.toThrow(/only https/)
	})
})
