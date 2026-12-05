/**
 * The derivation rules that turn Zen's and Go's upstream documents into a
 * model roster.
 *
 * Pure: no network, no file system, no logger. `fetch.ts` reads the sources and
 * `catalogue.ts` assembles a catalogue from them; the maintainer's generator
 * (`scripts/generate-zen-models.mjs`) imports these same functions to render
 * the bundled snapshot in `models.ts`, so the runtime refresh and the snapshot
 * can never parse the same page two different ways.
 *
 * ## Where each field comes from
 *
 * Zen routes come from its documentation table. Go can also read routes
 * from its served model list when its page has a prose Endpoints section.
 * Both sources are checked against the service's host, paths and supported
 * protocols. Older route tables can explicitly list rows with no wire.
 *
 * Prices come from the page's per-1M-token table or the Go model list's base
 * text rates. The table uses the base tier: the
 * unqualified row when a model has one, the "(Off-Peak)" row for the Go
 * DeepSeek entries that publish both, and the "(≤ n tokens)" row when a model
 * is only published as a tier pair. A model without a stated rate is only
 * priced at zero when the page explicitly lists it as free.
 *
 * Limits, modalities, tool support and effort levels come from the matching
 * provider entry in models.dev. Its `npm` is deliberately NOT used as a route,
 * in either place models.dev states one: the provider-level field names a
 * single Chat-Completions package for both services, which would send the Go
 * Qwen rows — documented on `/messages` — to `/chat/completions`, and the
 * per-model `provider.npm` is stated for fewer than half the documented
 * models, so it cannot route the rest.
 *
 * The services' `/models` lists also identify which ids are currently served.
 */

import type { ModelInputModality, ReasoningEffort } from '@namzu/sdk'

import type { ZenProtocol, ZenService } from '../models.js'

/**
 * A source that could not be read, or no longer has the shape these rules
 * parse. Never a curation decision: nothing a caller does to the catalogue
 * clears it, and a refresh that meets one must keep whatever it had before.
 */
export class ZenCatalogueSourceError extends Error {
	override readonly name = 'ZenCatalogueSourceError'
}

function unusable(message: string): never {
	throw new ZenCatalogueSourceError(message)
}

/**
 * Characters a model name may not carry: controls (C0, DEL, C1), format
 * characters (bidi overrides, zero-widths) and line or paragraph separators.
 *
 * A name is upstream text that a host prints as it is, in a terminal picker
 * among other places. An escape sequence in it would be an OSC 52 clipboard
 * write or a screen clear in every session that lists the model, and a bidi
 * override would show one name while meaning another. No real name needs any
 * of them, so a source whose name carries one is a source these rules refuse.
 */
const UNDISPLAYABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u

/** Whether `name` is safe to print as it is: no control, format or separator character. */
export function isDisplayableName(name: string): boolean {
	return !UNDISPLAYABLE.test(name)
}

function routeName(cell: string, page: string): string {
	const name = cell.trim()
	if (!isDisplayableName(name)) {
		unusable(
			`${page} has a route row whose model name, ${JSON.stringify(name)}, carries a control,\n  format or separator character. A name is printed as it is wherever the model is\n  listed, so the run stops rather than carry it.`,
		)
	}
	return name
}

/** A service, its documentation page, and the models.dev provider holding its limits. */
export const ZEN_SERVICES: readonly {
	readonly service: ZenService
	/** Path of the page under the documentation root. */
	readonly page: string
	readonly provider: string
}[] = Object.freeze([
	// The two pages moved out of `packages/web/src/content/docs` when the site
	// moved under `services/www` and then `services/site`, and Zen's own page
	// was renamed `models.mdx` inside a `console/` section.
	{ service: 'zen', page: 'console/models.mdx', provider: 'opencode' },
	{ service: 'go', page: 'console/go.mdx', provider: 'opencode-go' },
])

/**
 * Every (AI SDK package, endpoint) pair a page may state, and the protocol
 * each is. `kind` says how the endpoint names the model: the first three put
 * it in the body of a fixed path, Google puts it in the path itself.
 */
export const ROUTES: readonly {
	readonly npm: string
	readonly path: string
	readonly protocol: ZenProtocol
	readonly kind: 'path' | 'model'
}[] = Object.freeze([
	{
		npm: '@ai-sdk/openai-compatible',
		path: '/chat/completions',
		protocol: 'chat',
		kind: 'path',
	},
	{
		npm: '@ai-sdk/openai',
		path: '/responses',
		protocol: 'responses',
		kind: 'path',
	},
	{
		npm: '@ai-sdk/anthropic',
		path: '/messages',
		protocol: 'messages',
		kind: 'path',
	},
	{
		npm: '@ai-sdk/google',
		path: '/models/',
		protocol: 'google',
		kind: 'model',
	},
])

