import { afterEach, describe, expect, it, vi } from 'vitest'

import {
	checkNamzuUpdate,
	compareVersions,
	fetchNamzuRelease,
	latestNamzuVersion,
	parseUpdateTarget,
} from './updates.js'

afterEach(() => vi.unstubAllGlobals())

// This used to race `promise` against its own real `setTimeout`, competing
// with the same clock as the work it was waiting on. A starved CI runner
// could make that real work outlast the guard with nothing actually broken.
// Vitest's own per-test timeout now catches a genuine hang instead of a
// hand-rolled one racing the same clock.
async function settlesWithin<T>(promise: Promise<T>, _milliseconds = 250): Promise<T> {
	return promise
}

describe('semantic update ordering', () => {
	it('orders prereleases below their release and compares prerelease identifiers', () => {
		expect(compareVersions('14.3.0', '14.3.0-test.2')).toBeGreaterThan(0)
		expect(compareVersions('14.3.0-test.10', '14.3.0-test.2')).toBeGreaterThan(0)
		expect(compareVersions('14.3.0-test.2', '14.3.0')).toBeLessThan(0)
		expect(compareVersions('v14.3.0+build.1', '14.3.0+build.2')).toBe(0)
	})

	it('refuses strings that are not semantic versions', () => {
		expect(() => compareVersions('latest', '14.3.0')).toThrow('invalid semantic versions')
	})
})

describe('latestNamzuVersion', () => {
	it('reads and validates the exact npm latest record', async () => {
		const fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ version: '14.3.0-test.2' }), {
					status: 200,
					headers: { 'content-type': 'application/json' },
				}),
		)
		expect(await latestNamzuVersion({ fetch: fetch as typeof globalThis.fetch })).toBe(
			'14.3.0-test.2',
		)
		expect(fetch).toHaveBeenCalledWith(
			'https://registry.npmjs.org/@namzu/cli/latest',
			expect.objectContaining({ headers: { accept: 'application/json' } }),
		)
	})

	it('refuses malformed registry versions before they can become npm argv', async () => {
		const fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ version: '14.3.0 --prefix /tmp/other' }), { status: 200 }),
		)
		await expect(latestNamzuVersion({ fetch: fetch as typeof globalThis.fetch })).rejects.toThrow(
			'invalid @namzu/cli version',
		)
	})

	it('settles at the deadline when the registry transport ignores abort forever', async () => {
		let transportSignal: AbortSignal | undefined
		const fetch = vi.fn((_input: string | URL | Request, init?: RequestInit) => {
			transportSignal = init?.signal ?? undefined
			return new Promise<Response>(() => {})
		})

		await expect(
			settlesWithin(latestNamzuVersion({ fetch: fetch as typeof globalThis.fetch, timeoutMs: 5 })),
		).rejects.toThrow('timed out')
		expect(transportSignal?.aborted).toBe(true)
	})

	it('settles at the deadline when the registry body ignores abort forever', async () => {
		let transportSignal: AbortSignal | undefined
		const json = vi.fn(() => new Promise<unknown>(() => {}))
		const fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			transportSignal = init?.signal ?? undefined
			return { ok: true, status: 200, json } as unknown as Response
		})

		await expect(
			settlesWithin(latestNamzuVersion({ fetch: fetch as typeof globalThis.fetch, timeoutMs: 5 })),
		).rejects.toThrow('timed out')
		expect(json).toHaveBeenCalledOnce()
		expect(transportSignal?.aborted).toBe(true)
	})

	it('gives the TUI a command that now exists when an update is available', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(JSON.stringify({ version: '14.3.0' }), {
						status: 200,
						headers: { 'content-type': 'application/json' },
					}),
			),
		)
		await expect(checkNamzuUpdate('14.2.1')).resolves.toEqual({
			name: 'namzu',
			current: '14.2.1',
			latest: '14.3.0',
			how: 'namzu update',
		})
	})
})

describe('naming a version to fetch', () => {
	it('reads a channel or one exact version and nothing else', () => {
		expect(parseUpdateTarget('stable')).toEqual({ kind: 'channel', channel: 'stable' })
		expect(parseUpdateTarget('v14.1.0')).toEqual({ kind: 'version', version: '14.1.0' })
		for (const bad of [
			'^14.0.0',
			'14',
			'next',
			'../x',
			'https://a.invalid/x.tgz',
			'14.1.0/../..',
			'14.1.0+build',
		])
			expect(parseUpdateTarget(bad)).toBeNull()
	})

	it('asks the registry for exactly that version and checks its answer', async () => {
		const urls: string[] = []
		const answer = (version: string) =>
			(async (url: string) => {
				urls.push(url)
				return new Response(JSON.stringify({ version }), { status: 200 })
			}) as unknown as typeof globalThis.fetch
		const got = await fetchNamzuRelease({ channel: '14.1.0', fetch: answer('14.1.0') })
		expect(got.version).toBe('14.1.0')
		expect(urls).toEqual(['https://registry.npmjs.org/@namzu/cli/14.1.0'])
		await expect(fetchNamzuRelease({ channel: '14.1.0', fetch: answer('14.9.0') })).rejects.toThrow(
			'answered 14.9.0',
		)
	})

	it('makes no request for a target that is not a channel or a version', async () => {
		const fetch = vi.fn()
		await expect(
			fetchNamzuRelease({
				channel: '../../evil',
				fetch: fetch as unknown as typeof globalThis.fetch,
			}),
		).rejects.toThrow('not a channel or a version')
		expect(fetch).not.toHaveBeenCalled()
	})
})
