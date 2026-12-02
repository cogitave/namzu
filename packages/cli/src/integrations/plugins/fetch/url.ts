/**
 * An https download with a size cap, a time limit and redirects that may not
 * leave https: the one place a catalog file or a plugin archive is fetched.
 *
 * Nothing is sent but a plain request: no cookies, no sign-in. At most five
 * redirects are followed, and none to an address that is not https. Every
 * address, the first and each hop, is refused when it names a host this
 * computer reaches inside its own network (a loopback, private, link-local or
 * cloud metadata address, after the name is resolved) and when the block list
 * names it. The body is read as it arrives and the download is dropped the
 * moment it passes the cap. The only way plain http is ever used is a test's
 * own option, and only for 127.0.0.1.
 */

import { createHash } from 'node:crypto'
import { closeSync, openSync, rmSync, writeSync } from 'node:fs'

import { checkedAddresses, pinnedFetch, proxyConfigured } from '@namzu/sdk'

import {
	EXIT_DATAERR,
	EXIT_NOINPUT,
	EXIT_UNAVAILABLE,
	EXIT_UNTRUSTED,
	EXIT_USAGE,
} from '../../../exit-codes.js'
import { FetchError, type FetchOptions, cancelledFetch } from './git.js'
import { isBlockedSource } from './policy.js'

export const CATALOG_DOWNLOAD_MAX_BYTES = 10 * 1024 * 1024
export const CATALOG_DOWNLOAD_TIMEOUT_MS = 30_000
export const ARCHIVE_DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024
export const ARCHIVE_DOWNLOAD_TIMEOUT_MS = 120_000
export const MAX_REDIRECTS = 5

export interface DownloadRequest {
	readonly url: string
	readonly maxBytes: number
	readonly timeoutMs: number
	/** Whether a content type is acceptable. */
	readonly acceptType: (contentType: string) => boolean
	/** What the download is, for messages: "catalog", "archive". */
	readonly subject: string
}

function allowedUrl(url: URL, options: FetchOptions): boolean {
	if (url.protocol === 'https:') return true
	return (
		options.allowLoopbackHttp === true && url.protocol === 'http:' && url.hostname === '127.0.0.1'
	)
}

/** The accepted types of a catalog: JSON, or plain text (some hosts serve raw files that way). */
export function isCatalogType(contentType: string): boolean {
	const type = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
	return (
		type === '' ||
		type === 'application/json' ||
		type.endsWith('+json') ||
		type.startsWith('text/plain')
	)
}

/** Anything but a web page. A zip is checked by its own reader. */
export function isArchiveType(contentType: string): boolean {
	const type = contentType.split(';')[0]?.trim().toLowerCase() ?? ''
	return type !== 'text/html' && type !== 'application/json'
}

/**
 * The refusal for one address of a download, or the addresses it was checked against: the block
 * list, then where it points. A download connects to those addresses (see `pinnedFetch`), so the
 * name is not resolved a second time. `pin` is absent for a proxied download (the proxy resolves
 * the name) and for the test option's loopback address.
 */
async function addressProblem(
	url: URL,
	declared: string,
	options: FetchOptions,
	signal: AbortSignal,
): Promise<{ readonly refused?: FetchError; readonly pin?: readonly string[] }> {
	if (isBlockedSource({ source: 'url', url: declared }, options.blockedMarketplaces))
		return {
			refused: new FetchError(
				EXIT_UNTRUSTED,
				`${url.hostname} is on the list of sources turned off in your settings, so nothing was downloaded from it.`,
				'blocked',
			),
		}
	// The test option that allows plain http to 127.0.0.1 also lets that address through.
	if (options.allowLoopbackHttp === true && url.hostname === '127.0.0.1') return {}
	const proxied = options.proxied ?? proxyConfigured(options.env ?? process.env, url.hostname)
	const { problem, addresses } = await checkedAddresses(url.hostname, {
		...(options.resolve !== undefined ? { resolve: options.resolve } : {}),
		proxied,
		signal,
	})
	if (problem === undefined) return proxied || addresses.length === 0 ? {} : { pin: addresses }
	if (signal.aborted) return { refused: cancelledFetch() }
	return {
		refused: new FetchError(
			EXIT_UNTRUSTED,
			`${url.hostname} was not used: ${problem}. Namzu does not download from inside this computer's own network.`,
			'private-address',
		),
	}
}

