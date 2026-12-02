import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import { downloadArchive } from './archive.js'
import { FetchError } from './git.js'
import {
	CATALOG_DOWNLOAD_MAX_BYTES,
	MAX_REDIRECTS,
	download,
	downloadToFile,
	fetchCatalogText,
	isArchiveType,
	isCatalogType,
} from './url.js'

type Handler = (request: IncomingMessage, response: ServerResponse) => void
let server: Server
let base: string
let handler: Handler
let root: string

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), 'namzu-url-fetch-'))
	handler = (_request, response) => response.writeHead(404).end()
	server = createServer((request, response) => handler(request, response))
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
	server.closeAllConnections()
	await new Promise<void>((resolve) => server.close(() => resolve()))
	removeTempDir(root)
})

// The fake server is plain http on 127.0.0.1, which only the test option allows.
const loopback = { allowLoopbackHttp: true } as const
// A name that resolves to a public address, so a test with a fake `fetch` needs no DNS.
const publicHost = async (): Promise<readonly string[]> => ['93.184.216.34']

async function failure(promise: Promise<unknown>): Promise<FetchError> {
	try {
		await promise
	} catch (error) {
		expect(error).toBeInstanceOf(FetchError)
		return error as FetchError
	}
	throw new Error('expected a FetchError')
}

describe('catalog download', () => {
	it('reads a JSON catalog and a text/plain one, and sends no cookies or sign-in', async () => {
		let seen: IncomingMessage | undefined
		handler = (request, response) => {
			seen = request
			response
				.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
				.end('{"name":"x"}')
		}
		expect(await fetchCatalogText(`${base}/marketplace.json`, loopback)).toBe('{"name":"x"}')
		expect(seen?.headers.cookie).toBeUndefined()
		expect(seen?.headers.authorization).toBeUndefined()
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'text/plain' }).end('{}')
		expect(await fetchCatalogText(`${base}/raw`, loopback)).toBe('{}')
		expect(isCatalogType('application/vnd.api+json')).toBe(true)
		expect(isCatalogType('text/html')).toBe(false)
		expect(isArchiveType('application/zip')).toBe(true)
		expect(isArchiveType('text/html')).toBe(false)
	})

	it('refuses plain http outside the test option, an address with sign-in details, and a page that is not a catalog', async () => {
		expect((await failure(fetchCatalogText(`${base}/m.json`))).code).toBe(64)
		expect((await failure(fetchCatalogText('http://example.com/m.json', loopback))).code).toBe(64)
		expect((await failure(fetchCatalogText('https://u:p@example.com/m.json'))).code).toBe(64)
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'text/html' }).end('<html>')
		const html = await failure(fetchCatalogText(`${base}/m.json`, loopback))
		expect(html).toMatchObject({ code: 65, kind: 'type' })
	})

	it('stops at the size cap, by the declared length and by what arrives', async () => {
		handler = (_request, response) => {
			response.writeHead(200, {
				'content-type': 'application/json',
				'content-length': String(CATALOG_DOWNLOAD_MAX_BYTES + 1),
			})
			response.end()
		}
		expect(await failure(fetchCatalogText(`${base}/big`, loopback))).toMatchObject({
			code: 65,
			kind: 'size',
		})
		handler = (_request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' })
			const chunk = Buffer.alloc(1024 * 1024, 0x20)
			for (let i = 0; i <= 10; i++) response.write(chunk)
			response.end()
		}
		const streamed = await failure(fetchCatalogText(`${base}/stream`, loopback))
		expect(streamed).toMatchObject({ code: 65, kind: 'size' })
		expect(streamed.message).toContain('10 MiB')
	})

	it('follows redirects up to five and never to an address that is not https', async () => {
		let hops = 0
		handler = (request, response) => {
			if (request.url === '/final')
				return void response
					.writeHead(200, { 'content-type': 'application/json' })
					.end('{"ok":true}')
			hops++
			response.writeHead(302, { location: `/r${hops}` }).end()
		}
		// Each hop redirects again: more than five stops.
		const tooMany = await failure(fetchCatalogText(`${base}/r0`, loopback))
		expect(tooMany).toMatchObject({ code: 69, kind: 'redirect' })
		expect(hops).toBe(MAX_REDIRECTS + 1)
		// Exactly five redirects then the answer works.
		let count = 0
		handler = (_request, response) => {
			if (count < MAX_REDIRECTS) {
				count++
				return void response.writeHead(301, { location: '/again' }).end()
			}
			response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
		}
		expect(await fetchCatalogText(`${base}/start`, loopback)).toBe('{"ok":true}')
		// A redirect to http that is not the loopback is refused, as is one to a file or ftp address.
		for (const location of [
			'http://example.com/m.json',
			'ftp://example.com/m.json',
			'file:///etc/passwd',
		]) {
			handler = (_request, response) => response.writeHead(302, { location }).end()
			const refused = await failure(fetchCatalogText(`${base}/hop`, loopback))
			expect(refused, location).toMatchObject({ code: 65, kind: 'redirect' })
		}
	})

	it('names a missing page, a sign-in wall and a server error in plain words', async () => {
		handler = (_request, response) => response.writeHead(404).end()
		expect(await failure(fetchCatalogText(`${base}/a`, loopback))).toMatchObject({
			code: 66,
			kind: 'not-found',
		})
		handler = (_request, response) => response.writeHead(403).end()
		const walled = await failure(fetchCatalogText(`${base}/a`, loopback))
		expect(walled).toMatchObject({ code: 66, kind: 'auth' })
		expect(walled.message).toContain('does not send')
		handler = (_request, response) => response.writeHead(503).end()
		expect(await failure(fetchCatalogText(`${base}/a`, loopback))).toMatchObject({
			code: 69,
			kind: 'status',
		})
	})

	it('says it could not reach a host that is not listening', async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()))
		const error = await failure(fetchCatalogText(`${base}/m.json`, loopback))
		expect(error).toMatchObject({ code: 69, kind: 'network' })
		// Reopen so the afterEach close has something to close.
		server = createServer()
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	})
})

