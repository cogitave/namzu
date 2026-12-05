import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { type LogRecord, createLogger } from '@namzu/sdk'
import { ZenProvider } from '@namzu/zen'
import { type ZenCatalogue, type ZenCatalogueResult, parseZenCatalogue } from '@namzu/zen/catalogue'
import { findZenModel } from '@namzu/zen/models'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { __resetCliLoggerForTests, cliLogger, installCliLogging } from '../../logging.js'
import { requiresCredentialForModel } from './access.js'
import { PROVIDER_REGISTRY } from './registry.js'
import {
	ZEN_CATALOGUE_CACHE_MAX_AGE_MS,
	ZEN_CATALOGUE_CACHE_PATH,
	__resetZenCatalogueForTests,
	activeZenCatalogue,
	activeZenCatalogueSource,
	findActiveZenModel,
	isOfferableModel,
	startZenCatalogueRefresh,
	writeLastGood,
} from './zen-catalogue.js'

const homes: string[] = []
function home(): string {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-zen-catalogue-'))
	homes.push(dir)
	return dir
}

afterEach(() => {
	__resetZenCatalogueForTests()
	for (const dir of homes.splice(0)) removeTempDir(dir)
})

function capturing() {
	const records: LogRecord[] = []
	const log = createLogger({
		sink: { emit: (record) => records.push(record) },
		level: { current: 'debug' },
		resource: { 'service.name': 'namzu' },
		scope: 'test',
	})
	return {
		log,
		records,
		warnings: () => records.filter((r) => r.severityText === 'warn'),
		debugs: () => records.filter((r) => r.severityText === 'debug'),
	}
}

const model = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	name: id,
	protocol: 'chat',
	contextWindow: 100_000,
	maxOutputTokens: 8_192,
	inputModalities: ['text'],
	inputPrice: 1,
	outputPrice: 2,
	supportsToolUse: true,
	supportsStreaming: true,
	effortLevels: [],
	...extra,
})

/** A small, valid catalogue carrying a model the bundled snapshot does not know. */
function catalogue(tag = 'fresh'): ZenCatalogue {
	return parseZenCatalogue({
		version: 1,
		fetchedAt: '2026-09-22T00:00:00.000Z',
		zen: [
			model(`${tag}-model`, { contextWindow: 123_456 }),
			model('space-bunny-free', {
				inputPrice: 0,
				outputPrice: 0,
				supportsAnonymousAccess: true,
			}),
		],
		go: [model(`${tag}-go`)],
		unrouted: { zen: ['served-only'], go: [] },
	})
}

const result = (value: ZenCatalogue): ZenCatalogueResult => ({
	catalogue: value,
	report: {
		servedUndocumented: [],
		undecided: [],
		stale: [],
		orphanPrices: [],
	},
})

/** A derivation that never settles until its signal aborts — an unreachable network. */
function hanging() {
	const seen: AbortSignal[] = []
	// Settles when the derivation is first called, so a test awaits "the fetch
	// began" instead of guessing how long the disk read before it takes.
	let began: () => void = () => {}
	const fetchBegan = new Promise<void>((resolve) => {
		began = resolve
	})
	const fetchCatalogue = (options: { signal: AbortSignal }) => {
		seen.push(options.signal)
		began()
		return new Promise<ZenCatalogueResult>((_resolve, reject) => {
			options.signal.addEventListener('abort', () => reject(options.signal.reason))
		})
	}
	return { fetchCatalogue, seen, fetchBegan }
}