/**
 * Fetch `request.url`, handing each piece of the body to `onChunk` as it arrives; throws a
 * {@link FetchError} saying why not. `download` keeps the pieces in memory, `downloadToFile`
 * writes them out, so an archive is never held twice.
 */
async function transfer(
	request: DownloadRequest,
	options: FetchOptions,
	onChunk: (chunk: Uint8Array) => void,
): Promise<void> {
	let current: URL
	try {
		current = new URL(options.rewriteUrl?.(request.url) ?? request.url)
	} catch {
		throw new FetchError(EXIT_USAGE, `${request.url.slice(0, 80)} is not an address.`, 'address')
	}
	if (!allowedUrl(current, options))
		throw new FetchError(EXIT_USAGE, 'Only https:// addresses are downloaded.', 'address')
	if (current.username !== '' || current.password !== '')
		throw new FetchError(
			EXIT_USAGE,
			'Remove the sign-in details from the address; Namzu does not send them.',
			'address',
		)
	const fetcher = options.fetchImpl ?? fetch
	if (options.signal?.aborted) throw cancelledFetch()
	const controller = new AbortController()
	const onAbort = (): void => controller.abort()
	options.signal?.addEventListener('abort', onAbort, { once: true })
	let timedOut = false
	const timer = setTimeout(() => {
		timedOut = true
		controller.abort()
	}, request.timeoutMs)
	const host = current.hostname
	try {
		// The first address is checked as the catalog declared it, a hop as the server named it.
		let named = request.url
		for (let hop = 0; ; hop++) {
			const { refused, pin } = await addressProblem(current, named, options, controller.signal)
			if (refused !== undefined) {
				if (options.signal?.aborted) throw cancelledFetch()
				throw refused
			}
			let response: Response
			try {
				const headers = {
					accept: 'application/json, text/plain;q=0.9, */*;q=0.1',
					'user-agent': 'namzu-plugins',
				}
				// Connect to the addresses that were checked; a caller's own `fetchImpl` is
				// handed them as `pinnedAddresses`.
				response =
					pin !== undefined && options.fetchImpl === undefined
						? await pinnedFetch(current, { headers, signal: controller.signal }, pin)
						: await fetcher(current.toString(), {
								redirect: 'manual',
								signal: controller.signal,
								headers,
								...(pin !== undefined ? { pinnedAddresses: pin } : {}),
							} as RequestInit)
			} catch {
				if (options.signal?.aborted) throw cancelledFetch()
				if (timedOut)
					throw new FetchError(
						EXIT_UNAVAILABLE,
						`${host} did not finish answering within ${Math.round(request.timeoutMs / 1000)} seconds.`,
						'timeout',
					)
				throw new FetchError(EXIT_UNAVAILABLE, `Could not reach ${host}.`, 'network')
			}
			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get('location')
				await response.body?.cancel().catch(() => undefined)
				if (location === null)
					throw new FetchError(
						EXIT_UNAVAILABLE,
						`${host} redirected without saying where.`,
						'redirect',
					)
				if (hop >= MAX_REDIRECTS)
					throw new FetchError(
						EXIT_UNAVAILABLE,
						`${host} redirected more than ${MAX_REDIRECTS} times.`,
						'redirect',
					)
				let next: URL
				try {
					next = new URL(location, current)
				} catch {
					throw new FetchError(
						EXIT_UNAVAILABLE,
						`${host} redirected to something that is not an address.`,
						'redirect',
					)
				}
				if (!allowedUrl(next, options))
					throw new FetchError(
						EXIT_DATAERR,
						`${host} redirected to an address that is not https, so the download was stopped.`,
						'redirect',
					)
				current = next
				named = next.toString()
				continue
			}
			if (response.status === 404 || response.status === 410)
				throw new FetchError(
					EXIT_NOINPUT,
					`Nothing is at that address on ${current.hostname} (${response.status}).`,
					'not-found',
				)
			if (response.status === 401 || response.status === 403)
				throw new FetchError(
					EXIT_NOINPUT,
					`${current.hostname} wants a sign-in for that address, which Namzu does not send.`,
					'auth',
				)
			if (!response.ok)
				throw new FetchError(
					EXIT_UNAVAILABLE,
					`${current.hostname} answered ${response.status}.`,
					'status',
				)
			if (!request.acceptType(response.headers.get('content-type') ?? ''))
				throw new FetchError(
					EXIT_DATAERR,
					`${current.hostname} sent something that is not a ${request.subject} (${(response.headers.get('content-type') ?? '').split(';')[0]}).`,
					'type',
				)
			const declared = Number(response.headers.get('content-length') ?? '')
			const tooBig = new FetchError(
				EXIT_DATAERR,
				`The ${request.subject} is larger than ${Math.round(request.maxBytes / (1024 * 1024))} MiB, so it was not downloaded.`,
				'size',
			)
			if (Number.isFinite(declared) && declared > request.maxBytes) {
				await response.body?.cancel().catch(() => undefined)
				throw tooBig
			}
			if (response.body === null) return
			const reader = response.body.getReader()
			let total = 0
			try {
				for (;;) {
					const { done, value } = await reader.read()
					if (done) break
					total += value.byteLength
					if (total > request.maxBytes) {
						await reader.cancel().catch(() => undefined)
						throw tooBig
					}
					onChunk(value)
				}
			} catch (error) {
				if (error instanceof FetchError) throw error
				if (options.signal?.aborted) throw cancelledFetch()
				if (timedOut)
					throw new FetchError(
						EXIT_UNAVAILABLE,
						`${host} did not finish sending within ${Math.round(request.timeoutMs / 1000)} seconds.`,
						'timeout',
					)
				throw new FetchError(EXIT_UNAVAILABLE, `The download from ${host} was cut off.`, 'network')
			}
			return
		}
	} finally {
		clearTimeout(timer)
		options.signal?.removeEventListener('abort', onAbort)
	}
}

