import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { LLMProvider, StreamChunk } from '@namzu/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { makeTempDir } from '../../__fixtures__/temp-dir.js'

import {
	ApiKeyHelperError,
	type ApiKeyHelperRunner,
	apiKeyHelperTtlMs,
	createApiKeyHelper,
	createHelperProvider,
	keyFromHelperOutput,
} from './api-key-helper.js'

const SECRET = 'sk-very-secret-value-123'

afterEach(() => {
	vi.useRealTimers()
})

/** A runner that answers from a queue and counts its runs. */
function queued(...answers: Array<string | Error>): {
	run: ApiKeyHelperRunner
	runs: () => number
} {
	let n = 0
	return {
		run: async () => {
			const answer = answers[Math.min(n, answers.length - 1)] as string | Error
			n += 1
			if (answer instanceof Error) throw answer
			return answer
		},
		runs: () => n,
	}
}

describe('apiKeyHelperTtlMs', () => {
	it('is five minutes, changed by NAMZU_API_KEY_HELPER_TTL_MS, and ignores a bad value', () => {
		expect(apiKeyHelperTtlMs({})).toBe(300_000)
		expect(apiKeyHelperTtlMs({ NAMZU_API_KEY_HELPER_TTL_MS: '1500' })).toBe(1500)
		expect(apiKeyHelperTtlMs({ NAMZU_API_KEY_HELPER_TTL_MS: '0' })).toBe(0)
		expect(apiKeyHelperTtlMs({ NAMZU_API_KEY_HELPER_TTL_MS: '-1' })).toBe(300_000)
		expect(apiKeyHelperTtlMs({ NAMZU_API_KEY_HELPER_TTL_MS: 'soon' })).toBe(300_000)
	})
})

describe('keyFromHelperOutput', () => {
	it('trims, and refuses nothing, several lines and control characters without quoting them', () => {
		expect(keyFromHelperOutput(`  ${SECRET}\n`)).toBe(SECRET)
		expect(() => keyFromHelperOutput(' \n')).toThrow(ApiKeyHelperError)
		for (const bad of [`${SECRET}\nX-Injected: 1`, `${SECRET}\r\nHost: x`, `${SECRET}\u0000`]) {
			try {
				keyFromHelperOutput(bad)
				expect.unreachable()
			} catch (error) {
				expect((error as Error).message).not.toContain(SECRET)
			}
		}
	})
})

