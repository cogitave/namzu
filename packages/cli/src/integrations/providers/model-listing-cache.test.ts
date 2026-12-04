import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	createModelListingCache,
	describeListingAge,
	modelListingCacheKey,
} from './model-listing-cache.js'

let dir: string
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'namzu-listing-cache-'))
})
afterEach(() => removeTempDir(dir))

describe('model listing cache', () => {
	it('keeps one list per provider and account, and never writes the credential', async () => {
		const file = join(dir, 'model-listings.json')
		const cache = createModelListingCache(file)
		const a = modelListingCacheKey('codex', { codex: { accountId: 'acct-a', origin: 'stored' } })
		const b = modelListingCacheKey('codex', { codex: { accountId: 'acct-b', origin: 'stored' } })
		const key = modelListingCacheKey('openai', { apiKey: 'sk-secret-value' })
		expect(a).not.toBe(b)
		await cache.write(a, [{ id: 'm1', name: 'M1', contextWindow: 1000 }], 5)
		await cache.write(key, [{ id: 'm2', name: 'M2' }], 6)
		expect((await cache.read(a))?.models).toEqual([{ id: 'm1', name: 'M1', contextWindow: 1000 }])
		expect(await cache.read(b)).toBeUndefined()
		const raw = await readFile(file, 'utf8')
		expect(raw).not.toContain('sk-secret-value')
		expect(raw).not.toContain('acct-a')
	})

	it('keeps every provider list when several writes arrive together', async () => {
		const file = join(dir, 'model-listings.json')
		const providers = ['codex', 'openai', 'ollama']
		const cache = createModelListingCache(file)
		await cache.write('existing', [{ id: 'old', name: 'Old' }], 1)
		await Promise.all(
			providers.map((id) => createModelListingCache(file).write(id, [{ id, name: id }], 2)),
		)
		expect(await cache.read('existing')).toEqual({ at: 1, models: [{ id: 'old', name: 'Old' }] })
		for (const id of providers) {
			expect(await cache.read(id)).toEqual({ at: 2, models: [{ id, name: id }] })
		}
	})

	it('ignores an empty list, a foreign file and a damaged entry', async () => {
		const file = join(dir, 'model-listings.json')
		const cache = createModelListingCache(file)
		await cache.write('k', [], 1)
		expect(await cache.read('k')).toBeUndefined()
		await writeFile(file, '{"version":99,"entries":{}}')
		expect(await cache.read('k')).toBeUndefined()
		await writeFile(
			file,
			JSON.stringify({ version: 1, entries: { k: { at: 1, models: [{ id: 3 }] } } }),
		)
		expect(await cache.read('k')).toBeUndefined()
	})

	it('describes an age in plain words', () => {
		expect(describeListingAge(0, 30_000)).toBe('a moment ago')
		expect(describeListingAge(0, 10 * 60_000)).toBe('10 minutes ago')
		expect(describeListingAge(0, 5 * 3_600_000)).toBe('5 hours ago')
		expect(describeListingAge(0, 3 * 86_400_000)).toBe('3 days ago')
	})
})