describe('startZenCatalogueRefresh', () => {
	/**
	 * The startup contract. The handle comes back synchronously, before the
	 * refresh has read the disk or asked the network for anything, and the
	 * refresh is still outstanding afterwards — so a caller that goes straight
	 * on with its launch is not waiting on it.
	 */
	it('returns before it reads or fetches anything, and leaves the refresh outstanding', async () => {
		const { log } = capturing()
		const { fetchCatalogue, seen, fetchBegan } = hanging()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue,
		})
		let settled = false
		void refresh.done.then(() => {
			settled = true
		})
		expect(seen).toHaveLength(0)
		// The fetch does begin, after the disk read, and the refresh is still
		// outstanding once it has: nothing here ends it but the cancel below.
		await fetchBegan
		expect(seen).toHaveLength(1)
		await Promise.resolve()
		expect(settled).toBe(false)
		refresh.cancel()
		await expect(refresh.done).resolves.toEqual({ kind: 'cancelled' })
		expect(seen[0]?.aborted).toBe(true)
	})

	it('makes a refresh that lands the active catalogue and writes it as the last-good copy', async () => {
		const dir = home()
		const { log, warnings } = capturing()
		const fresh = catalogue()
		const refresh = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue: async () => result(fresh),
		})
		await expect(refresh.done).resolves.toEqual({
			kind: 'live',
			catalogue: fresh,
		})
		expect(activeZenCatalogue()).toBe(fresh)
		expect(activeZenCatalogueSource()).toBe('live')
		expect(warnings()).toHaveLength(0)
		const stored = parseZenCatalogue(
			JSON.parse(readFileSync(join(dir, ZEN_CATALOGUE_CACHE_PATH), 'utf8')),
		)
		expect(stored).toEqual(fresh)
	})

	it('keeps the last-good copy when the next refresh fails, and says so in one line', async () => {
		const dir = home()
		await writeLastGood(join(dir, ZEN_CATALOGUE_CACHE_PATH), catalogue('cached'))
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: dir,
			log,
			cacheMaxAgeMs: 0,
			fetchCatalogue: async () => {
				throw new Error('models.dev answered 503.')
			},
		})
		await expect(refresh.done).resolves.toEqual({
			kind: 'failed',
			using: 'cache',
			reason: 'models.dev answered 503.',
		})
		expect(activeZenCatalogueSource()).toBe('cache')
		expect(findActiveZenModel('zen', 'cached-model')?.contextWindow).toBe(123_456)
		expect(warnings()).toHaveLength(1)
		expect(warnings()[0]?.attributes).toMatchObject({
			'namzu.zen_catalogue.using': 'cache',
		})
	})

	it('keeps parser internals out of the bundled fallback warning', async () => {
		const { log, warnings } = capturing()
		await expect(
			startZenCatalogueRefresh({
				home: home(),
				log,
				fetchCatalogue: async () => {
					throw new Error('Parser failed\n| raw row |')
				},
			}).done,
		).resolves.toMatchObject({ kind: 'failed', using: 'bundled' })
		expect(warnings()).toHaveLength(1)
		expect(JSON.stringify(warnings())).not.toContain('raw row')
	})

	it('falls back to the bundled snapshot with no last-good copy', async () => {
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => {
				throw new Error('offline')
			},
		})
		await expect(refresh.done).resolves.toMatchObject({
			kind: 'failed',
			using: 'bundled',
		})
		expect(activeZenCatalogue()).toBeUndefined()
		expect(findActiveZenModel('zen', 'glm-5.3-flash')).toBe(findZenModel('zen', 'glm-5.3-flash'))
		expect(warnings()).toHaveLength(1)
	})

	it.each([
		['a Go route the gateway no longer accepts', model('minimax-m3', { protocol: 'messages' })],
		['a Go model the reviewed roster now omits', model('qwen3.6-plus', { protocol: 'messages' })],
	])('rejects %s from the last-good cache when refresh fails', async (_why, oldGoModel) => {
		const dir = home()
		const path = join(dir, ZEN_CATALOGUE_CACHE_PATH)
		mkdirSync(dirname(path), { recursive: true })
		// Write the old shape directly: writeLastGood accepts a validated current
		// catalogue, while a previous release could have stored either entry.
		writeFileSync(path, JSON.stringify({ ...catalogue('cached'), go: [oldGoModel] }))
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue: async () => {
				throw new Error('offline')
			},
		})
		await expect(refresh.done).resolves.toEqual({
			kind: 'failed',
			using: 'bundled',
			reason: 'offline',
		})
		expect(activeZenCatalogue()).toBeUndefined()
		expect(activeZenCatalogueSource()).toBe('bundled')
		expect(findActiveZenModel('go', 'minimax-m3')).toBe(findZenModel('go', 'minimax-m3'))
		expect(findActiveZenModel('go', 'minimax-m3')?.protocol).toBe('chat')
		expect(findActiveZenModel('go', 'qwen3.6-plus')).toBeUndefined()
		expect(warnings()).toHaveLength(2)
		expect(warnings()[0]?.body).toBe(
			'Zen model catalogue last-good copy is not a valid catalogue; ignoring it',
		)
		expect(warnings()[1]?.attributes).toMatchObject({
			'namzu.zen_catalogue.using': 'bundled',
		})
	})

	it('rejects a last-good cache with an unverified anonymous flag and falls back to the bundled model', async () => {
		const dir = home()
		const path = join(dir, ZEN_CATALOGUE_CACHE_PATH)
		mkdirSync(dirname(path), { recursive: true })
		const old = catalogue('cached')
		writeFileSync(
			path,
			JSON.stringify({
				...old,
				zen: [
					...old.zen,
					model('big-pickle', {
						inputPrice: 0,
						outputPrice: 0,
						supportsAnonymousAccess: true,
					}),
				],
			}),
		)
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue: async () => {
				throw new Error('offline')
			},
		})
		await expect(refresh.done).resolves.toMatchObject({
			kind: 'failed',
			using: 'bundled',
		})
		expect(activeZenCatalogue()).toBeUndefined()
		expect(findActiveZenModel('zen', 'big-pickle')?.supportsAnonymousAccess).toBeUndefined()
		expect(findActiveZenModel('zen', 'space-bunny-free')?.supportsAnonymousAccess).toBe(true)
		expect(warnings()).toHaveLength(2)
	})

	it.each([
		['a torn write', (text: string) => text.slice(0, Math.floor(text.length / 2))],
		[
			'a hand edit with a field it does not know',
			(text: string) => text.replace('"version":1', '"version":1,"extra":1'),
		],
		[
			'a model with a protocol it cannot route',
			(text: string) => text.replace('"protocol":"chat"', '"protocol":"smtp"'),
		],
	])('never adopts %s as a half-parsed list', async (_why, damage) => {
		const dir = home()
		const path = join(dir, ZEN_CATALOGUE_CACHE_PATH)
		await writeLastGood(path, catalogue('cached'))
		writeFileSync(path, damage(readFileSync(path, 'utf8')))
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue: async () => {
				throw new Error('offline')
			},
		})
		await expect(refresh.done).resolves.toMatchObject({
			kind: 'failed',
			using: 'bundled',
		})
		expect(activeZenCatalogue()).toBeUndefined()
		expect(findActiveZenModel('zen', 'cached-model')).toBeUndefined()
		// One line for the refused copy, one for the refresh.
		expect(warnings()).toHaveLength(2)
	})

	it('gives up within its budget rather than holding the launch', async () => {
		const { log, warnings, debugs } = capturing()
		const { fetchCatalogue } = hanging()
		const started = Date.now()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue,
			budgetMs: 50,
		})
		await expect(refresh.done).resolves.toEqual({
			kind: 'failed',
			using: 'bundled',
			reason: 'the refresh did not finish within 50ms',
		})
		expect(Date.now() - started).toBeLessThan(2_000)
		expect(warnings()).toHaveLength(0)
		expect(debugs()).toHaveLength(1)
	})

	it('says an unreachable network quietly: the reason is on a debug line, not a warning', async () => {
		const { log, warnings, debugs } = capturing()
		const reason = 'https://models.dev/api.json could not be read after 1 attempt: fetch failed'
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => {
				throw new Error(reason)
			},
		})
		await expect(refresh.done).resolves.toEqual({ kind: 'failed', using: 'bundled', reason })
		expect(warnings()).toHaveLength(0)
		expect(debugs()[0]?.attributes).toMatchObject({ 'namzu.zen_catalogue.reason': reason })
	})

	it('still warns when a source answered and was wrong', async () => {
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => {
				throw new Error('https://models.dev/api.json answered 404 — the branch or the path moved.')
			},
		})
		await refresh.done
		expect(warnings()).toHaveLength(1)
	})

	it('still warns when a source answered with a server error after its attempts', async () => {
		const { log, warnings } = capturing()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => {
				throw new Error(
					'https://models.dev/api.json could not be read after 2 attempts: https://models.dev/api.json answered 503.',
				)
			},
		})
		await refresh.done
		expect(warnings()).toHaveLength(1)
	})

	it('uses a recent last-good copy without fetching, and fetches once it is old', async () => {
		const dir = home()
		const path = join(dir, ZEN_CATALOGUE_CACHE_PATH)
		await writeLastGood(path, catalogue('cached'))
		const { statSync } = await import('node:fs')
		const written = statSync(path).mtimeMs
		let fetches = 0
		const fetchCatalogue = async (): Promise<ZenCatalogueResult> => {
			fetches++
			return result(catalogue('live'))
		}
		const { log, warnings } = capturing()
		const recent = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue,
			now: () => written + 60_000,
		})
		await expect(recent.done).resolves.toMatchObject({ kind: 'fresh-cache' })
		expect(fetches).toBe(0)
		expect(activeZenCatalogueSource()).toBe('cache')

		const old = startZenCatalogueRefresh({
			home: dir,
			log,
			fetchCatalogue,
			now: () => written + 7 * 60 * 60 * 1000,
		})
		await expect(old.done).resolves.toMatchObject({ kind: 'live' })
		expect(fetches).toBe(1)
		expect(warnings()).toHaveLength(0)
	})

	it('logs nothing when the launch ends first', async () => {
		const { log, records } = capturing()
		const { fetchCatalogue } = hanging()
		const refresh = startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue,
		})
		refresh.cancel()
		await expect(refresh.done).resolves.toEqual({ kind: 'cancelled' })
		expect(records).toHaveLength(0)
	})

	it('reaches providers and credential checks built before it landed', async () => {
		const provider = new ZenProvider({
			apiKey: 'fixture',
			catalogue: activeZenCatalogue,
		})
		const zenEntry = PROVIDER_REGISTRY.zen
		expect(await provider.resolveContextWindow('fresh-model')).toBeUndefined()
		expect(requiresCredentialForModel(zenEntry, 'space-bunny-free')).toBe(false)
		const { log } = capturing()
		const fresh = catalogue()
		await startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => result(fresh),
		}).done
		expect(await provider.resolveContextWindow('fresh-model')).toBe(123_456)
		expect(requiresCredentialForModel(zenEntry, 'space-bunny-free')).toBe(false)
	})

	it('withdraws experimental keyless access when the active catalogue reprices a free model', async () => {
		const zenEntry = PROVIDER_REGISTRY.zen
		expect(requiresCredentialForModel(zenEntry, 'big-pickle')).toBe(false)
		const fresh = parseZenCatalogue({
			...catalogue(),
			zen: [model('big-pickle')],
		})
		await startZenCatalogueRefresh({
			home: home(),
			log: capturing().log,
			fetchCatalogue: async () => result(fresh),
		}).done
		expect(requiresCredentialForModel(zenEntry, 'big-pickle')).toBe(true)
		expect(requiresCredentialForModel(zenEntry, 'space-bunny-free')).toBe(false)
	})

	it('withdraws keyless Space Bunny when the active catalogue prices it', async () => {
		const zenEntry = PROVIDER_REGISTRY.zen
		const fresh = parseZenCatalogue({
			...catalogue(),
			zen: [
				model('space-bunny-free', { supportsAnonymousAccess: true }),
				model('big-pickle', { inputPrice: 0, outputPrice: 0 }),
			],
		})
		await startZenCatalogueRefresh({
			home: home(),
			log: capturing().log,
			fetchCatalogue: async () => result(fresh),
		}).done
		expect(requiresCredentialForModel(zenEntry, 'space-bunny-free')).toBe(true)
		expect(requiresCredentialForModel(zenEntry, 'big-pickle')).toBe(false)
	})

	/**
	 * The TUI installs its ring buffer, and `exec --json` its NDJSON sink, after
	 * the refresh has started; each rebuilds the process logger. A refresh that
	 * kept the logger it started with would write its failure through the sink
	 * that was current at launch: raw text under Ink, or a pretty line on a
	 * stderr a host parses as NDJSON.
	 */
	it('writes each line through the process logger current when the line is logged', async () => {
		const before: LogRecord[] = []
		const after: LogRecord[] = []
		let fail: (error: Error) => void = () => {}
		let began: () => void = () => {}
		const fetchBegan = new Promise<void>((resolve) => {
			began = resolve
		})
		try {
			installCliLogging({ emit: (record) => before.push(record) }, 'debug')
			const refresh = startZenCatalogueRefresh({
				home: home(),
				log: cliLogger,
				fetchCatalogue: () =>
					new Promise<ZenCatalogueResult>((_resolve, reject) => {
						fail = reject
						began()
					}),
			})
			await fetchBegan
			installCliLogging({ emit: (record) => after.push(record) }, 'debug')
			fail(new Error('offline'))
			await expect(refresh.done).resolves.toMatchObject({
				kind: 'failed',
				reason: 'offline',
			})
			expect(before).toHaveLength(0)
			expect(after.map((record) => record.body)).toEqual([
				'Zen model catalogue refresh failed; keeping the catalogue already in use',
			])
		} finally {
			__resetCliLoggerForTests()
		}
	})

	it('offers every model except a Zen id the active catalogue serves with no known wire', async () => {
		expect(isOfferableModel('zen', 'served-only')).toBe(true)
		const { log } = capturing()
		await startZenCatalogueRefresh({
			home: home(),
			log,
			fetchCatalogue: async () => result(catalogue()),
		}).done
		expect(isOfferableModel('zen', 'served-only')).toBe(false)
		expect(isOfferableModel('zen', 'fresh-model')).toBe(true)
		// Unrouted is per service, and means nothing to another provider.
		expect(isOfferableModel('zen-go', 'served-only')).toBe(true)
		expect(isOfferableModel('openrouter', 'served-only')).toBe(true)
	})

	it('writes the last-good copy atomically, leaving no temp file behind', async () => {
		const dir = home()
		const path = join(dir, ZEN_CATALOGUE_CACHE_PATH)
		mkdirSync(dirname(path), { recursive: true })
		await writeLastGood(path, catalogue('first'))
		await writeLastGood(path, catalogue('second'))
		const { readdirSync } = await import('node:fs')
		expect(readdirSync(dirname(path))).toEqual(['zen-catalogue.json'])
		expect(parseZenCatalogue(JSON.parse(readFileSync(path, 'utf8'))).zen[0]?.id).toBe(
			'second-model',
		)
	})

	it('warns about a moved source once per cache period, then quietly, and again after it', async () => {
		const dir = home()
		let clock = 1_000_000
		const gone = async (): Promise<ZenCatalogueResult> => {
			throw new Error('https://example.test/go.mdx answered 404 — the branch or the path moved.')
		}
		const launch = async () => {
			const { log, warnings, debugs } = capturing()
			await startZenCatalogueRefresh({
				home: dir,
				log,
				now: () => clock,
				fetchCatalogue: gone,
			}).done
			return { warned: warnings().length, quiet: debugs().length }
		}
		expect((await launch()).warned).toBe(1)
		// Launches inside the period keep the reason on a debug line.
		clock += 60_000
		expect(await launch()).toMatchObject({ warned: 0, quiet: 1 })
		clock += ZEN_CATALOGUE_CACHE_MAX_AGE_MS - 120_000
		expect((await launch()).warned).toBe(0)
		// Past it, one more warning.
		clock += 120_000
		expect((await launch()).warned).toBe(1)
	})

	it('forgets the failure once a refresh lands, so a later failure warns again', async () => {
		const dir = home()
		// The default period and a fake clock: a zero period would make the old
		// record read as expired whether or not it was removed.
		let clock = 1_000_000
		const fail = async (): Promise<ZenCatalogueResult> => {
			throw new Error('models.dev answered 503.')
		}
		const launch = async (fetchCatalogue: () => Promise<ZenCatalogueResult>) => {
			const { log, warnings, debugs } = capturing()
			await startZenCatalogueRefresh({ home: dir, log, now: () => clock, fetchCatalogue }).done
			return { warned: warnings().length, quiet: debugs().length }
		}
		expect((await launch(fail)).warned).toBe(1)
		// Still inside the period: quiet, as without any refresh in between.
		clock += 60_000
		expect(await launch(fail)).toMatchObject({ warned: 0, quiet: 1 })
		// A refresh lands inside the same period, then the source fails again.
		clock += 60_000
		await launch(async () => result(catalogue()))
		clock += 60_000
		expect((await launch(fail)).warned).toBe(1)
		// That warning starts a new period of its own.
		clock += 60_000
		expect((await launch(fail)).warned).toBe(0)
	})
})
