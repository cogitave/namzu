import { afterEach, describe, expect, it, vi } from 'vitest'

import { priceCell } from '../catalogue/derive.js'
import {
	ZenCatalogueFormatError,
	ZenCatalogueSourceError,
	type ZenCatalogueSources,
	buildZenCatalogue,
	fetchZenCatalogue,
	findZenCatalogueModel,
	parseZenCatalogue,
} from '../catalogue/index.js'
import { ZenGoProvider, ZenProvider } from '../client.js'
import { ZEN_OMITTED_MODELS, findZenModel, getZenModels } from '../models.js'

const ZEN_HOST = 'https://opencode.ai/zen/v1'
const GO_HOST = 'https://opencode.ai/zen/go/v1'
const CHAT = '@ai-sdk/openai-compatible'
const MESSAGES = '@ai-sdk/anthropic'

const row = (host: string, name: string, id: string, path: string, npm: string) =>
	`| ${name} | ${id} | \`${host}${path}\` | \`${npm}\` |`

const ZEN_PAGE = [
	'| Model | Model ID | Endpoint | AI SDK Package |',
	'| --- | --- | --- | --- |',
	row(ZEN_HOST, 'Alpha Chat', 'alpha-chat', '/chat/completions', CHAT),
	row(ZEN_HOST, 'Beta Messages', 'beta-messages', '/messages', MESSAGES),
	row(ZEN_HOST, 'Gamma Free', 'gamma-free', '/chat/completions', CHAT),
	'',
	'| Model | Input | Output | Cached Read |',
	'| --- | --- | --- | --- |',
	'| Alpha Chat | $1.50 | $6.00 | $0.15 |',
	'| Beta Messages | $3.00 | $15.00 | $0.30 |',
	'',
	'The free models:',
	'',
	'- Gamma Free is available on OpenCode for a limited time.',
	'',
].join('\n')

const GO_PAGE = [
	'| Model | Model ID | Endpoint | AI SDK Package |',
	'| --- | --- | --- | --- |',
	row(GO_HOST, 'Go Chat', 'go-chat', '/chat/completions', CHAT),
	'',
	'| Model | Input | Output | Cached Read |',
	'| --- | --- | --- | --- |',
	'| Go Chat | $1.00 | $2.00 | $0.10 |',
	'',
].join('\n')

const GO_PAGE_WITH_PROSE = [
	'## Endpoints',
	'',
	'See the service console for model IDs, endpoints, and SDK packages.',
	'',
	...GO_PAGE.split('\n').slice(4),
].join('\n')

const goApiModel = {
	id: 'go-chat',
	name: 'Go Chat',
	api: { 'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' } },
}

function goProseSources(data: unknown[], go = GO_PAGE_WITH_PROSE): ZenCatalogueSources {
	const input = sources()
	return {
		...input,
		docs: { ...input.docs, go },
		served: { ...input.served, go: JSON.stringify({ data }) },
	}
}

const entry = (context: number, output: number, input: string[], tools = true) => ({
	limit: { context, output },
	modalities: { input },
	tool_call: tools,
})

const MODELS_DEV = {
	opencode: {
		models: {
			'alpha-chat': {
				...entry(200_000, 64_000, ['text', 'pdf']),
				reasoning_options: [{ type: 'effort', values: ['low', 'high'] }],
			},
			'beta-messages': entry(1_000_000, 128_000, ['text', 'image']),
			'gamma-free': entry(262_144, 131_072, ['text'], false),
		},
	},
	'opencode-go': { models: { 'go-chat': entry(131_072, 32_768, ['text']) } },
}

const served = (ids: string[]) =>
	JSON.stringify({
		object: 'list',
		data: ids.map((id) => ({
			id,
			object: 'model',
			created: 0,
			owned_by: 'opencode',
		})),
	})

function sources(overrides: Partial<ZenCatalogueSources> = {}): ZenCatalogueSources {
	return {
		docs: { zen: ZEN_PAGE, go: GO_PAGE },
		modelsDev: JSON.stringify(MODELS_DEV),
		served: {
			zen: served(['alpha-chat', 'beta-messages', 'gamma-free', 'hidden-model']),
			go: served(['go-chat']),
		},
		...overrides,
	}
}

/** A fixture carries a handful of models; the bundled snapshot's floor is not its business. */
const FIXTURE = { omissions: [] as string[], baseline: { zen: [], go: [] } }
const build = (input = sources()) =>
	buildZenCatalogue(input, {
		omissions: new Set(FIXTURE.omissions),
		baseline: FIXTURE.baseline,
		fetchedAt: new Date('2026-09-22T00:00:00.000Z'),
	})

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

const NAME_REFUSED = /control,\n {2}format or separator character/