/** The Google route's tail: `models/<id>`, and nothing else. */
const MODEL_PATH = /^models\/[a-z0-9][a-z0-9.-]*$/

/** The SDK's input modalities, and the models.dev names that map onto them. */
export const MODALITIES: Readonly<Record<string, ModelInputModality>> = Object.freeze({
	text: 'text',
	image: 'image',
	pdf: 'document',
})

/**
 * The path each service hangs its own `/models` answer off — the URL this
 * package calls, and the one the driver's base URL carries.
 */
export const SERVICE_PREFIX: Readonly<Record<ZenService, string>> = Object.freeze({
	zen: '/zen/v1/',
	go: '/zen/go/v1/',
})

/**
 * The path prefixes a documentation page may state an endpoint on, per
 * service. The gateway answers on all of these: `/zen/v1/…` is what the client
 * and this package call, and the pages have published aliases across the
 * gateway's history — a flat `/inference/v1/…`, then per-wire
 * `/inference/<wire>/…` paths, where each wire's documentation names its own
 * version segment (`openai/v1`, `google/v1beta`). Every one resolves to the
 * same service, so a row on any of them is a route on that service.
 */
export const DOCUMENTED_PREFIXES: Readonly<Record<ZenService, readonly string[]>> = Object.freeze({
	zen: Object.freeze([
		'/zen/v1/',
		'/inference/v1/',
		'/inference/openai/v1/',
		'/inference/anthropic/v1/',
		'/inference/google/v1beta/',
	]),
	go: Object.freeze([
		'/zen/go/v1/',
		'/inference/go/v1/',
		'/inference/go/openai/v1/',
		'/inference/go/anthropic/v1/',
		'/inference/go/google/v1beta/',
	]),
})

/** One route-table row. `npm` is undefined when the page states no wire. */
export interface ZenRouteRow {
	readonly name: string
	readonly id: string
	readonly endpoint: string
	readonly npm: string | undefined
	readonly servedPrice?: ZenPriceRow
}

/** One price-table row, in USD per million tokens. */
export interface ZenPriceRow {
	readonly name: string
	readonly input: number
	readonly output: number
}

/** A documentation page, split into the three tables the rules read. */
export interface ZenParsedPage {
	readonly routes: readonly ZenRouteRow[]
	readonly prices: readonly ZenPriceRow[]
	readonly freeNames: readonly string[]
}

/**
 * One `/models` answer, as the set of ids it says the service serves.
 *
 * The shape is asserted rather than assumed, and an answer with no ids in it is
 * refused: a service that returns nothing is a source that moved, and reading
 * it as "nothing is served" would turn an outage into an empty roster.
 */
export function parseServed(service: string, text: string): Set<string> {
	return new Set(parseServedModels(service, text).keys())
}

interface ServedModel {
	readonly name?: unknown
	readonly api?: unknown
	readonly recommended_api?: unknown
	readonly type?: unknown
	readonly cost?: {
		readonly text?: {
			readonly input?: { readonly price?: unknown }
			readonly output?: { readonly price?: unknown }
		}
	}
}

export function parseServedModels(service: string, text: string): Map<string, ServedModel> {
	let body: unknown
	try {
		body = JSON.parse(text)
	} catch (error) {
		unusable(
			`The ${service} /models answer is not JSON: ${error instanceof Error ? error.message : error}`,
		)
	}
	const data =
		body !== null && typeof body === 'object' ? (body as { data?: unknown }).data : undefined
	if (!Array.isArray(data)) {
		unusable(
			`The ${service} /models answer has no \`data\` array. It is the field the served roster\n  is read from, so a service that changed shape stops here.`,
		)
	}
	const models = new Map<string, ServedModel>()
	for (const item of data) {
		const id = item !== null && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
		if (typeof id !== 'string' || id.length === 0) {
			unusable(
				`The ${service} /models answer has an entry with no string \`id\`. Every id it\n  serves is checked against the catalogue, so an entry that cannot be read is\n  an id nobody checked.`,
			)
		}
		if (models.has(id)) {
			unusable(`The ${service} /models data array repeats the id ${JSON.stringify(id)}.`)
		}
		models.set(id, item)
	}
	if (models.size === 0) {
		unusable(
			`The ${service} /models answer lists no models at all. That is a source that moved,\n  not a service that serves nothing, and accepting it would empty the roster\n  for as long as the outage lasted.`,
		)
	}
	return models
}

/**
 * Whether a line looks like a row of the route table.
 *
 * The account has to CLOSE, not merely to be attempted: a line shaped like a
 * route row that the route pattern did not capture is a page these rules no
 * longer read correctly, and dropping it silently is the defect the whole
 * arrangement exists to remove.
 *
 * Three or more cells and a code span can indicate a route row with a
 * missing package. An empty package cell leaves four columns and an omitted
 * package column leaves three.
 *
 * The backtick guard keeps the wider rule off table separators
 * (`| --- | --- | --- | --- |` carries no code span), and a prose row that
 * quotes code values has two cells.
 */