/** Download `request.url` into memory, or throw a {@link FetchError} saying why not. */
export async function download(
	request: DownloadRequest,
	options: FetchOptions = {},
): Promise<Buffer> {
	const chunks: Buffer[] = []
	await transfer(request, options, (chunk) => {
		chunks.push(Buffer.from(chunk))
	})
	return Buffer.concat(chunks)
}

/**
 * Download `request.url` straight into the file `dest` (mode 0600), hashing as it arrives, so a
 * large archive is held in memory once, by the reader that opens it, and not twice. A failed or
 * dropped download leaves no file.
 */
export async function downloadToFile(
	request: DownloadRequest,
	dest: string,
	options: FetchOptions = {},
): Promise<{ readonly sha256: string; readonly bytes: number }> {
	const hash = createHash('sha256')
	let bytes = 0
	const fd = openSync(dest, 'w', 0o600)
	try {
		await transfer(request, options, (chunk) => {
			hash.update(chunk)
			bytes += chunk.byteLength
			let written = 0
			while (written < chunk.byteLength)
				written += writeSync(fd, chunk, written, chunk.byteLength - written)
		})
	} catch (error) {
		closeSync(fd)
		rmSync(dest, { force: true })
		throw error
	}
	closeSync(fd)
	return { sha256: hash.digest('hex'), bytes }
}

/** A catalog file over https as text. */
export async function fetchCatalogText(url: string, options: FetchOptions = {}): Promise<string> {
	const bytes = await download(
		{
			url,
			maxBytes: CATALOG_DOWNLOAD_MAX_BYTES,
			timeoutMs: CATALOG_DOWNLOAD_TIMEOUT_MS,
			acceptType: isCatalogType,
			subject: 'catalog',
		},
		options,
	)
	return bytes.toString('utf8')
}