describe('the time limit, on a fake clock', () => {
	it('aborts a download that never finishes after the limit and says so', async () => {
		vi.useFakeTimers()
		try {
			const fetchImpl = ((_url: string, init: { signal: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					init.signal.addEventListener('abort', () => reject(new Error('aborted')))
				})) as unknown as typeof fetch
			const pending = failure(
				fetchCatalogText('https://example.com/m.json', { fetchImpl, resolve: publicHost }),
			)
			await vi.advanceTimersByTimeAsync(29_999)
			let settled = false
			void pending.then(() => {
				settled = true
			})
			await vi.advanceTimersByTimeAsync(0)
			expect(settled).toBe(false)
			await vi.advanceTimersByTimeAsync(1)
			const error = await pending
			expect(error).toMatchObject({ code: 69, kind: 'timeout' })
			expect(error.message).toContain('30 seconds')
		} finally {
			vi.useRealTimers()
		}
	})
})

describe('archive download', () => {
	const zipBytes = Buffer.from('PK\u0003\u0004 not really a zip but bytes')
	const sha = createHash('sha256').update(zipBytes).digest('hex')

	it('writes the file under staging and reports its digest; a given digest is verified', async () => {
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'application/zip' }).end(zipBytes)
		const dest = join(root, 'staging', 'plugin.zip')
		const ok = await downloadArchive(`${base}/p.zip`, dest, sha.toUpperCase(), loopback)
		expect(ok).toEqual({ file: dest, sha256: sha, bytes: zipBytes.length })
		expect(readFileSync(dest)).toEqual(zipBytes)
		const unpinned = await downloadArchive(
			`${base}/p.zip`,
			join(root, 'u.zip'),
			undefined,
			loopback,
		)
		expect(unpinned.sha256).toBe(sha)
	})

	it('refuses a download whose digest differs and writes nothing', async () => {
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'application/zip' }).end(zipBytes)
		const dest = join(root, 'bad.zip')
		const error = await failure(downloadArchive(`${base}/p.zip`, dest, 'a'.repeat(64), loopback))
		expect(error).toMatchObject({ code: 65, kind: 'digest' })
		expect(error.message).toContain('does not match the digest')
		expect(existsSync(dest)).toBe(false)
	})

	it('does not take a web page for an archive', async () => {
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'text/html' }).end('<html>')
		expect(
			(await failure(downloadArchive(`${base}/p.zip`, join(root, 'h.zip'), undefined, loopback)))
				.kind,
		).toBe('type')
	})
})