describe('buildZenCatalogue', () => {
	it('derives Go routes from the served model API when Endpoints is prose', () => {
		const { catalogue } = build(goProseSources([goApiModel]))
		expect(findZenCatalogueModel(catalogue, 'go', 'go-chat')).toMatchObject({
			name: 'Go Chat',
			protocol: 'chat',
			inputPrice: 1,
			outputPrice: 2,
		})
	})

	it.each([
		['messages', 'anthropic/v1', 'messages'],
		['responses', 'openai/v1', 'responses'],
		['generate-content', 'google/v1beta', 'google'],
	])(
		'uses the native %s route and served prices when the page links to prices',
		(api, path, protocol) => {
			const model = {
				...goApiModel,
				api: { [api]: { base_url: `https://opencode.ai/inference/go/${path}` } },
				cost: { text: { input: { price: 0 }, output: { price: 3 } } },
			}
			const { catalogue } = build(
				goProseSources(
					[model, { id: 'go-embedding', type: 'embedding' }],
					'## Endpoints\nSee the service console for routes and prices.',
				),
			)
			expect(findZenCatalogueModel(catalogue, 'go', 'go-chat')).toMatchObject({
				protocol,
				inputPrice: 0,
				outputPrice: 3,
			})
			expect(findZenCatalogueModel(catalogue, 'go', 'go-embedding')).toBeUndefined()
		},
	)

	it.each([
		['the recommended', 'messages', 'messages'],
		['the first supported when the recommended is unsupported', 'interactions', 'chat'],
	])('reads %s api when a model states several', (_label, recommended, protocol) => {
		const model = {
			...goApiModel,
			recommended_api: recommended,
			api: {
				'chat-completions': { base_url: 'https://opencode.ai/inference/go/openai/v1' },
				messages: { base_url: 'https://opencode.ai/inference/go/anthropic/v1' },
				interactions: { base_url: 'https://opencode.ai/inference/go/google/v1beta' },
			},
		}
		const { catalogue } = build(goProseSources([model]))
		expect(findZenCatalogueModel(catalogue, 'go', 'go-chat')).toMatchObject({ protocol })
	})

	it.each([
		['missing api', [{ id: 'go-chat' }], /Endpoints.*no supported api protocol/],
		['duplicate ids', [goApiModel, goApiModel], /Go \/models data array repeats/i],
		[
			'a foreign base URL',
			[{ ...goApiModel, api: { messages: { base_url: 'https://example.test/zen/go/v1' } } }],
			/Endpoints.*host is not the service/,
		],
	])('refuses Go prose sources with %s', (_label, data, message) => {
		expect(() => build(goProseSources(data))).toThrow(ZenCatalogueSourceError)
		expect(() => build(goProseSources(data))).toThrow(message)
	})

	it('ignores two-column usage tables containing several code values', () => {
		const usage = [
			'| Field | Meaning |',
			'| --- | --- |',
			'| `status` | Either `ready` or `limited`. |',
			'| `percent` | A number from `0` to `100`. |',
		].join('\n')
		const catalogue = build(
			sources({ docs: { zen: ZEN_PAGE, go: `${GO_PAGE}\n${usage}` } }),
		).catalogue
		expect(findZenCatalogueModel(catalogue, 'go', 'go-chat')?.id).toBe('go-chat')
	})

	it('carries on past a row whose wire the driver does not speak, and reports it undecided', () => {
		// A page that grew a row pairing a package the driver does not implement
		// with a path on the service's own host: the model is not carried, its
		// reason is reported, and every other row is derived as before. This is
		// what lets a refresh land when upstream adds a new endpoint family
		// before the driver supports it.
		const page = [
			row(
				'https://opencode.ai/inference/openai/v1',
				'Alpha Chat',
				'alpha-chat',
				'/chat/completions',
				CHAT,
			),
			row(
				'https://opencode.ai/inference/openai/v1',
				'Gamma Free',
				'gamma-free',
				'/chat/completions',
				CHAT,
			),
			row(
				'https://opencode.ai/inference/openai/v1',
				'Delta New Wire',
				'delta-new-wire',
				'/chat/completions',
				'@ai-sdk/newwire',
			),
			'',
			'| Model | Input | Output | Cached Read |',
			'| --- | --- | --- | --- |',
			'| Alpha Chat | $1.50 | $6.00 | $0.15 |',
			'| Gamma Free | $1.50 | $6.00 | $0.15 |',
			'| Delta New Wire | $1.50 | $6.00 | $0.15 |',
			'',
			'The free models:',
			'',
			'- Alpha Chat is available on OpenCode for a limited time.',
			'',
		].join('\n')
		const modelsDev = {
			...MODELS_DEV,
			opencode: {
				models: {
					...MODELS_DEV.opencode.models,
					'gamma-free': entry(262_144, 131_072, ['text']),
					'delta-new-wire': entry(262_144, 131_072, ['text']),
				},
			},
		}
		const { catalogue, report } = build(
			sources({
				docs: { zen: page, go: GO_PAGE },
				modelsDev: JSON.stringify(modelsDev),
				served: { zen: served(['alpha-chat', 'gamma-free']), go: served(['go-chat']) },
			}),
		)
		expect(catalogue.zen.map((model) => model.id)).toEqual(['alpha-chat', 'gamma-free'])
		expect(report.undecided).toEqual([
			[
				'zen/delta-new-wire',
				'with a package that is not one of the 4 routes this driver implements',
			],
		])
		expect(catalogue.go.map((model) => model.id)).toEqual(['go-chat'])
	})

	it('rejects the whole result when a row settles a model on a foreign host', () => {
		const page = [
			row(ZEN_HOST, 'Alpha Chat', 'alpha-chat', '/chat/completions', CHAT),
			row(ZEN_HOST, 'Beta Messages', 'beta-messages', '/messages', MESSAGES),
			row(ZEN_HOST, 'Gamma Free', 'gamma-free', '/chat/completions', CHAT),
			'| Sabotaged | saboteur | `https://evil.example/chat/completions` | `@ai-sdk/openai-compatible` |',
			'',
			'| Model | Input | Output | Cached Read |',
			'| --- | --- | --- | --- |',
			'| Alpha Chat | $1.50 | $6.00 | $0.15 |',
			'| Beta Messages | $3.00 | $15.00 | $0.30 |',
			'| Sabotaged | $1.50 | $6.00 | $0.15 |',
			'',
			'The free models:',
			'',
			'- Alpha Chat is available on OpenCode for a limited time.',
			'',
		].join('\n')
		expect(() => build(sources({ docs: { zen: page, go: GO_PAGE } }))).toThrow(
			ZenCatalogueSourceError,
		)
		expect(() => build(sources({ docs: { zen: page, go: GO_PAGE } }))).toThrow(
			/host is not the service/,
		)
	})

	it('derives models in exactly the shape the bundled snapshot carries', () => {
		const { catalogue } = build()
		expect(catalogue.zen).toEqual([
			{
				id: 'alpha-chat',
				name: 'Alpha Chat',
				protocol: 'chat',
				contextWindow: 200_000,
				maxOutputTokens: 64_000,
				inputModalities: ['text', 'document'],
				inputPrice: 1.5,
				outputPrice: 6,
				supportsToolUse: true,
				supportsStreaming: true,
				effortLevels: ['low', 'high'],
			},
			{
				id: 'beta-messages',
				name: 'Beta Messages',
				protocol: 'messages',
				contextWindow: 1_000_000,
				maxOutputTokens: 128_000,
				inputModalities: ['text', 'image'],
				inputPrice: 3,
				outputPrice: 15,
				supportsToolUse: true,
				supportsStreaming: true,
				effortLevels: [],
			},
			{
				id: 'gamma-free',
				name: 'Gamma Free',
				protocol: 'chat',
				contextWindow: 262_144,
				maxOutputTokens: 131_072,
				inputModalities: ['text'],
				inputPrice: 0,
				outputPrice: 0,
				supportsToolUse: false,
				supportsStreaming: true,
				effortLevels: [],
			},
		])
		// Key for key, a derived entry spells what a bundled one spells.
		const bundled = findZenModel('zen', 'glm-5.3-flash')
		expect(Object.keys(catalogue.zen[1] ?? {}).sort()).toEqual(Object.keys(bundled ?? {}).sort())
		expect(catalogue.fetchedAt).toBe('2026-09-22T00:00:00.000Z')
		expect(Object.isFrozen(catalogue)).toBe(true)
		expect(Object.isFrozen(catalogue.zen[0])).toBe(true)
	})

	it('names a served id it cannot route, and guesses no wire for it', () => {
		const { catalogue, report } = build()
		expect(catalogue.zen.some((model) => model.id === 'hidden-model')).toBe(false)
		expect(catalogue.unrouted).toEqual({ zen: ['hidden-model'], go: [] })
		expect(report.servedUndocumented).toEqual(['zen/hidden-model'])
	})

	it('honours the bundled review decisions by default', () => {
		const omitted = ZEN_OMITTED_MODELS.find((key) => key.startsWith('zen/'))
		expect(omitted).toBeDefined()
		const id = (omitted as string).slice('zen/'.length)
		const withOmitted = sources({
			served: {
				zen: served(['alpha-chat', 'beta-messages', 'gamma-free', id]),
				go: served(['go-chat']),
			},
		})
		const { catalogue } = buildZenCatalogue(withOmitted, {
			baseline: FIXTURE.baseline,
		})
		expect(catalogue.unrouted.zen).not.toContain(id)
	})

	it.each([
		[
			'a route row the rules no longer read',
			sources({
				docs: {
					zen: `${ZEN_PAGE}\n| Odd | odd_id | \`${ZEN_HOST}/messages\` | \`${MESSAGES}\` |\n`,
					go: GO_PAGE,
				},
			}),
			/did not read as one/,
		],
		['a models.dev that is not JSON', sources({ modelsDev: '<html>502</html>' }), /not JSON/],
		[
			'a models.dev missing a provider',
			sources({ modelsDev: JSON.stringify({ opencode: MODELS_DEV.opencode }) }),
			/opencode-go/,
		],
		[
			'a served answer with no ids',
			sources({ served: { zen: served([]), go: served(['go-chat']) } }),
			/lists no models at all/,
		],
		[
			'a hostile endpoint cell',
			sources({
				docs: {
					zen: ZEN_PAGE.replace(`${ZEN_HOST}/messages`, 'https://evil.example/messages'),
					go: GO_PAGE,
				},
			}),
			/host is not the service/,
		],
		[
			'an effort level the SDK cannot send',
			sources({
				modelsDev: JSON.stringify({
					...MODELS_DEV,
					opencode: {
						models: {
							...MODELS_DEV.opencode.models,
							'alpha-chat': {
								...MODELS_DEV.opencode.models['alpha-chat'],
								reasoning_options: [{ type: 'effort', values: ['turbo'] }],
							},
						},
					},
				}),
			}),
			/turbo/,
		],
	])('refuses the whole result on %s, never a partial list', (_why, input, message) => {
		expect(() => build(input)).toThrow(ZenCatalogueSourceError)
		expect(() => build(input)).toThrow(message)
	})

	it.each([
		['an escape sequence', 'Alpha\x1b]52;c;aGk=\x07\x1b[2J Chat', NAME_REFUSED],
		['a C1 control', 'Alpha\u009b2J Chat', NAME_REFUSED],
		['a bidi override', 'Alpha \u202eChat', NAME_REFUSED],
		// `.` stops at U+2028, so this row is refused as one the rules cannot read.
		['a line separator', 'Alpha\u2028Chat', /shaped like a route row/],
	])('refuses a route row whose model name carries %s', (_why, name, message) => {
		const input = sources({
			docs: {
				zen: ZEN_PAGE.replace('| Alpha Chat | alpha-chat', `| ${name} | alpha-chat`),
				go: GO_PAGE,
			},
		})
		expect(() => build(input)).toThrow(ZenCatalogueSourceError)
		expect(() => build(input)).toThrow(message)
	})

	it('carries no bundled model whose name a terminal would interpret', () => {
		for (const service of ['zen', 'go'] as const) {
			for (const model of getZenModels(service)) {
				expect(model.name).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u)
			}
		}
	})

	it('refuses a roster that collapsed past the floor of its baseline', () => {
		expect(() =>
			buildZenCatalogue(sources(), {
				baseline: { zen: Array.from({ length: 10 }), go: [] },
			}),
		).toThrow(/past the floor/)
		// The default baseline is the bundled snapshot.
		expect(() => buildZenCatalogue(sources())).toThrow(/past the floor/)
	})

	// A derivation is held to the checks its own stored copy will face. Each of
	// these used to build, become the session's roster, and then be refused by
	// `parseZenCatalogue` on the next launch's read of the last-good copy.
	it('reads a price cell with two decimal points as no price, never as NaN', () => {
		expect(priceCell('$1.2.3')).toBeUndefined()
		expect(priceCell('$1.')).toBeUndefined()
		expect(priceCell('$.5')).toBeUndefined()
		expect(priceCell('$1.50')).toBe(1.5)
		expect(priceCell('$12')).toBe(12)
		const { catalogue, report } = build(
			sources({
				docs: { zen: ZEN_PAGE.replace('| $1.50 |', '| $1.2.3 |'), go: GO_PAGE },
			}),
		)
		// Unpriced and not free is undecided, exactly as a missing price row is.
		expect(catalogue.zen.map((model) => model.id)).not.toContain('alpha-chat')
		expect(report.undecided.map(([key]) => key)).toContain('zen/alpha-chat')
		expect(parseZenCatalogue(JSON.parse(JSON.stringify(catalogue)))).toEqual(catalogue)
	})

	it('refuses a page that routes one id on two rows', () => {
		const input = sources({
			docs: {
				zen: ZEN_PAGE.replace(
					row(ZEN_HOST, 'Gamma Free', 'gamma-free', '/chat/completions', CHAT),
					[
						row(ZEN_HOST, 'Gamma Free', 'gamma-free', '/chat/completions', CHAT),
						row(ZEN_HOST, 'Alpha Chat Two', 'alpha-chat', '/messages', MESSAGES),
					].join('\n'),
				),
				go: GO_PAGE,
			},
		})
		expect(() => build(input)).toThrow(ZenCatalogueSourceError)
		expect(() => build(input)).toThrow(/routes "alpha-chat" on more than one row/)
	})

	it('refuses a derivation that a stored copy of it could not be read back as', () => {
		const long = 'A'.repeat(201)
		const input = sources({
			docs: { zen: ZEN_PAGE.replaceAll('Alpha Chat', long), go: GO_PAGE },
		})
		expect(() => build(input)).toThrow(ZenCatalogueSourceError)
		expect(() => build(input)).toThrow(
			/not one a stored copy could be read back as: catalogue\.zen\[0\]\.name is not a model name/,
		)
		// Two hundred characters is still a name.
		const { catalogue } = build(
			sources({
				docs: {
					zen: ZEN_PAGE.replaceAll('Alpha Chat', 'A'.repeat(200)),
					go: GO_PAGE,
				},
			}),
		)
		expect(catalogue.zen[0]?.name).toHaveLength(200)
	})
})

