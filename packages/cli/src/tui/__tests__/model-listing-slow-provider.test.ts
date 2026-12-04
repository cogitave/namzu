/**
 * The live list of a slow provider: waited for as long as the caller allows, kept for the next
 * slow answer, and reported by `providers list` from the saved copy when it does not arrive.
 * The provider answers when the test says so and the deadline is advanced on a fake clock.
 */
import { type LLMProvider, ProviderRegistry } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { providerModels } from '../../commands/host-queries.js'
import { type DetectedProvider, PROVIDER_REGISTRY } from '../../integrations/providers/index.js'
import type {
	CachedModelListing,
	ModelListingCache,
} from '../../integrations/providers/model-listing-cache.js'
import { modelListingCacheKey } from '../../integrations/providers/model-listing-cache.js'

vi.mock('../../integrations/providers/register.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/providers/register.js')>()
	return { ...actual, ensureRegistered: vi.fn(async () => {}) }
})

const { describeProviderModels, readCachedModelListing } = await import('../agent.js')

const detected: DetectedProvider = {
	entry: PROVIDER_REGISTRY.codex,
	source: { kind: 'codex-file', path: '/fixture/auth.json' },
	apiKey: 'fixture-token',
	codex: { accountId: 'fixture-account', origin: 'codex-file' },
	alternatives: [],
}

function memoryCache(): ModelListingCache & { entries: Map<string, CachedModelListing> } {
	const entries = new Map<string, CachedModelListing>()
	return {
		entries,
		read: async (key) => entries.get(key),
		write: async (key, models, at) => {
			entries.set(key, { models, at })
		},
	}
}

/** A provider whose list is answered by the test, and which gives up when asked to abort. */
function slowProvider() {
	let answer: (models: unknown[]) => void = () => {}
	const provider: LLMProvider = {
		id: 'slow',
		name: 'Slow',
		chatStream: async function* () {},
		listModels: (signal?: AbortSignal) =>
			new Promise((resolve, reject) => {
				answer = resolve as (models: unknown[]) => void
				signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
			}) as never,
	}
	return { provider, answer: (models: unknown[]) => answer(models) }
}

const info = (id: string) => ({
	id,
	name: `Model ${id}`,
	supportsToolUse: true,
	supportsStreaming: true,
})

let slow: ReturnType<typeof slowProvider>
beforeEach(() => {
	vi.useFakeTimers()
	slow = slowProvider()
	vi.spyOn(ProviderRegistry, 'create').mockImplementation(
		() => ({ provider: slow.provider, capabilities: {} }) as never,
	)
})
afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe('a slow live model list', () => {
	it('is waited for under a long deadline and saved when it arrives', async () => {
		const cache = memoryCache()
		const pending = describeProviderModels('codex', detected, undefined, {
			deadlineMs: 30_000,
			cache,
			now: () => 1234,
		})
		// Longer than the old three seconds, shorter than the deadline: still waiting.
		await vi.advanceTimersByTimeAsync(5_900)
		slow.answer([info('gpt-a'), info('gpt-b')])
		const listing = await pending
		expect(listing.kind).toBe('ok')
		const key = modelListingCacheKey('codex', detected)
		expect(cache.entries.get(key)).toEqual({
			at: 1234,
			models: [expect.objectContaining({ id: 'gpt-a' }), expect.objectContaining({ id: 'gpt-b' })],
		})
		expect((await readCachedModelListing('codex', detected, cache))?.models).toHaveLength(2)
	})

	it('times out at the deadline it was given, and saves nothing', async () => {
		const cache = memoryCache()
		const pending = describeProviderModels('codex', detected, undefined, {
			deadlineMs: 3_000,
			cache,
		})
		await vi.advanceTimersByTimeAsync(3_001)
		expect(await pending).toEqual({ kind: 'timeout' })
		expect(cache.entries.size).toBe(0)
	})
})

describe('providers list rows', () => {
	const deps = (listing: () => Promise<unknown>, cached?: CachedModelListing) => ({
		describe: vi.fn(async (..._args: unknown[]) => (await listing()) as never),
		readCached: async () => cached,
		now: () => 10_000 + 90_000,
		deadlineMs: 30_000,
	})
	const savedList: CachedModelListing = {
		at: 10_000,
		models: [
			{ id: 'gpt-a', name: 'Model a' },
			{ id: 'gpt-b', name: 'Model b' },
		],
	}

	it('reports the live list when the provider answers', async () => {
		const row = await providerModels(
			'codex',
			detected,
			deps(async () => ({ kind: 'ok', models: [{ id: 'live', name: 'Live' }] }), savedList),
		)
		expect(row).toEqual({ models: [{ id: 'live', name: 'Live' }], modelsSource: 'live' })
	})

	it('reports the saved list, marked cached with its age, when the provider timed out', async () => {
		const row = await providerModels(
			'codex',
			detected,
			deps(async () => ({ kind: 'timeout' }), savedList),
		)
		expect(row).toEqual({
			models: [
				{ id: 'gpt-a', name: 'Model a' },
				{ id: 'gpt-b', name: 'Model b' },
			],
			modelsSource: 'cached',
			modelsCachedAt: new Date(10_000).toISOString(),
			modelsAgeSeconds: 90,
		})
	})

	it('waits only briefly for a live list when it has a saved one, long when it has not', async () => {
		const withSaved = deps(async () => ({ kind: 'timeout' }), savedList)
		await providerModels('codex', detected, withSaved)
		expect((withSaved.describe.mock.calls[0] as unknown[])[3]).toMatchObject({ deadlineMs: 3_000 })
		const without = deps(async () => ({ kind: 'timeout' }))
		await providerModels('codex', detected, without)
		expect((without.describe.mock.calls[0] as unknown[])[3]).toMatchObject({ deadlineMs: 30_000 })
	})

	it('reports no list only when nothing was ever saved', async () => {
		const row = await providerModels(
			'codex',
			detected,
			deps(async () => {
				throw new Error('down')
			}),
		)
		expect(row).toEqual({ models: [], modelsSource: 'none' })
	})
})