export function isRouteRowShaped(line: string): boolean {
	const ticked = [...line.matchAll(/`[^`]*`/g)].length
	const cells = line.split('|').length - 2
	return cells >= 3 && ticked >= 1
}

/** A documentation page, split into the three tables the rules read. */
export function parsePage(
	text: string,
	{ page, service }: { readonly page: string; readonly service: string },
	served?: ReadonlyMap<string, ServedModel>,
): ZenParsedPage {
	const routes: ZenRouteRow[] = []
	const prices: ZenPriceRow[] = []
	const freeNames: string[] = []
	const unroutable: string[] = []
	// The free-model list is the only place a model is stated to be served at no
	// charge, and it is a bullet list under its own heading. It is read as a
	// block rather than by scanning for prose that looks like it, because the
	// same page ends with per-model data-handling notes that are also bullets
	// and also name models — reading those as free models would be a silent
	// widening of anonymous access. The heading was `The free models:` and is
	// now a `### Free models` section; both open the block.
	let inFreeSection = false
	for (const line of text.split('\n')) {
		if (/^(The free models:|#{2,4}\s+Free models\s*)$/.test(line.trim())) {
			inFreeSection = true
			continue
		}
		if (inFreeSection) {
			const bullet = line.match(/^-\s+(.+?)\s+is\s/)
			if (bullet?.[1] !== undefined) {
				freeNames.push(bullet[1].trim())
				continue
			}
			if (line.trim().length > 0 && !line.startsWith('-')) inFreeSection = false
		}
		const route = line.match(
			/^\|\s*(.+?)\s*\|\s*([a-z0-9][a-z0-9.\-]*)\s*\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|$/,
		)
		if (route) {
			routes.push({
				name: routeName(route[1] as string, page),
				id: route[2] as string,
				endpoint: route[3] as string,
				npm: route[4] as string,
			})
			continue
		}
		// A route row may state NO wire: the package column carries the `-` the
		// page's own tables use for a cell with no value. Narrow on purpose — the
		// fourth cell has to be exactly that marker, and the name cell refuses a
		// `|`, so a five-cell line whose extra cell sits in the middle cannot be
		// read as a wireless route named after two cells.
		const wireless = line.match(
			/^\|\s*([^|]+?)\s*\|\s*([a-z0-9][a-z0-9.\-]*)\s*\|\s*`([^`]+)`\s*\|\s*-\s*\|$/,
		)
		if (wireless) {
			routes.push({
				name: routeName(wireless[1] as string, page),
				id: wireless[2] as string,
				endpoint: wireless[3] as string,
				npm: undefined,
			})
			continue
		}
		// Go's Go/Go Plus tabs indent their Markdown tables. Route rows remain
		// anchored at column zero; only a line with two actual price cells can
		// enter the price roster after removing presentation indentation.
		const price = line.trimStart().match(/^\|\s*(.+?)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|/)
		if (price) {
			// A price cell is a dollar figure or the word "Free". Nothing else is
			// read, so a table whose columns mean something else cannot be picked
			// up by being three cells wide.
			const input = priceCell(price[2] as string)
			const output = priceCell(price[3] as string)
			if (input !== undefined && output !== undefined) {
				const name = (price[1] as string).trim()
				const previous = prices.find((row) => row.name === name)
				if (previous) {
					// Both subscription tabs promise the same token prices. A
					// disagreement needs a plan-aware catalogue, not first-row wins.
					if (previous.input !== input || previous.output !== output) {
						unusable(`${page} gives different token prices for "${name}" across its tables.`)
					}
					continue
				}
				prices.push({ name, input, output })
				continue
			}
		}
		if (line.startsWith('|') && isRouteRowShaped(line)) unroutable.push(line.trim())
	}
	if (unroutable.length > 0) {
		unusable(
			`${page} has ${unroutable.length} line(s) shaped like a route row that this script\n  did not read as one. A model the page routes but this script does not capture is\n  a model that silently disappears from the catalogue, so the run stops instead:\n${unroutable
				.slice(0, 5)
				.map((line) => `    ${line}`)
				.join('\n')}${unroutable.length > 5 ? `\n    … and ${unroutable.length - 5} more` : ''}`,
		)
	}
	if (routes.length === 0) {
		if (service !== 'go' || !served) unusable(`${page} has no route table.`)
		for (const [id, model] of served) {
			if (model.type === 'embedding' || model.type === 'decision') continue
			routes.push(servedGoRoute(id, model, page, prices))
		}
		if (routes.length === 0) unusable(`${page} Endpoints and Go /models data contain no routes.`)
	}
	const seen = new Set<string>()
	for (const route of routes) {
		if (seen.has(route.id)) {
			unusable(
				`${page} routes "${route.id}" on more than one row. Which row states its wire and\n  its name is not something these rules can choose, so the run stops instead.`,
			)
		}
		seen.add(route.id)
	}
	if (service === 'zen' && freeNames.length === 0) {
		unusable(
			`${page} has no free-model list. Anonymous admission is stated there and is never\n  inferred from a zero price, so an empty list is a page that moved, not a\n  catalogue that serves nothing for free.`,
		)
	}
	return { routes, prices, freeNames }
}

const GO_API_PROTOCOLS: ReadonlyMap<string, ZenProtocol> = new Map([
	['chat-completions', 'chat'],
	['messages', 'messages'],
	['responses', 'responses'],
	['generate-content', 'google'],
])

function servedGoRoute(
	id: string,
	model: ServedModel,
	page: string,
	prices: readonly ZenPriceRow[],
): ZenRouteRow {
	const source = `${page} Endpoints has no route table and Go /models data for ${JSON.stringify(id)}`
	const api = model.api
	const entries = api && typeof api === 'object' && !Array.isArray(api) ? Object.entries(api) : []
	// A model may state several native APIs. Take the one it recommends when the
	// catalogue supports it, otherwise the first supported one it states.
	const supported = entries.filter(([key]) => GO_API_PROTOCOLS.has(key))
	const recommended = model.recommended_api
	const [protocolKey, config] = supported.find(([key]) => key === recommended) ?? supported[0] ?? []
	const protocol = protocolKey === undefined ? undefined : GO_API_PROTOCOLS.get(protocolKey)
	const route = ROUTES.find((candidate) => candidate.protocol === protocol)
	if (!route) {
		unusable(`${source} has no supported api protocol.`)
	}

	const base = config?.base_url
	if (typeof base !== 'string' || !/^https:\/\/[^/?#]+\/[^?#]+$/.test(base)) {
		unusable(`${source} has an invalid api.${protocolKey}.base_url.`)
	}
	const endpoint = `${base.replace(/\/$/, '')}${route.path}${route.kind === 'model' ? id : ''}`
	const publishedPackage = config.sdk?.aisdk
	if (publishedPackage !== undefined && publishedPackage !== route.npm) {
		unusable(`${source} has an AI SDK package that disagrees with api.${protocolKey}.`)
	}
	const verdict = routeFor({ id, endpoint, npm: route.npm }, 'go')
	if ('refusal' in verdict) {
		unusable(`${source} has an invalid api.${protocolKey}.base_url ${verdict.refusal}.`)
	}

	const servedName = typeof model.name === 'string' && model.name.trim() ? model.name : id
	const price = priceRowFor(prices, servedName) ?? priceRowFor(prices, id)
	const name = routeName(
		price?.name.replace(/\s*\((?:Off-Peak|≤[^)]*)\)$/i, '') ?? servedName,
		source,
	)
	const input = model.cost?.text?.input?.price
	const output = model.cost?.text?.output?.price
	const servedPrice =
		isTokenPrice(input) && isTokenPrice(output) ? { name, input, output } : undefined
	return { id, name, endpoint, npm: route.npm, ...(servedPrice && { servedPrice }) }
}

function isTokenPrice(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/**
 * A price cell, or undefined when the cell is not a price.
 *
 * Go states its free models' rate as the word "Free" rather than as `$0.00`,
 * which is a statement about the price and not a missing one, so it is read as
 * zero.
 */
export function priceCell(cell: string): number | undefined {
	// One figure with at most one decimal point. A looser pattern reads `$1.2.3`
	// as `Number('1.2.3')`, which is NaN, and a NaN rate is not a price.
	const dollars = /^\$([0-9]+(?:\.[0-9]+)?)$/.exec(cell.trim())
	if (dollars) return Number(dollars[1])
	return /^free$/i.test(cell.trim()) ? 0 : undefined
}

/** Model names are matched across tables by their letters, digits and dots. */
export function nameKey(name: string): string {
	return name
		.toLowerCase()
		.replace(/\([^)]*\)/g, '')
		.replace(/[^a-z0-9.]/g, '')
}

/**
 * The base-tier price row for a model: the unqualified row, the "(≤ …)" row of
 * a tier pair, or the "(Off-Peak)" row of a peak/off-peak pair.
 */
export function priceRowFor(rows: readonly ZenPriceRow[], name: string): ZenPriceRow | undefined {
	const candidates = rows.filter((row) => nameKey(row.name) === nameKey(name))
	if (candidates.length === 0) return undefined
	return (
		candidates.find((row) => /off-peak/i.test(row.name)) ??
		candidates.find((row) => !row.name.includes('(')) ??
		candidates.find((row) => row.name.includes('≤'))
	)
}

/**
 * The verdict on one route row's (package, endpoint) pair: the protocol to
 * route it with, or the reason no wire follows from it, and whether the
 * refusal indicts the run or merely the row.
 *
 * A pair that names an endpoint OUTSIDE the service's host is tamper-shaped —
 * the whole point of the per-part checks — so its refusal is fatal and must
 * stop the run no matter how derivable the rest of the page is. Everything
 * else this classifier cannot read is upstream having grown a wire this
 * driver does not speak (a new endpoint family on the service's own host, an
 * AI SDK package not implemented yet): the refusal is per-row, and the
 * derivation decides what to do with it.
 *
 * The pair is checked against the URL's own parts rather than by substring: a
 * cell reading `https://evil.example/messages` contains the path a Messages
 * route has, and a routing decision that accepts it is a routing decision made
 * on the wrong string. Host, service prefix, path and package must all agree.
 */
export function routeFor(
	{ endpoint, npm }: Pick<ZenRouteRow, 'id' | 'endpoint' | 'npm'>,
	service: string,
): { readonly protocol: ZenProtocol } | { readonly refusal: string; readonly fatal: boolean } {
	if (npm === undefined) {
		return {
			refusal: 'the page states no AI SDK package for it, so no wire is known',
			fatal: false,
		}
	}
	let url: URL
	try {
		url = new URL(endpoint)
	} catch {
		return {
			refusal: 'the endpoint cell is not a URL, so no wire can be read',
			fatal: true,
		}
	}
	if (url.host !== 'opencode.ai') {
		return { refusal: "whose host is not the service's", fatal: true }
	}
	const prefixes = (DOCUMENTED_PREFIXES as Record<string, readonly string[] | undefined>)[service]
	if (prefixes === undefined) {
		return { refusal: 'on a service this script does not know', fatal: true }
	}
	const prefix = prefixes.find((candidate) => url.pathname.startsWith(candidate))
	if (prefix === undefined) {
		return {
			refusal: `which is not on the ${service} service's own path`,
			fatal: false,
		}
	}
	const route = ROUTES.find((candidate) => candidate.npm === npm)
	if (!route) {
		return {
			refusal: `with a package that is not one of the ${ROUTES.length} routes this driver implements`,
			fatal: false,
		}
	}
	const tail = url.pathname.slice(prefix.length)
	const matches = route.kind === 'path' ? tail === route.path.slice(1) : MODEL_PATH.test(tail)
	if (!matches) {
		return {
			refusal: `which does not address ${route.path} on the ${service} service`,
			fatal: false,
		}
	}
	return { protocol: route.protocol }
}

/** The message the run-wide refusal of a pair carries, in both surfaces. */
function refusalMessage(
	{ id, npm }: Pick<ZenRouteRow, 'id' | 'npm'>,
	{ endpoint }: Pick<ZenRouteRow, 'endpoint'>,
	refusal: string,
): string {
	return `"${id}" is documented as ${npm} on ${endpoint}, ${refusal}. A model whose wire is not\n  known cannot be routed, so the run stops rather than picking one.`
}

/**
 * The protocol a (package, endpoint) pair is, refusing anything unrecognised.
 *
 * The derivation goes through `routeFor` instead, where an unrouteable row
 * splits off into the undecided count and the rest of the roster carries on;
 * here a caller that asks for the pair's protocol gets stopped immediately.
 * Either way nothing is guessed: a model whose wire is unknown is never routed
 * by picking a protocol for it.
 */
export function protocolFor(
	{ id, endpoint, npm }: Pick<ZenRouteRow, 'id' | 'endpoint' | 'npm'>,
	service: string,
): ZenProtocol {
	const verdict = routeFor({ id, endpoint, npm }, service)
	if ('refusal' in verdict) {
		unusable(refusalMessage({ id, npm }, { endpoint }, verdict.refusal))
	}
	return verdict.protocol
}

/**
 * Go's route table currently disagrees with the wires the service's own
 * client uses for these model ids. Keep the published pair validation above, then
 * pin only the documented old wire to the gateway wire. If the page changes
 * its route again, stop so the exception can be reviewed instead of guessing.
 */
const GO_PINNED_ROUTES: Readonly<
	Record<string, { documented: ZenProtocol; gateway: ZenProtocol }>
> = Object.freeze({
	'deepseek-v4-flash': { documented: 'chat', gateway: 'responses' },
	'minimax-m2.7': { documented: 'messages', gateway: 'chat' },
	'minimax-m3': { documented: 'messages', gateway: 'chat' },
})

/**
 * The docs' free list states price, not third-party admission. On 2026-09-28,
 * direct Namzu requests for seven of its eight bundled free models returned
 * FreeTierError; Space Bunny alone completed a text turn and a two-turn tool
 * call with the public sentinel. Keep this explicit until direct access is
 * verified for another id. Runtime refresh and the bundled snapshot share it.
 */
const ZEN_DIRECT_ANONYMOUS_IDS: ReadonlySet<string> = new Set(['space-bunny-free'])

/** Only live-verified direct anonymous ids may survive a persisted catalogue. */
export function isDirectAnonymousZenId(id: string): boolean {
	return ZEN_DIRECT_ANONYMOUS_IDS.has(id)
}

/** The pinned Go route for an id with a known documentation mismatch. */
export function pinnedProtocolForGo(id: string): ZenProtocol | undefined {
	return GO_PINNED_ROUTES[id]?.gateway
}

/**
 * The row's routed protocol, or its refusal — the Go pinning decides the same
 * way `routeFor` does, then names the gateway wire for the ids the
 * published page and the service's own client disagree on.
 */
function pinnedRouteFor(
	row: ZenRouteRow,
	service: string,
): { readonly protocol: ZenProtocol } | { readonly refusal: string; readonly fatal: boolean } {
	const verdict = routeFor(row, service)
	if ('refusal' in verdict) return verdict
	if (service !== 'go') return verdict
	const exception = GO_PINNED_ROUTES[row.id]
	if (!exception) return verdict
	if (verdict.protocol === exception.gateway) return verdict
	if (verdict.protocol !== exception.documented) {
		unusable(
			`go.mdx changed the route for "${row.id}" to ${verdict.protocol}; its reference-client route exception must be reviewed.`,
		)
	}
	return { protocol: exception.gateway }
}

/** A models.dev model entry, as far as these rules read it. */
interface ModelsDevEntry {
	readonly limit?: { readonly context?: number; readonly output?: number }
	readonly modalities?: { readonly input?: readonly string[] }
	readonly tool_call?: boolean
	readonly reasoning_options?: readonly {
		readonly type?: string
		readonly values?: unknown
	}[]
}

/** A models.dev provider entry: its models, keyed by id. */
export interface ModelsDevProvider {
	readonly models: Readonly<Record<string, unknown>>
}

/** One model a service's derivation carries, before it becomes a `ZenModel`. */
export interface DerivedZenModel {
	readonly id: string
	readonly name: string
	readonly protocol: ZenProtocol
	readonly contextWindow: number
	readonly maxOutputTokens: number
	readonly inputModalities: ModelInputModality[]
	readonly inputPrice: number
	readonly outputPrice: number
	readonly supportsToolUse: boolean
	readonly effortLevels: ReasoningEffort[]
	readonly supportsAnonymousAccess: boolean
	/** `false` when models.dev states no limits for the model yet; absent when they are stated. */
	readonly limitsVerified?: false
}

/**
 * What a model is carried with while models.dev states nothing about it: small
 * enough to be safe on any routed model, and flagged `limitsVerified: false` so
 * a host can say so. Tool use is true because the service's own client calls tools
 * on every model the page routes.
 */
const CONSERVATIVE_LIMITS = Object.freeze({
	contextWindow: 65_536,
	maxOutputTokens: 8_192,
	supportsToolUse: true,
})

/** Everything one service's derivation produced, carried and not. */
export interface DerivedZenService {
	readonly models: DerivedZenModel[]
	/** `[service/id, why]`: documented models it did not carry and nothing omits. */
	readonly undecided: [string, string][]
	/** Omitted ids upstream neither documents nor serves any more. */
	readonly stale: string[]
	/** Price rows no route row names. */
	readonly orphanPrices: string[]
	/** Ids the service serves that its page does not document and nothing omits. */
	readonly servedUncurried: string[]
}

/** Omission decisions, as the review file's record or as a set of `service/id` keys. */
export type ZenOmissions = Readonly<Record<string, string>> | ReadonlySet<string>

function omissionKeys(omissions: ZenOmissions): ReadonlySet<string> {
	return omissions instanceof Set ? omissions : new Set(Object.keys(omissions))
}

/**
 * One service's carried models, plus everything either source names and the
 * catalogue does not carry.
 *
 * `served` is the set of ids the service's own `/models` answer carries, and it
 * is required rather than defaulted: a caller that forgot it would turn the
 * served dimension off silently.
 */
export function derive(
	service: string,
	parsed: ZenParsedPage,
	providerKey: string,
	provider: ModelsDevProvider,
	omissions: ZenOmissions,
	served: ReadonlySet<string>,
): DerivedZenService {
	const omitted = omissionKeys(omissions)
	const freeIds = new Set<string>()
	for (const name of parsed.freeNames) {
		const row = parsed.routes.find((candidate) => nameKey(candidate.name) === nameKey(name))
		if (!row) {
			unusable(
				`The free-model list names "${name}", which the route table does not. Price and direct anonymous admission require that pairing, so the page has moved.`,
			)
		}
		freeIds.add(row.id)
	}
	if (service === 'zen') {
		for (const row of parsed.routes) {
			if (ZEN_DIRECT_ANONYMOUS_IDS.has(row.id) && !freeIds.has(row.id)) {
				unusable(
					`The zen page still routes "${row.id}" but no longer names it in the free-model list. Its direct anonymous admission must be reviewed.`,
				)
			}
		}
	}
	const documented = new Set(parsed.routes.map((row) => row.id))
	const routeNames = new Set(parsed.routes.map((row) => nameKey(row.name)))
	const orphanPrices = parsed.prices
		.filter((row) => !routeNames.has(nameKey(row.name)))
		.map((row) => row.name)
	const models: DerivedZenModel[] = []
	const undecided: [string, string][] = []
	const incomplete: string[] = []
	// The rows actually put to models.dev: an omitted row is never asked about,
	// and neither is one that states no wire — no answer there could make it
	// carryable.
	let considered = 0
	let silentOnTools = 0
	let modelsDevEntries = 0
	const unverified: DerivedZenModel[] = []
	for (const row of parsed.routes) {
		if (omitted.has(`${service}/${row.id}`)) continue
		if (row.npm === undefined) {
			undecided.push([
				`${service}/${row.id}`,
				'the page states no AI SDK package for it, so no wire is known',
			])
			continue
		}
		considered += 1
		// The wire a row names is decided before anything else is asked about
		// it, because every carried form needs it. A pair no routing follows
		// from — upstream naming a model on a wire this driver does not speak
		// — splits off into the undecided count here instead of stopping the
		// run: the rest of the roster is exactly as derivable as it was before
		// the row arrived, and one new wire upstream should not hold every
		// other model back either. Nothing is guessed for the row.
		const routed = pinnedRouteFor(row, service)
		if ('refusal' in routed) {
			if (routed.fatal) {
				unusable(refusalMessage(row, row, routed.refusal))
			}
			undecided.push([`${service}/${row.id}`, routed.refusal])
			continue
		}
		const protocol = routed.protocol
		const statedPrice = priceRowFor(parsed.prices, row.name) ?? row.servedPrice
		const metadata = provider.models[row.id] as ModelsDevEntry | undefined
		if (!metadata || typeof metadata !== 'object') {
			// The route and the price are stated and the limits are not, yet: carry it
			// with conservative limits when the service serves it and a source
			// states a price or the page lists it as free.
			if (served.has(row.id) && (statedPrice || freeIds.has(row.id))) {
				unverified.push({
					id: row.id,
					name: row.name,
					protocol,
					...CONSERVATIVE_LIMITS,
					inputModalities: ['text'],
					inputPrice: statedPrice ? statedPrice.input : 0,
					outputPrice: statedPrice ? statedPrice.output : 0,
					effortLevels: [],
					supportsAnonymousAccess:
						service === 'zen' && freeIds.has(row.id) && ZEN_DIRECT_ANONYMOUS_IDS.has(row.id),
					limitsVerified: false,
				})
				continue
			}
			undecided.push([
				`${service}/${row.id}`,
				statedPrice || freeIds.has(row.id)
					? `models.dev has no \`${providerKey}\` entry and the service does not serve it`
					: `models.dev has no \`${providerKey}\` entry`,
			])
			continue
		}
		if (metadata.tool_call === undefined) silentOnTools += 1
		modelsDevEntries += 1
		if (!statedPrice && !freeIds.has(row.id)) {
			undecided.push([`${service}/${row.id}`, 'the page neither prices it nor names it as free'])
			continue
		}
		const effort = (
			Array.isArray(metadata.reasoning_options) ? metadata.reasoning_options : []
		).find((option) => option?.type === 'effort')
		const inputModalities = (
			Array.isArray(metadata.modalities?.input) ? metadata.modalities.input : []
		)
			.map((modality) => MODALITIES[modality])
			.filter((modality): modality is ModelInputModality => modality !== undefined)
		const contextWindow = metadata.limit?.context
		const maxOutputTokens = metadata.limit?.output
		if (
			!isPositiveInteger(contextWindow) ||
			!isPositiveInteger(maxOutputTokens) ||
			inputModalities.length === 0
		) {
			incomplete.push(
				`${service}/${row.id} (context ${contextWindow}, output ${maxOutputTokens}, ${inputModalities.length} input modalities)`,
			)
			continue
		}
		// With no stated price, only an explicit free-list entry can reach here.
		const inputPrice = statedPrice ? statedPrice.input : 0
		const outputPrice = statedPrice ? statedPrice.output : 0
		models.push({
			id: row.id,
			name: row.name,
			protocol,
			contextWindow,
			maxOutputTokens,
			inputModalities,
			inputPrice,
			outputPrice,
			supportsToolUse: metadata.tool_call === true,
			effortLevels: effortValues(effort?.values, `${service}/${row.id}`),
			// Anonymous admission is a Zen concept: the Go constructor refuses an
			// absent key outright, so the flag would mean nothing on that service.
			supportsAnonymousAccess:
				service === 'zen' && freeIds.has(row.id) && ZEN_DIRECT_ANONYMOUS_IDS.has(row.id),
		})
	}
	// Incomplete metadata is a source that moved, not a decision anybody makes:
	// an entry that is there and has lost the fields is models.dev having
	// changed shape, and every model reporting it at once is what a rename
	// looks like.
	if (incomplete.length > 0) {
		const all = incomplete.length === considered
		unusable(
			`${incomplete.length}${all ? ' — every one put to models.dev —' : ` of ${considered}`} model(s) on the\n  ${service} page have an entry in models.dev that is missing the fields the catalogue\n  needs. An entry that exists and has lost its limits is models.dev having changed\n  shape, not a curation decision, so this is reported as drift in the SOURCE:\n${incomplete
				.slice(0, 8)
				.map((line) => `    ${line}`)
				.join('\n')}${incomplete.length > 8 ? `\n    … and ${incomplete.length - 8} more` : ''}`,
		)
	}
	// A `tool_call` missing from every entry at once is a rename, and it is the
	// loss that fails QUIETLY: read as "no tools", it would rewrite the whole
	// roster to `supportsToolUse: false`. One entry of many is a real answer.
	if (modelsDevEntries > 0 && silentOnTools === modelsDevEntries) {
		unusable(
			`All ${modelsDevEntries} models.dev entr${modelsDevEntries === 1 ? 'y' : 'ies'} for the ${service}\n  provider omit \`tool_call\`. A field that vanished from every entry at once is models.dev\n  having changed shape, not every model losing its tools, so this is reported as a\n  SOURCE failure rather than written into the catalogue as \`supportsToolUse: false\`.`,
		)
	}
	// A provider with NO entry for any considered model is models.dev having
	// moved (or lost the provider), not a set of models it has yet to learn about.
	if (unverified.length > 0 && modelsDevEntries === 0) {
		unusable(
			`models.dev has no \`${providerKey}\` entry for any of the ${considered} model(s) the ${service}\n  page routes. That is the provider moving, not each model being new, so nothing is\n  carried with guessed limits.`,
		)
	}
	models.push(...unverified)
	const servedUncurried = [...served]
		.filter((id) => !documented.has(id) && !omitted.has(`${service}/${id}`))
		.sort()
	// An omission expires when upstream stops naming the model at all: neither
	// its page nor the service that serves it.
	const stale = [...omitted]
		.filter((key) => key.startsWith(`${service}/`))
		.map((key) => key.slice(service.length + 1))
		.filter((id) => !documented.has(id) && !served.has(id))
	return { models, undecided, stale, orphanPrices, servedUncurried }
}

const EFFORTS: ReadonlySet<string> = new Set([
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
	'ultra',
])

function effortValues(values: unknown, key: string): ReasoningEffort[] {
	if (values === undefined) return []
	if (!Array.isArray(values)) unusable(`models.dev states effort options for ${key} as a non-list.`)
	for (const value of values) {
		if (typeof value !== 'string' || !EFFORTS.has(value)) {
			unusable(
				`models.dev states an effort level ${JSON.stringify(value)} for ${key}, which the SDK\n  has no \`ReasoningEffort\` for. A level the driver cannot send is not carried by guessing.`,
			)
		}
	}
	return [...(values as ReasoningEffort[])]
}

function isPositiveInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/**
 * Refuse a roster that collapsed.
 *
 * A roster that came out empty, or that lost a fifth of what the baseline
 * carries, is a source that moved far more often than a decision anybody made,
 * and both look identical to a successful run from the inside.
 */
export const ROSTER_FLOOR = 0.8

export function checkRosterFloor(
	built: Readonly<Record<ZenService, readonly unknown[]>>,
	committed: Readonly<Record<ZenService, readonly unknown[]>>,
): void {
	for (const { service } of ZEN_SERVICES) {
		const derived = built[service].length
		const carried = committed[service].length
		if (derived === 0) {
			unusable(
				`The ${service} roster came out empty. Every documented model was rejected — a\n  catalogue with nothing in it is not a result, and a review file that omits\n  every model produces exactly this. Refusing rather than writing it.`,
			)
		}
		if (carried > 0 && derived < carried * ROSTER_FLOOR) {
			unusable(
				`The ${service} roster fell from ${carried} models to ${derived}, past the floor of\n  ${ROSTER_FLOOR * 100}% of what is committed. A fall that size is far more likely to be a source\n  that changed shape than a decision somebody made, so it is reported as one.\n  If upstream really did withdraw that many models, change ROSTER_FLOOR in\n  packages/providers/zen/src/catalogue/derive.ts and say so in the commit.`,
			)
		}
	}
}