describe('a routed model whose limits models.dev does not state yet', () => {
	const NEW_ROW = row(ZEN_HOST, 'Delta New', 'delta-new', '/chat/completions', CHAT)
	const FREE_ROW = row(ZEN_HOST, 'Omega Free', 'omega-free', '/chat/completions', CHAT)
	const withNew = (page: string) =>
		page
			.replace('\n| Model | Input', `\n${NEW_ROW}\n${FREE_ROW}\n\n| Model | Input`)
			.replace(
				'| Beta Messages | $3.00',
				'| Delta New | $2.00 | $8.00 | $0.20 |\n| Beta Messages | $3.00',
			)
			.replace('- Gamma Free is', '- Omega Free is available for a limited time.\n- Gamma Free is')
	const input = (overrides: Partial<ZenCatalogueSources> = {}) =>
		sources({
			docs: { zen: withNew(ZEN_PAGE), go: GO_PAGE },
			served: {
				zen: served(['alpha-chat', 'beta-messages', 'gamma-free', 'delta-new', 'omega-free']),
				go: served(['go-chat']),
			},
			...overrides,
		})

	it('is carried with conservative limits and limitsVerified: false', () => {
		const { catalogue } = build(input())
		const priced = catalogue.zen.find((model) => model.id === 'delta-new')
		expect(priced).toEqual({
			id: 'delta-new',
			name: 'Delta New',
			protocol: 'chat',
			contextWindow: 65_536,
			maxOutputTokens: 8_192,
			inputModalities: ['text'],
			inputPrice: 2,
			outputPrice: 8,
			supportsToolUse: true,
			supportsStreaming: true,
			effortLevels: [],
			limitsVerified: false,
		})
		// Named in the free list, with no price row: zero is the stated rate.
		const free = catalogue.zen.find((model) => model.id === 'omega-free')
		expect(free).toMatchObject({
			inputPrice: 0,
			outputPrice: 0,
			limitsVerified: false,
		})
		// Models with published limits carry no flag at all.
		expect(catalogue.zen.find((model) => model.id === 'alpha-chat')).not.toHaveProperty(
			'limitsVerified',
		)
		// A stored copy reads back with the flag intact.
		expect(parseZenCatalogue(JSON.parse(JSON.stringify(catalogue)))).toEqual(catalogue)
	})

	it('drops the flag and takes the stated limits once models.dev has them', () => {
		const dev = {
			...MODELS_DEV,
			opencode: {
				models: {
					...MODELS_DEV.opencode.models,
					'delta-new': entry(400_000, 32_000, ['text', 'image']),
				},
			},
		}
		const { catalogue } = build(input({ modelsDev: JSON.stringify(dev) }))
		const model = catalogue.zen.find((candidate) => candidate.id === 'delta-new')
		expect(model).toMatchObject({
			contextWindow: 400_000,
			maxOutputTokens: 32_000,
		})
		expect(model).not.toHaveProperty('limitsVerified')
	})

	it('is never carried when its price cannot be read, and never priced zero by default', () => {
		const unreadable = withNew(ZEN_PAGE).replace(
			'| Delta New | $2.00 | $8.00 |',
			'| Delta New | $2.0.0 | $8.00 |',
		)
		const { catalogue, report } = build(input({ docs: { zen: unreadable, go: GO_PAGE } }))
		expect(catalogue.zen.map((model) => model.id)).not.toContain('delta-new')
		expect(report.undecided.map(([key]) => key)).toContain('zen/delta-new')
	})

	it('is not carried when the service does not serve it', () => {
		const { catalogue, report } = build(
			input({
				served: {
					zen: served(['alpha-chat', 'beta-messages', 'gamma-free', 'omega-free']),
					go: served(['go-chat']),
				},
			}),
		)
		expect(catalogue.zen.map((model) => model.id)).not.toContain('delta-new')
		expect(report.undecided.map(([key]) => key)).toContain('zen/delta-new')
	})

	it('stops when models.dev has no entry for any model, rather than guessing every limit', () => {
		expect(() =>
			build(
				input({
					modelsDev: JSON.stringify({
						...MODELS_DEV,
						opencode: { models: {} },
					}),
				}),
			),
		).toThrow(ZenCatalogueSourceError)
	})

	it('reads a stored copy that predates the field', () => {
		const { catalogue } = build(input())
		const raw = JSON.parse(JSON.stringify(catalogue))
		for (const model of [...raw.zen, ...raw.go]) delete model.limitsVerified
		const parsed = parseZenCatalogue(raw)
		expect(parsed.zen.find((model) => model.id === 'alpha-chat')).not.toHaveProperty(
			'limitsVerified',
		)
	})

	it('refuses a stored limitsVerified that is not false', () => {
		const { catalogue } = build(input())
		const raw = JSON.parse(JSON.stringify(catalogue))
		raw.zen[0].limitsVerified = true
		expect(() => parseZenCatalogue(raw)).toThrow(ZenCatalogueFormatError)
	})
})