describe('download', () => {
	it('uses a rewritten address when a test gives one', async () => {
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'application/json' }).end('{"a":1}')
		const bytes = await download(
			{
				url: 'https://example.test/m.json',
				maxBytes: 100,
				timeoutMs: 1000,
				acceptType: isCatalogType,
				subject: 'catalog',
			},
			{ ...loopback, rewriteUrl: () => `${base}/m.json` },
		)
		expect(bytes.toString()).toBe('{"a":1}')
	})

	it('stops a download whose signal aborted, with the sentence for a cancel and not a network error', async () => {
		const controller = new AbortController()
		let reached!: () => void
		const waiting = new Promise<void>((resolve) => {
			reached = resolve
		})
		// A server that sends the headers and then nothing: the download ends only through the signal.
		handler = (_request, response) => {
			response.writeHead(200, { 'content-type': 'application/json' })
			response.write('{')
			reached()
		}
		const request = {
			url: 'https://example.test/m.json',
			maxBytes: 100,
			timeoutMs: 600_000,
			acceptType: isCatalogType,
			subject: 'catalog',
		}
		const pending = download(request, {
			...loopback,
			rewriteUrl: () => `${base}/m.json`,
			signal: controller.signal,
		})
		const settled = expect(pending).rejects.toMatchObject({
			kind: 'cancelled',
			message: 'Cancelled.',
		})
		await waiting
		controller.abort()
		await settled
		// Already aborted: nothing is requested.
		await expect(
			download(request, {
				...loopback,
				rewriteUrl: () => `${base}/m.json`,
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ kind: 'cancelled' })
	})
})

describe('where a download may go', () => {
	/** A fake `fetch` that answers from a table of address to response, and records what it was asked. */
	function table(answers: Record<string, () => Response>): {
		fetchImpl: typeof fetch
		asked: string[]
	} {
		const asked: string[] = []
		const fetchImpl = (async (address: string) => {
			asked.push(String(address))
			const answer = answers[String(address)]
			return answer === undefined ? new Response(null, { status: 404 }) : answer()
		}) as unknown as typeof fetch
		return { fetchImpl, asked }
	}
	const redirect = (to: string) => () =>
		new Response(null, { status: 302, headers: { location: to } })
	const body = () =>
		new Response('{"name":"x"}', { headers: { 'content-type': 'application/json' } })
	const resolve = async (name: string): Promise<readonly string[]> =>
		name === 'internal.test' ? ['10.0.0.8'] : ['93.184.216.34']

	it('checks the block list on every redirect hop, not only on the declared address', async () => {
		const { fetchImpl, asked } = table({
			'https://allowed.test/a': redirect('https://blocked.test/a.json'),
			'https://blocked.test/a.json': body,
		})
		const error = await failure(
			fetchCatalogText('https://allowed.test/a', {
				fetchImpl,
				resolve,
				blockedMarketplaces: ['blocked.test'],
			}),
		)
		expect(error).toMatchObject({ code: 77, kind: 'blocked' })
		expect(asked).toEqual(['https://allowed.test/a'])
		// The same redirect is followed when nothing blocks it.
		const open = table({
			'https://allowed.test/a': redirect('https://blocked.test/a.json'),
			'https://blocked.test/a.json': body,
		})
		expect(
			await fetchCatalogText('https://allowed.test/a', { fetchImpl: open.fetchImpl, resolve }),
		).toBe('{"name":"x"}')
		expect(open.asked).toHaveLength(2)
	})

	it('reads a hop to a GitHub content host as the repository the block list names', async () => {
		const { fetchImpl, asked } = table({
			'https://allowed.test/a': redirect('https://codeload.github.com/acme/x/zip/refs/heads/main'),
		})
		const error = await failure(
			download(
				{
					url: 'https://allowed.test/a',
					maxBytes: 1000,
					timeoutMs: 1000,
					acceptType: isArchiveType,
					subject: 'archive',
				},
				{ fetchImpl, resolve, blockedMarketplaces: ['acme/x'] },
			),
		)
		expect(error.kind).toBe('blocked')
		expect(asked).toHaveLength(1)
	})

	it('refuses an address inside this computer: a name that resolves there, a literal, and a redirect to either', async () => {
		const { fetchImpl, asked } = table({
			'https://public.test/a': redirect('https://internal.test/b'),
			'https://public.test/meta': redirect('https://169.254.169.254/latest/'),
			'https://internal.test/b': body,
			'https://169.254.169.254/latest/': body,
		})
		const options = { fetchImpl, resolve }
		for (const address of [
			'https://internal.test/b',
			'https://169.254.169.254/latest/',
			'https://[::1]/x',
			'https://127.0.0.1/x',
			'https://public.test/a',
			'https://public.test/meta',
		]) {
			const error = await failure(fetchCatalogText(address, options))
			expect(error, address).toMatchObject({ code: 77, kind: 'private-address' })
		}
		// Only the public hop was ever requested; nothing was sent to the inside.
		expect(asked).toEqual(['https://public.test/a', 'https://public.test/meta'])
	})

	it('behind a proxy a name only the proxy resolves is downloaded, and a literal inside is still refused', async () => {
		const { fetchImpl } = table({
			'https://only-proxy.test/a': body,
		})
		const resolve = async (): Promise<readonly string[]> => {
			throw new Error('ENOTFOUND')
		}
		await expect(
			fetchCatalogText('https://only-proxy.test/a', { fetchImpl, resolve, proxied: true }),
		).resolves.toBe('{"name":"x"}')
		const error = await failure(
			fetchCatalogText('https://127.0.0.1/a', { fetchImpl, resolve, proxied: true }),
		)
		expect(error.kind).toBe('private-address')
	})

	it('refuses a name that cannot be resolved rather than guessing it is public', async () => {
		const { fetchImpl, asked } = table({})
		const error = await failure(
			fetchCatalogText('https://nowhere.test/a', {
				fetchImpl,
				resolve: async () => {
					throw new Error('ENOTFOUND')
				},
			}),
		)
		expect(error.kind).toBe('private-address')
		expect(asked).toEqual([])
	})

	it('resolves the name once per address and hands the fetch the address it checked', async () => {
		const asked: string[] = []
		const connected: { url: string; pinned: unknown }[] = []
		const fetchImpl = (async (url: string, init: { pinnedAddresses?: readonly string[] }) => {
			connected.push({ url, pinned: init.pinnedAddresses })
			return url.includes('first.test')
				? new Response(null, { status: 302, headers: { location: 'https://second.test/b' } })
				: new Response('{"name":"x"}', { headers: { 'content-type': 'application/json' } })
		}) as unknown as typeof fetch
		// A name that answers publicly once and privately after: the fetch must never ask again.
		const resolve = async (name: string): Promise<readonly string[]> => {
			asked.push(name)
			return asked.filter((n) => n === name).length === 1 ? ['93.184.216.34'] : ['127.0.0.1']
		}
		expect(await fetchCatalogText('https://first.test/a', { fetchImpl, resolve })).toBe(
			'{"name":"x"}',
		)
		expect(asked).toEqual(['first.test', 'second.test'])
		expect(connected).toEqual([
			{ url: 'https://first.test/a', pinned: ['93.184.216.34'] },
			{ url: 'https://second.test/b', pinned: ['93.184.216.34'] },
		])
	})

	it("still reaches the test option's own loopback server", async () => {
		handler = (_request, response) =>
			response.writeHead(200, { 'content-type': 'application/json' }).end('{"name":"x"}')
		expect(await fetchCatalogText(`${base}/m.json`, loopback)).toBe('{"name":"x"}')
	})
})