describe('createApiKeyHelper cache', () => {
	it('keeps the key of the newer forced run when a slower older run ends last', async () => {
		let clock = 1_000
		const resolvers: Array<(value: string) => void> = []
		const helper = createApiKeyHelper({
			command: 'x',
			ttlMs: 100,
			now: () => clock,
			run: () => new Promise<string>((resolve) => resolvers.push(resolve)),
		})
		const older = helper.get()
		const newer = helper.get({ force: true })
		resolvers[1]?.('new-key')
		expect(await newer).toBe('new-key')
		resolvers[0]?.('old-key')
		expect(await older).toBe('old-key')
		clock += 50
		expect(await helper.get()).toBe('new-key')
	})

	it("does not let a failed older run make a newer run's key look fresher", async () => {
		let clock = 0
		const resolvers: Array<(value: string) => void> = []
		const rejecters: Array<(error: Error) => void> = []
		let runs = 0
		const helper = createApiKeyHelper({
			command: 'x',
			ttlMs: 100,
			now: () => clock,
			run: () => {
				runs += 1
				return new Promise<string>((resolve, reject) => {
					resolvers.push(resolve)
					rejecters.push(reject)
				})
			},
		})
		const older = helper.get()
		const newer = helper.get({ force: true })
		resolvers[1]?.('new')
		await newer
		clock = 90
		rejecters[0]?.(new ApiKeyHelperError('x'))
		await older.catch(() => {})
		clock = 150
		const again = helper.get()
		expect(runs).toBe(3)
		resolvers[2]?.('newer')
		expect(await again).toBe('newer')
	})

	it('runs with the environment of the moment when resolveEnv is given', async () => {
		let current: NodeJS.ProcessEnv = { FOO: 'one' }
		const seen: Array<string | undefined> = []
		const helper = createApiKeyHelper({
			command: 'x',
			ttlMs: 0,
			resolveEnv: () => current,
			run: async (_c, { env }) => {
				seen.push(env.FOO)
				return 'k'
			},
		})
		await helper.get()
		current = { FOO: 'two' }
		await helper.get()
		expect(seen).toEqual(['one', 'two'])
	})

	it('answers from memory until the TTL passes, then runs the command again', async () => {
		let clock = 1_000
		const { run, runs } = queued('key-1\n', 'key-2\n')
		const helper = createApiKeyHelper({ command: 'x', ttlMs: 300_000, now: () => clock, run })
		expect(await helper.get()).toBe('key-1')
		clock += 299_999
		expect(await helper.get()).toBe('key-1')
		expect(runs()).toBe(1)
		clock += 1
		expect(await helper.get()).toBe('key-2')
		expect(runs()).toBe(2)
	})

	it('runs the command once for callers that ask together', async () => {
		let release: (value: string) => void = () => {}
		let n = 0
		const helper = createApiKeyHelper({
			command: 'x',
			run: () => {
				n += 1
				return new Promise<string>((resolve) => {
					release = resolve
				})
			},
		})
		const both = Promise.all([helper.get(), helper.get()])
		release('shared')
		expect(await both).toEqual(['shared', 'shared'])
		expect(n).toBe(1)
	})

	it('runs again on force whatever the age, and with a TTL of 0 on every call', async () => {
		const { run, runs } = queued('a', 'b', 'c')
		const helper = createApiKeyHelper({ command: 'x', ttlMs: 300_000, run })
		expect(await helper.get()).toBe('a')
		expect(await helper.get({ force: true })).toBe('b')
		expect(runs()).toBe(2)
		const zero = createApiKeyHelper({ command: 'x', ttlMs: 0, run: queued('p', 'q').run })
		expect(await zero.get()).toBe('p')
		expect(await zero.get()).toBe('q')
	})

	it('keeps serving the last key when a later run fails, and does not re-run at once', async () => {
		let clock = 0
		const stale = vi.fn()
		const { run, runs } = queued('good', new ApiKeyHelperError('exited with status 1'))
		const helper = createApiKeyHelper({
			command: 'x',
			ttlMs: 10,
			now: () => clock,
			run,
			onStale: stale,
		})
		expect(await helper.get()).toBe('good')
		clock += 11
		expect(await helper.get()).toBe('good')
		expect(stale).toHaveBeenCalledOnce()
		expect(await helper.get()).toBe('good')
		expect(runs()).toBe(2)
	})

	it('throws when it has no key to fall back on, and on force', async () => {
		const first = createApiKeyHelper({
			command: 'x',
			run: queued(new ApiKeyHelperError('exited with status 3')).run,
		})
		await expect(first.get()).rejects.toThrow('The API key helper exited with status 3.')
		const second = createApiKeyHelper({ command: 'x', run: queued('ok', new Error(SECRET)).run })
		await second.get()
		await expect(second.get({ force: true })).rejects.toThrow(ApiKeyHelperError)
	})

	it('never puts what the command printed or what the runner threw into an error', async () => {
		const printing = createApiKeyHelper({ command: 'x', run: async () => `${SECRET}\n${SECRET}` })
		const failing = createApiKeyHelper({
			command: 'x',
			run: async () => {
				throw new Error(SECRET)
			},
		})
		for (const helper of [printing, failing]) {
			try {
				await helper.get()
				expect.unreachable()
			} catch (error) {
				expect((error as Error).message).not.toContain(SECRET)
			}
		}
	})

	it('stops a command that does not answer, on a clock the test controls', async () => {
		vi.useFakeTimers()
		const helper = createApiKeyHelper({
			command: 'x',
			timeoutMs: 30_000,
			run: (_command, { signal }) =>
				new Promise<string>((_resolve, reject) => {
					signal.addEventListener('abort', () => reject(new Error('aborted')))
				}),
		})
		const settled = helper.get().then(
			() => 'answered',
			(error: Error) => error.message,
		)
		await vi.advanceTimersByTimeAsync(30_000)
		expect(await settled).toBe('The API key helper did not answer in time.')
	})

	it('a reset forgets the key and ignores a run that was already under way', async () => {
		const { run } = queued('one', 'two')
		const helper = createApiKeyHelper({ command: 'x', run })
		expect(await helper.get()).toBe('one')
		helper.reset()
		expect(await helper.get()).toBe('two')
	})
})