describe('parseZenCatalogue', () => {
	it('round-trips what JSON.stringify wrote', () => {
		const { catalogue } = build()
		const restored = parseZenCatalogue(JSON.parse(JSON.stringify(catalogue)))
		expect(restored).toEqual(catalogue)
		expect(Object.isFrozen(restored.go[0])).toBe(true)
	})

	it.each([
		['another version', (c: Record<string, unknown>) => ({ ...c, version: 2 })],
		['an unknown field', (c: Record<string, unknown>) => ({ ...c, extra: true })],
		['a bad timestamp', (c: Record<string, unknown>) => ({ ...c, fetchedAt: 'yesterday' })],
		['an empty service', (c: Record<string, unknown>) => ({ ...c, go: [] })],
		[
			'an unknown protocol',
			(c: Record<string, unknown>) => ({
				...c,
				zen: (c.zen as object[]).map((m, i) => (i === 0 ? { ...m, protocol: 'grpc' } : m)),
			}),
		],
		[
			'anonymous access on go',
			(c: Record<string, unknown>) => ({
				...c,
				go: (c.go as object[]).map((m) => ({
					...m,
					supportsAnonymousAccess: true,
				})),
			}),
		],
		[
			'a repeated id',
			(c: Record<string, unknown>) => ({
				...c,
				zen: [...(c.zen as object[]), (c.zen as object[])[0]],
			}),
		],
		[
			'a negative price',
			(c: Record<string, unknown>) => ({
				...c,
				zen: (c.zen as object[]).map((m, i) => (i === 1 ? { ...m, inputPrice: -1 } : m)),
			}),
		],
		[
			'a name carrying an escape sequence',
			(c: Record<string, unknown>) => ({
				...c,
				zen: (c.zen as object[]).map((m, i) =>
					i === 0 ? { ...m, name: 'Alpha\x1b]52;c;aGk=\x07 Chat' } : m,
				),
			}),
		],
		[
			'an unrouted id that is carried',
			(c: Record<string, unknown>) => ({
				...c,
				unrouted: { zen: ['alpha-chat'], go: [] },
			}),
		],
	])('refuses a stored catalogue with %s', (_why, tamper) => {
		const stored = JSON.parse(JSON.stringify(build().catalogue)) as Record<string, unknown>
		expect(() => parseZenCatalogue(tamper(stored))).toThrow(ZenCatalogueFormatError)
	})

	it('refuses what is not an object at all', () => {
		expect(() => parseZenCatalogue(null)).toThrow(ZenCatalogueFormatError)
		expect(() => parseZenCatalogue([])).toThrow(ZenCatalogueFormatError)
	})
})

