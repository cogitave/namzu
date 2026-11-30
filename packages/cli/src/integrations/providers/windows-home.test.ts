import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createWindowsHomeLookup } from './windows-home.js'

const WSL = { WSL_DISTRO_NAME: 'test-distro' }

function scratch() {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-windows-home-'))
	const command = join(dir, 'cmd.exe')
	writeFileSync(command, '')
	return { dir, command, cacheFile: join(dir, 'cache', 'windows-home.json') }
}

function cacheOf(file: string): { entries: Record<string, { kind: string; windows?: string }> } {
	return JSON.parse(readFileSync(file, 'utf8'))
}

beforeEach(() => {
	vi.useFakeTimers()
})
afterEach(() => {
	vi.useRealTimers()
})

describe('the shared Windows home lookup', () => {
	it('answers a healthy ask once, from the pinned command, and remembers it on disk', async () => {
		const { command, cacheFile } = scratch()
		const run = vi.fn(async () => 'C:\\Users\\Arda\r\n')
		const lookup = createWindowsHomeLookup({ run, command, cacheFile, mountRoot: '/mnt/' })
		expect(await lookup.forDiscovery(WSL)).toEqual({
			windows: 'C:\\Users\\Arda',
			unix: '/mnt/c/Users/Arda',
		})
		expect(await lookup.fresh(WSL)).toMatchObject({ unix: '/mnt/c/Users/Arda' })
		expect(lookup.peek(WSL)?.unix).toBe('/mnt/c/Users/Arda')
		expect(run).toHaveBeenCalledTimes(1)
		expect(run).toHaveBeenCalledWith(
			command,
			['/d', '/s', '/c', 'echo', '%USERPROFILE%'],
			expect.any(AbortSignal),
		)
		await lookup.idle(WSL)
		const [record] = Object.values(cacheOf(cacheFile).entries)
		expect(record).toMatchObject({ kind: 'home', windows: 'C:\\Users\\Arda' })
	})

	it('never starts a process on native Linux', async () => {
		const { command, cacheFile } = scratch()
		const run = vi.fn(async () => 'C:\\Users\\Arda')
		const lookup = createWindowsHomeLookup({ run, command, cacheFile })
		expect(await lookup.forDiscovery({})).toBeNull()
		expect(await lookup.fresh({})).toBeNull()
		expect(run).not.toHaveBeenCalled()
	})

	it('gives up on a hung ask at the time-out, aborts it, and remembers the failure', async () => {
		const { command, cacheFile } = scratch()
		let aborted = false
		const run = vi.fn(
			(_c: string, _a: readonly string[], signal: AbortSignal) =>
				new Promise<string>(() => {
					signal.addEventListener('abort', () => {
						aborted = true
					})
				}),
		)
		const lookup = createWindowsHomeLookup({ run, command, cacheFile, timeoutMs: 1_000 })
		const first = lookup.fresh(WSL)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(await first).toBeNull()
		expect(aborted).toBe(true)
		// Every later caller is answered from the memo: no second process, no second wait.
		expect(await lookup.fresh(WSL)).toBeNull()
		expect(await lookup.forDiscovery(WSL)).toBeNull()
		expect(lookup.peek(WSL)).toBeNull()
		expect(run).toHaveBeenCalledTimes(1)
		await lookup.idle(WSL)
		expect(Object.values(cacheOf(cacheFile).entries)[0]).toMatchObject({ kind: 'failed' })
	})

	it('remembers a failed ask for a minute on disk, then asks again', async () => {
		const { command, cacheFile } = scratch()
		let clock = 1_000_000
		const failing = vi.fn(async () => {
			throw new Error('interop is broken')
		})
		const first = createWindowsHomeLookup({ run: failing, command, cacheFile, now: () => clock })
		expect(await first.forDiscovery(WSL)).toBeNull()
		await first.idle(WSL)
		expect(failing).toHaveBeenCalledTimes(1)

		// The next start inside the minute does not ask at all.
		clock += 30_000
		const second = createWindowsHomeLookup({ run: failing, command, cacheFile, now: () => clock })
		expect(await second.forDiscovery(WSL)).toBeNull()
		expect(failing).toHaveBeenCalledTimes(1)

		// After the minute it asks again, and a healthy answer replaces the failure.
		clock += 31_000
		const healthy = vi.fn(async () => 'C:\\Users\\Arda')
		const third = createWindowsHomeLookup({ run: healthy, command, cacheFile, now: () => clock })
		expect((await third.forDiscovery(WSL))?.unix).toBe('/mnt/c/Users/Arda')
		expect(healthy).toHaveBeenCalledTimes(1)
	})

	it('treats a missing command or an unexpanded answer as no home', async () => {
		const { dir, cacheFile } = scratch()
		const run = vi.fn(async () => '%USERPROFILE%')
		const missing = createWindowsHomeLookup({ run, command: join(dir, 'absent.exe'), cacheFile })
		expect(await missing.forDiscovery(WSL)).toBeNull()
		expect(run).not.toHaveBeenCalled()
		const { command } = scratch()
		const bad = createWindowsHomeLookup({ run, command, cacheFile })
		expect(await bad.forDiscovery(WSL)).toBeNull()
	})

	it('answers a cache hit at once without waiting for Windows, then checks in the background', async () => {
		const { command, cacheFile } = scratch()
		const seed = createWindowsHomeLookup({
			run: async () => 'C:\\Users\\Arda',
			command,
			cacheFile,
		})
		await seed.forDiscovery(WSL)
		await seed.idle(WSL)

		let release: (value: string) => void = () => undefined
		const run = vi.fn(
			() =>
				new Promise<string>((resolve) => {
					release = resolve
				}),
		)
		const lookup = createWindowsHomeLookup({ run, command, cacheFile, recheckDelayMs: 1_500 })
		// The ask is still pending, and discovery already has its answer.
		expect(await lookup.forDiscovery(WSL, 300)).toMatchObject({ unix: '/mnt/c/Users/Arda' })
		expect(run).not.toHaveBeenCalled()
		await vi.advanceTimersByTimeAsync(1_500)
		expect(run).toHaveBeenCalledTimes(1)
		release('C:\\Users\\Arda')
	})

	it('heals a stale cache: the background check replaces a profile that moved', async () => {
		const { command, cacheFile } = scratch()
		const seed = createWindowsHomeLookup({
			run: async () => 'C:\\Users\\Old',
			command,
			cacheFile,
		})
		await seed.forDiscovery(WSL)
		await seed.idle(WSL)

		const run = vi.fn(async () => 'C:\\Users\\New')
		const lookup = createWindowsHomeLookup({ run, command, cacheFile, recheckDelayMs: 1_500 })
		expect((await lookup.forDiscovery(WSL))?.unix).toBe('/mnt/c/Users/Old')
		await vi.advanceTimersByTimeAsync(1_500)
		await lookup.fresh(WSL)
		await lookup.idle(WSL)
		expect(lookup.peek(WSL)?.unix).toBe('/mnt/c/Users/New')
		expect(Object.values(cacheOf(cacheFile).entries)[0]).toMatchObject({
			windows: 'C:\\Users\\New',
		})
		// The next start answers with the healed value straight away.
		const next = createWindowsHomeLookup({ run, command, cacheFile })
		expect(next.peek(WSL)?.unix).toBe('/mnt/c/Users/New')
	})

	it('keeps a cached answer when the background check fails', async () => {
		const { command, cacheFile } = scratch()
		const seed = createWindowsHomeLookup({ run: async () => 'C:\\Users\\Arda', command, cacheFile })
		await seed.forDiscovery(WSL)
		await seed.idle(WSL)
		const run = vi.fn(async () => {
			throw new Error('interop is broken')
		})
		const lookup = createWindowsHomeLookup({ run, command, cacheFile })
		expect(await lookup.fresh(WSL)).toBeNull()
		expect(lookup.peek(WSL)?.unix).toBe('/mnt/c/Users/Arda')
	})

	it('a first-ever start waits at most the cap, goes on without the answer, and lets it land', async () => {
		const { command, cacheFile } = scratch()
		let release: (value: string) => void = () => undefined
		const run = vi.fn(
			() =>
				new Promise<string>((resolve) => {
					release = resolve
				}),
		)
		const lookup = createWindowsHomeLookup({ run, command, cacheFile, timeoutMs: 5_000 })
		const discovery = lookup.forDiscovery(WSL, 300)
		await vi.advanceTimersByTimeAsync(300)
		expect(await discovery).toBeNull()
		expect(lookup.peek(WSL)).toBeNull()
		// It lands after discovery moved on: later readers in this process see it.
		release('C:\\Users\\Arda')
		await lookup.fresh(WSL)
		expect(lookup.peek(WSL)?.unix).toBe('/mnt/c/Users/Arda')
		expect(run).toHaveBeenCalledTimes(1)
	})

	it('the synchronous peek has no answer on a cold start, and the disk cache answers it with no process', async () => {
		const { command, cacheFile } = scratch()
		const run = vi.fn(async () => 'C:\\Users\\Arda')
		const cold = createWindowsHomeLookup({ run, command, cacheFile })
		// Nothing known and nothing written: no answer, and peeking asks nothing.
		expect(cold.peek(WSL)).toBeNull()
		expect(run).not.toHaveBeenCalled()
		await cold.forDiscovery(WSL)
		await cold.idle(WSL)
		// A later start finds the answer on disk before it has asked.
		const warm = createWindowsHomeLookup({ run: vi.fn(), command, cacheFile })
		expect(warm.peek(WSL)?.unix).toBe('/mnt/c/Users/Arda')
	})

	it('keeps a different distro or Linux user apart in the cache file', async () => {
		const { command, cacheFile } = scratch()
		mkdirSync(join(cacheFile, '..'), { recursive: true })
		const a = createWindowsHomeLookup({ run: async () => 'C:\\Users\\A', command, cacheFile })
		const b = createWindowsHomeLookup({ run: async () => 'C:\\Users\\B', command, cacheFile })
		await a.forDiscovery({ WSL_DISTRO_NAME: 'one' })
		await a.idle({ WSL_DISTRO_NAME: 'one' })
		await b.forDiscovery({ WSL_DISTRO_NAME: 'two' })
		await b.idle({ WSL_DISTRO_NAME: 'two' })
		expect(Object.keys(cacheOf(cacheFile).entries)).toHaveLength(2)
		const c = createWindowsHomeLookup({ run: async () => 'X:\\none', command, cacheFile })
		expect(c.peek({ WSL_DISTRO_NAME: 'one' })?.windows).toBe('C:\\Users\\A')
		expect(c.peek({ WSL_DISTRO_NAME: 'two' })?.windows).toBe('C:\\Users\\B')
	})
})