describe('the real runner', () => {
	function script(body: string): string {
		const dir = makeTempDir('namzu-keyhelper-')
		mkdirSync(dir, { recursive: true })
		const file = join(dir, 'helper.sh')
		writeFileSync(file, `#!/bin/sh\n${body}\n`)
		chmodSync(file, 0o755)
		return file
	}
	const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', TOKEN_FROM_ENV: 'from-env' }

	it('reads the key a program prints, as a list of arguments and as a shell string', async () => {
		const file = script('printf "%s\\n" "$1-$TOKEN_FROM_ENV"')
		const argv = createApiKeyHelper({ command: [file, 'arg'], env })
		expect(await argv.get()).toBe('arg-from-env')
		const shell = createApiKeyHelper({ command: `${file} viashell`, env })
		expect(await shell.get()).toBe('viashell-from-env')
	})

	it('does not run a list through the shell', async () => {
		const marker = join(makeTempDir('namzu-keyhelper-marker-'), 'ran')
		const helper = createApiKeyHelper({ command: ['printf', `x; touch ${marker}`], env })
		expect(await helper.get()).toBe(`x; touch ${marker}`)
		expect(() => chmodSync(marker, 0o600)).toThrow()
	})

	it('reports a failing command by its status only, even when it printed the key on both streams', async () => {
		const file = script(`echo ${SECRET}; echo ${SECRET} >&2; exit 7`)
		const helper = createApiKeyHelper({ command: [file], env })
		await expect(helper.get()).rejects.toThrow('The API key helper exited with status 7.')
		try {
			await helper.get()
		} catch (error) {
			expect((error as Error).message).not.toContain(SECRET)
		}
	})

	it('reports a program that is not there', async () => {
		const helper = createApiKeyHelper({ command: ['/nonexistent/namzu-helper'], env })
		await expect(helper.get()).rejects.toThrow('could not start (ENOENT)')
	})

	it('refuses output that is far too large to be a key', async () => {
		const file = script('head -c 200000 /dev/zero | tr "\\0" a')
		const helper = createApiKeyHelper({ command: [file], env })
		await expect(helper.get()).rejects.toThrow('printed more than 64 KB')
	})
})

/** A provider that answers or fails per key. */
function providerFor(
	key: string,
	behaviour: Record<string, 'ok' | 401 | 500>,
	calls: string[],
): LLMProvider {
	return {
		id: 'fake',
		name: 'Fake',
		async *chatStream(): AsyncIterable<StreamChunk> {
			calls.push(key)
			const outcome = behaviour[key]
			if (outcome === 401 || outcome === 500) {
				throw Object.assign(new Error(`status ${outcome}`), { status: outcome })
			}
			yield { id: 'c', delta: { content: `hello from ${key}` } } as unknown as StreamChunk
		},
	} as unknown as LLMProvider
}

async function drain(provider: LLMProvider): Promise<StreamChunk[]> {
	const out: StreamChunk[] = []
	for await (const chunk of provider.chatStream({} as never)) out.push(chunk)
	return out
}

describe('createHelperProvider', () => {
	it('runs the helper again on a 401 and repeats the call once with the new key', async () => {
		const calls: string[] = []
		const { run, runs } = queued('old', 'new')
		const helper = createApiKeyHelper({ command: 'x', run })
		const initial = await helper.get()
		const provider = createHelperProvider({
			helper,
			initialKey: initial,
			build: (key) => providerFor(key, { old: 401, new: 'ok' }, calls),
		})
		const chunks = await drain(provider)
		expect(calls).toEqual(['old', 'new'])
		expect(runs()).toBe(2)
		expect(JSON.stringify(chunks)).toContain('hello from new')
		expect(provider.currentKey).toBe('new')
	})

	it('gives the 401 back when the helper has no different key', async () => {
		const calls: string[] = []
		const helper = createApiKeyHelper({ command: 'x', run: queued('same').run })
		const provider = createHelperProvider({
			helper,
			initialKey: await helper.get(),
			build: (key) => providerFor(key, { same: 401 }, calls),
		})
		await expect(drain(provider)).rejects.toMatchObject({ status: 401 })
		expect(calls).toEqual(['same'])
	})

	it('does not run the helper for another failure, and not twice for one call', async () => {
		const calls: string[] = []
		const { run, runs } = queued('a', 'b')
		const helper = createApiKeyHelper({ command: 'x', run })
		const provider = createHelperProvider({
			helper,
			initialKey: await helper.get(),
			build: (key) => providerFor(key, { a: 500 }, calls),
		})
		await expect(drain(provider)).rejects.toMatchObject({ status: 500 })
		expect(runs()).toBe(1)
		const loop = createApiKeyHelper({ command: 'x', run: queued('a', 'b', 'c').run })
		const twice = createHelperProvider({
			helper: loop,
			initialKey: await loop.get(),
			build: (key) => providerFor(key, { a: 401, b: 401 }, calls),
		})
		await expect(drain(twice)).rejects.toMatchObject({ status: 401 })
	})

	it('builds the provider anew before a turn when the key changed, and keeps the driver members', async () => {
		let clock = 0
		const calls: string[] = []
		const helper = createApiKeyHelper({
			command: 'x',
			ttlMs: 10,
			now: () => clock,
			run: queued('k1', 'k2').run,
		})
		const provider = createHelperProvider({
			helper,
			initialKey: await helper.get(),
			build: (key) => providerFor(key, { k1: 'ok', k2: 'ok' }, calls),
		})
		expect(provider.id).toBe('fake')
		await provider.sync()
		expect(provider.currentKey).toBe('k1')
		clock += 11
		await provider.sync()
		expect(provider.currentKey).toBe('k2')
		await drain(provider)
		expect(calls).toEqual(['k2'])
	})
})