const HEALTHY: Record<string, () => Response | Promise<Response>> = {
	'/console/models.mdx': () => new Response(ZEN_PAGE),
	'/console/go.mdx': () => new Response(GO_PAGE),
	'/api.json': () => new Response(JSON.stringify(MODELS_DEV)),
	'/zen/v1/models': () => new Response(sources().served.zen),
	'/zen/go/v1/models': () => new Response(sources().served.go),
}

/** A fetch that answers each source URL from a table: every source healthy, bar the overrides. */
function upstream(
	overrides: Record<string, () => Response | Promise<Response>> = {},
	base: Record<string, () => Response | Promise<Response>> = HEALTHY,
): ReturnType<typeof vi.fn<typeof fetch>> {
	const answers = { ...base, ...overrides }
	return vi.fn<typeof fetch>(async (input) => {
		const url = String(input)
		for (const [suffix, answer] of Object.entries(answers)) {
			if (url.endsWith(suffix)) return answer()
		}
		return new Response('not here', { status: 404 })
	})
}

const healthy = () => upstream()

describe('fetchZenCatalogue', () => {
	it('reads the five sources, refusing redirects, and derives the catalogue', async () => {
		const fetchFn = healthy()
		const { catalogue } = await fetchZenCatalogue({
			fetch: fetchFn,
			baseline: FIXTURE.baseline,
		})
		expect(catalogue.zen.map((model) => model.id)).toEqual([
			'alpha-chat',
			'beta-messages',
			'gamma-free',
		])
		expect(fetchFn).toHaveBeenCalledTimes(5)
		expect(fetchFn.mock.calls.map(([url]) => String(url)).sort()).toEqual([
			'https://models.dev/api.json',
			'https://opencode.ai/zen/go/v1/models',
			'https://opencode.ai/zen/v1/models',
			'https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/console/go.mdx',
			'https://raw.githubusercontent.com/anomalyco/opencode/dev/services/site/src/docs/content/console/models.mdx',
		])
		for (const [, init] of fetchFn.mock.calls) expect(init?.redirect).toBe('error')
	})

	it('rejects when a source is unreachable, with no partial result', async () => {
		const fetchFn = upstream({
			'/api.json': () => Promise.reject(new TypeError('fetch failed')),
		})
		await expect(fetchZenCatalogue({ fetch: fetchFn })).rejects.toThrow(ZenCatalogueSourceError)
		await expect(fetchZenCatalogue({ fetch: fetchFn })).rejects.toThrow(/fetch failed/)
	})

	it('refuses an oversized source by its declared length and by what it streams', async () => {
		const declared = upstream({
			'/api.json': () =>
				new Response('{}', {
					headers: { 'content-length': String(64 * 1024 * 1024) },
				}),
		})
		await expect(
			fetchZenCatalogue({ fetch: declared, limits: { modelsDevBytes: 1024 } }),
		).rejects.toThrow(/limit/)

		const cancel = vi.fn()
		const streamed = upstream({
			'/console/models.mdx': () =>
				new Response(
					new ReadableStream({
						start(controller) {
							controller.enqueue(new Uint8Array(2048))
						},
						cancel,
					}),
				),
		})
		await expect(
			fetchZenCatalogue({ fetch: streamed, limits: { pageBytes: 1024 } }),
		).rejects.toThrow(/exceeds its 1024-byte limit/)
		expect(cancel).toHaveBeenCalled()
	})

	it('gives up on a source that does not answer inside its deadline', async () => {
		const hanging = vi.fn<typeof fetch>(
			(_input, init) =>
				new Promise((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
				}),
		)
		const started = Date.now()
		await expect(fetchZenCatalogue({ fetch: hanging, timeoutMs: 50 })).rejects.toThrow(
			ZenCatalogueSourceError,
		)
		expect(Date.now() - started).toBeLessThan(2_000)
	})

	it('does not retry a 404, and rejects with the caller’s reason on abort', async () => {
		const missing = upstream({}, {})
		await expect(fetchZenCatalogue({ fetch: missing, attempts: 3 })).rejects.toThrow(/404/)
		const controller = new AbortController()
		controller.abort(new Error('launch ended'))
		await expect(
			fetchZenCatalogue({ fetch: healthy(), signal: controller.signal }),
		).rejects.toThrow('launch ended')
	})
})