describe('downloading an archive to a file', () => {
	const request = (address: string, maxBytes = 1024) => ({
		url: address,
		maxBytes,
		timeoutMs: 5000,
		acceptType: isArchiveType,
		subject: 'archive',
	})

	it('writes straight to the file with the digest of what arrived, and leaves nothing when it fails', async () => {
		const bytes = Buffer.from('PK\u0003\u0004 some archive bytes')
		handler = (incoming, response) =>
			incoming.url === '/big'
				? response.writeHead(200, { 'content-type': 'application/zip' }).end(Buffer.alloc(5000))
				: response.writeHead(200, { 'content-type': 'application/zip' }).end(bytes)
		const dest = join(root, 'a.zip')
		const done = await downloadToFile(request(`${base}/a`), dest, loopback)
		expect(done).toEqual({
			sha256: createHash('sha256').update(bytes).digest('hex'),
			bytes: bytes.length,
		})
		expect(readFileSync(dest)).toEqual(bytes)
		const tooBig = join(root, 'big.zip')
		const error = await failure(downloadToFile(request(`${base}/big`, 100), tooBig, loopback))
		expect(error.kind).toBe('size')
		expect(existsSync(tooBig)).toBe(false)
		const blocked = join(root, 'blocked.zip')
		writeFileSync(blocked, 'stale')
		const refused = await failure(
			downloadToFile(request('https://blocked.test/a.zip'), blocked, {
				blockedMarketplaces: ['blocked.test'],
			}),
		)
		expect(refused.kind).toBe('blocked')
		expect(existsSync(blocked)).toBe(false)
	})
})
