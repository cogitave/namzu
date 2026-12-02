import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'

import { GuardedFetchProvider, checkedAddresses, pinnedFetch } from '../guarded-fetch.js'

/** A name that answers with a public address the first time and a private one every time after. */
function rebindingResolver() {
	const asked: string[] = []
	const resolve = async (hostname: string): Promise<readonly string[]> => {
		asked.push(hostname)
		return asked.length === 1 ? ['93.184.216.34'] : ['127.0.0.1']
	}
	return { resolve, asked }
}

describe('the address that was checked is the address that is connected', () => {
	it('resolves a name once per hop and hands the connection the checked address', async () => {
		const { resolve, asked } = rebindingResolver()
		const connected: unknown[] = []
		const provider = new GuardedFetchProvider({
			resolve,
			fetch: (async (_url: unknown, init: { pinnedAddresses?: readonly string[] }) => {
				connected.push(init.pinnedAddresses)
				return new Response('ok', { status: 200 })
			}) as unknown as typeof fetch,
		})
		const result = await provider.fetch({ url: 'https://rebind.example/page' })
		expect(result.status).toBe(200)
		expect(asked).toEqual(['rebind.example'])
		expect(connected).toEqual([['93.184.216.34']])
	})

	it('checks and pins every redirect hop on its own', async () => {
		const answers: Record<string, string[]> = {
			'first.example': ['93.184.216.34'],
			'second.example': ['93.184.216.35'],
		}
		const connected: { url: string; pinned: unknown }[] = []
		const provider = new GuardedFetchProvider({
			resolve: async (hostname) => answers[hostname] ?? [],
			fetch: (async (url: URL, init: { pinnedAddresses?: readonly string[] }) => {
				connected.push({ url: url.toString(), pinned: init.pinnedAddresses })
				return url.hostname === 'first.example'
					? new Response(null, { status: 302, headers: { location: 'https://second.example/x' } })
					: new Response('done', { status: 200 })
			}) as unknown as typeof fetch,
		})
		await provider.fetch({ url: 'https://first.example/' })
		expect(connected).toEqual([
			{ url: 'https://first.example/', pinned: ['93.184.216.34'] },
			{ url: 'https://second.example/x', pinned: ['93.184.216.35'] },
		])
	})

	it('refuses a redirect hop whose name answers with a private address', async () => {
		const provider = new GuardedFetchProvider({
			resolve: async (hostname) =>
				hostname === 'start.example' ? ['93.184.216.34'] : ['127.0.0.1'],
			fetch: (async (url: URL) =>
				url.hostname === 'start.example'
					? new Response(null, { status: 302, headers: { location: 'https://later.example/' } })
					: new Response('must not be reached')) as unknown as typeof fetch,
		})
		await expect(provider.fetch({ url: 'https://start.example/' })).rejects.toThrow(
			/inside this host/,
		)
	})

	it('checkedAddresses hands back what it checked, and nothing when it refuses', async () => {
		expect(
			await checkedAddresses('a.example', {
				resolve: async () => ['93.184.216.34', '93.184.216.35'],
			}),
		).toEqual({ addresses: ['93.184.216.34', '93.184.216.35'] })
		const refused = await checkedAddresses('b.example', {
			resolve: async () => ['93.184.216.34', '10.0.0.1'],
		})
		expect(refused.problem).toContain('10.0.0.1')
		expect(refused.addresses).toEqual([])
	})
})

describe('pinnedFetch', () => {
	const servers: ReturnType<typeof createServer>[] = []
	afterEach(() => {
		for (const server of servers.splice(0)) server.close()
	})

	async function serve(handler: Parameters<typeof createServer>[1]): Promise<number> {
		const server = createServer(handler)
		servers.push(server)
		await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
		return (server.address() as AddressInfo).port
	}

	it('connects to the given address and keeps the name for Host, with no DNS for the name', async () => {
		let host: string | undefined
		const port = await serve((req, res) => {
			host = req.headers.host
			res.writeHead(200, { 'content-type': 'text/plain' })
			res.end('hello')
		})
		// `pinned.invalid` cannot resolve: reaching the server proves nothing asked DNS.
		const response = await pinnedFetch(
			new URL(`http://pinned.invalid:${port}/p`),
			{ headers: { accept: 'text/plain' } },
			['127.0.0.1'],
		)
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('hello')
		expect(host).toBe(`pinned.invalid:${port}`)
	})

	it('reads a compressed body and a redirect without following it', async () => {
		const port = await serve((req, res) => {
			if (req.url === '/gz') {
				res.writeHead(200, { 'content-encoding': 'gzip' })
				res.end(gzipSync('zipped'))
				return
			}
			res.writeHead(302, { location: 'http://elsewhere.invalid/' })
			res.end()
		})
		const zipped = await pinnedFetch(new URL(`http://pinned.invalid:${port}/gz`), {}, ['127.0.0.1'])
		expect(await zipped.text()).toBe('zipped')
		const moved = await pinnedFetch(new URL(`http://pinned.invalid:${port}/r`), {}, ['127.0.0.1'])
		expect(moved.status).toBe(302)
		expect(moved.headers.get('location')).toBe('http://elsewhere.invalid/')
	})

	it('does not fall back to DNS when no address of the wanted family is held', async () => {
		await expect(
			pinnedFetch(new URL('http://pinned.invalid:9/'), {}, ['::1']),
		).rejects.toBeDefined()
	})
})