describe('ZenProvider with a runtime catalogue', () => {
	const runtime = () => {
		const { catalogue } = build(
			sources({
				served: {
					zen: served(['alpha-chat', 'beta-messages', 'gamma-free', 'hidden-model']),
					go: served(['go-chat', 'go-hidden']),
				},
			}),
		)
		return catalogue
	}
	const params = {
		model: '',
		messages: [{ role: 'user' as const, content: 'Hello' }],
	}

	async function drain(stream: AsyncIterable<unknown>): Promise<void> {
		for await (const _ of stream) {
		}
	}

	it('routes a model only the runtime catalogue carries, on the wire it states', async () => {
		const transport = vi.fn<typeof fetch>(async () => new Response('{}', { status: 400 }))
		vi.stubGlobal('fetch', transport)
		expect(findZenModel('zen', 'beta-messages')).toBeUndefined()
		const provider = new ZenProvider({
			apiKey: 'fixture',
			catalogue: runtime(),
		})
		await expect(
			drain(provider.chatStream({ ...params, model: 'beta-messages' })),
		).rejects.toThrow()
		expect(String(transport.mock.calls[0]?.[0])).toBe(`${ZEN_HOST}/messages`)
		expect(await provider.resolveContextWindow('beta-messages')).toBe(1_000_000)
	})

	it('prefers the runtime entry over the bundled one, and falls back to the bundled one', async () => {
		const bundled = findZenModel('zen', 'glm-5.3-flash')
		expect(bundled).toBeDefined()
		const base = runtime()
		const catalogue = {
			...base,
			zen: [...base.zen, { ...(bundled as NonNullable<typeof bundled>), contextWindow: 4096 }],
		}
		const provider = new ZenProvider({ apiKey: 'fixture', catalogue })
		expect(await provider.resolveContextWindow('glm-5.3-flash')).toBe(4096)
		const other = getZenModels('zen').find((model) => model.id !== 'glm-5.3-flash')
		expect(await provider.resolveContextWindow(other?.id ?? '')).toBe(other?.contextWindow)
		expect(findZenCatalogueModel(undefined, 'zen', 'glm-5.3-flash')).toBe(bundled)
	})

	it('reads a catalogue function at every lookup, so a fresher one reaches a built provider', async () => {
		const holder: { current?: ReturnType<typeof runtime> } = {}
		const provider = new ZenProvider({
			apiKey: 'fixture',
			catalogue: () => holder.current,
		})
		expect(await provider.resolveContextWindow('beta-messages')).toBeUndefined()
		holder.current = runtime()
		expect(await provider.resolveContextWindow('beta-messages')).toBe(1_000_000)
	})

	it('lists an unrouted served id as having no known wire format', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn<typeof fetch>(
				async () => new Response(served(['go-chat', 'go-hidden', 'never-heard-of'])),
			),
		)
		const provider = new ZenGoProvider({
			apiKey: 'fixture',
			catalogue: runtime(),
		})
		const listed = await provider.listModels()
		expect(listed.map((model) => model.id)).toEqual(['go-chat', 'go-hidden'])
		expect(listed[1]).toEqual({
			id: 'go-hidden',
			name: 'go-hidden (no known wire format)',
			supportsToolUse: false,
			supportsStreaming: true,
		})
	})

	it('calls an unrouted id only with an explicit protocol, never on a guessed one', async () => {
		const transport = vi.fn<typeof fetch>(async () => new Response('{}', { status: 400 }))
		vi.stubGlobal('fetch', transport)
		const guessed = new ZenProvider({
			apiKey: 'fixture',
			catalogue: runtime(),
		})
		await expect(
			drain(guessed.chatStream({ ...params, model: 'hidden-model' })),
		).rejects.toMatchObject({
			kind: 'bad_request',
			detail: expect.stringContaining('no source states its wire format'),
		})
		expect(transport).not.toHaveBeenCalled()

		const stated = new ZenProvider({
			apiKey: 'fixture',
			catalogue: runtime(),
			protocol: 'responses',
		})
		await expect(drain(stated.chatStream({ ...params, model: 'hidden-model' }))).rejects.toThrow()
		expect(String(transport.mock.calls[0]?.[0])).toBe(`${ZEN_HOST}/responses`)
	})

	it('does not let the bundled snapshot answer for an id the runtime catalogue names unrouted', async () => {
		// The case the runtime catalogue exists for: upstream stopped stating a
		// wire for a model the bundled snapshot still carries, and the service
		// still serves it. The old entry must not route it, anonymously or not.
		const bundled = getZenModels('zen').find((model) => model.supportsAnonymousAccess === true)
		expect(bundled).toBeDefined()
		const id = (bundled as NonNullable<typeof bundled>).id
		const { catalogue } = build(
			sources({
				served: {
					zen: served(['alpha-chat', 'beta-messages', 'gamma-free', id]),
					go: served(['go-chat']),
				},
			}),
		)
		expect(catalogue.unrouted.zen).toContain(id)
		expect(findZenCatalogueModel(catalogue, 'zen', id)).toBeUndefined()
		expect(findZenCatalogueModel(undefined, 'zen', id)).toBe(bundled)

		const transport = vi.fn<typeof fetch>(async () => new Response(served([id])))
		vi.stubGlobal('fetch', transport)
		const anonymous = new ZenProvider({ catalogue })
		await expect(drain(anonymous.chatStream({ ...params, model: id }))).rejects.toMatchObject({
			kind: 'auth',
		})
		const keyed = new ZenProvider({ apiKey: 'fixture', catalogue })
		await expect(drain(keyed.chatStream({ ...params, model: id }))).rejects.toMatchObject({
			kind: 'bad_request',
			detail: expect.stringContaining('no source states its wire format'),
		})
		expect(transport).not.toHaveBeenCalled()
		expect(await keyed.listModels()).toEqual([
			{
				id,
				name: `${id} (no known wire format)`,
				supportsToolUse: false,
				supportsStreaming: true,
			},
		])
		expect(await keyed.resolveContextWindow(id)).toBeUndefined()
	})

	it('refuses a catalogue option that is neither a catalogue nor a function', () => {
		expect(
			() =>
				new ZenProvider({
					catalogue: 'fresh' as unknown as ReturnType<typeof runtime>,
				}),
		).toThrow(/catalogue must be/)
	})
})

describe('no network by default', () => {
	it('fetches nothing to construct, look up, derive or re-admit a catalogue', async () => {
		const transport = vi.fn<typeof fetch>(async () => {
			throw new Error('unexpected network call')
		})
		vi.stubGlobal('fetch', transport)
		await import('@namzu/sdk')
		await import('../index.js')
		await import('../catalogue/index.js')
		const anonymous = new ZenProvider()
		const keyed = new ZenGoProvider({ apiKey: 'fixture' })
		getZenModels('zen')
		findZenModel('go', 'glm-5.3-flash')
		await anonymous.resolveContextWindow('glm-5.3-flash')
		keyed.reasoningEffortLevelsFor('glm-5.3-flash')
		parseZenCatalogue(JSON.parse(JSON.stringify(build().catalogue)))
		new ZenProvider({ apiKey: 'fixture', catalogue: build().catalogue })
		expect(transport).not.toHaveBeenCalled()
	})
})
