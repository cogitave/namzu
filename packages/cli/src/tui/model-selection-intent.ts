import { canSelectModel } from '../integrations/providers/access.js'
import type { ModelSwitchResolution, ModelSwitchResolverOptions } from './model-switch.js'

const ID = '([a-zA-Z0-9][a-zA-Z0-9._:/-]{0,255})'
const patterns = [
	/^([a-z0-9][a-z0-9._:/ -]{0,255}(?:['’](?:ya|ye|a|e))?)\s+(?:geç|gec|geçer misin|gecer misin|geçebilir misin|gecebilir misin)[.!?]?$/i,
	new RegExp(`^/model\\s+${ID}$`, 'i'),
	new RegExp(
		`^(?:please\\s+)?(?:switch|change|set)\\s+(?:the\\s+)?model\\s+to\\s+${ID}(?:\\s+please)?[.!?]?$`,
		'i',
	),
	new RegExp(
		`^(?:can|could)\\s+you\\s+(?:switch|change|set)\\s+(?:the\\s+)?model\\s+to\\s+${ID}(?:\\s+please)?[.!?]?$`,
		'i',
	),
	new RegExp(
		`^(?:lütfen\\s+)?modeli\\s+${ID}\\s+(?:yap|yapar mısın|yapar misin|yapabilir misin|olarak değiştir|olarak degistir)[.!?]?$`,
		'i',
	),
]

/** Only standalone operator selection requests; prose about other work stays model input. */
export function parseModelSelectionIntent(text: string): { query: string } | undefined {
	const trimmed = text.trim()
	if (trimmed.includes('\n')) return undefined
	for (const pattern of patterns) {
		const query = pattern.exec(trimmed)?.[1]
		if (query) return { query }
	}
	return undefined
}

const normalized = (id: string) =>
	id
		.trim()
		.toLowerCase()
		.replace(/[_\s]+/g, '-')

/** The model families a short name stands for: the newest model of the family on the provider in use. */
const FAMILY_ALIASES: ReadonlySet<string> = new Set(['sonnet', 'opus', 'haiku'])

/** The words of a model id: `vendor/model-sonnet-4-5` is vendor, model, sonnet, 4, 5. */
const words = (id: string): string[] =>
	normalized(id)
		.split(/[^a-z0-9]+/u)
		.filter(Boolean)

/** The version in a model id as numbers, dates left out: `model-sonnet-4-5-20250929` is 4, 5. */
function versionOf(id: string): number[] {
	return words(id)
		.filter((word) => /^\d{1,4}$/u.test(word))
		.map(Number)
}

function compareVersions(a: readonly number[], b: readonly number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (a[i] ?? -1) - (b[i] ?? -1)
		if (diff !== 0) return diff
	}
	return 0
}

/** The newest listed model of a family, or undefined when the provider lists none. */
function newestOfFamily<T extends { model: string }>(
	family: string,
	candidates: readonly T[],
): T | undefined {
	let best: T | undefined
	for (const candidate of candidates) {
		if (!words(candidate.model).includes(family)) continue
		if (best === undefined) {
			best = candidate
			continue
		}
		const order = compareVersions(versionOf(candidate.model), versionOf(best.model))
		// Same version: the undated name over a dated one, then the shorter, then the later.
		const dated = (id: string) => words(id).some((word) => /^\d{6,}$/u.test(word))
		if (
			order > 0 ||
			(order === 0 &&
				(dated(best.model) && !dated(candidate.model)
					? true
					: dated(best.model) === dated(candidate.model) &&
						candidate.model.length < best.model.length))
		) {
			best = candidate
		}
	}
	return best
}

/** Whether two names differ by at most one inserted, removed or changed character. */
function withinOneEdit(a: string, b: string): boolean {
	if (a === b) return true
	if (Math.abs(a.length - b.length) > 1) return false
	let i = 0
	while (i < a.length && i < b.length && a[i] === b[i]) i++
	if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1)
	return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1)
}

/**
 * The one listed model a wrong name was most likely meant for: a name one edit
 * away, the same name without its vendor prefix, or (when there is no such
 * name) the one listed model the name is the start of at a dash. Never selects;
 * it is only said.
 */
function closeSuggestion(
	needle: string,
	candidates: readonly { provider: string; model: string }[],
	current: string,
): string | undefined {
	const label = (item: { provider: string; model: string }) =>
		item.provider === current ? item.model : `${item.provider}/${item.model}`
	const own = [...candidates].sort(
		(a, b) => Number(b.provider === current) - Number(a.provider === current),
	)
	for (const item of own) {
		const id = normalized(item.model)
		const bare = id.slice(id.lastIndexOf('/') + 1)
		if (withinOneEdit(needle, id) || withinOneEdit(needle, bare)) return label(item)
	}
	if (/\d/.test(needle)) {
		const starts = own.filter((item) => normalized(item.model).startsWith(`${needle}-`))
		const ids = new Set(starts.map((item) => item.model))
		if (ids.size === 1 && starts[0]) return label(starts[0])
	}
	return undefined
}

/** The name with a Turkish dative ending taken off (`opus'a` is `opus`), for each ending it could carry. */
function stemsOf(needle: string): string[] {
	const stems: string[] = []
	for (const ending of ['ya', 'ye', 'a', 'e']) {
		if (needle.endsWith(ending)) stems.push(needle.slice(0, -ending.length).replace(/['’]$/, ''))
	}
	return stems
}

/**
 * Exact IDs and the family aliases (`sonnet`, `opus`, `haiku`, `default`) first,
 * then a unique complete suffix. A prefix never selects: a wrong name gets one
 * close suggestion and the model is left as it was.
 */
export async function resolveModelSelectionIntent(
	query: string,
	options: ModelSwitchResolverOptions,
): Promise<ModelSwitchResolution> {
	const selectedProvider = options.detected.find(({ entry }) =>
		query.toLowerCase().startsWith(`${entry.id}/`),
	)?.entry.id
	const modelQuery = selectedProvider ? query.slice(selectedProvider.length + 1) : query
	const candidates: Array<{
		provider: ModelSwitchResolverOptions['currentProvider']
		model: string
	}> = []
	let unavailable = false
	let readable = 0
	// Providers whose live list could not be read.
	const unlisted: ModelSwitchResolverOptions['currentProvider'][] = []
	const seen = new Set<string>()
	await Promise.all(
		options.detected.map(async (detected) => {
			if (
				!detected.entry.constructible ||
				seen.has(detected.entry.id) ||
				(selectedProvider && detected.entry.id !== selectedProvider)
			)
				return
			seen.add(detected.entry.id)
			options.signal?.throwIfAborted()
			try {
				const listing = await options.describeModels(detected.entry.id, detected, options.signal)
				if (listing.kind !== 'ok') {
					unavailable = true
					unlisted.push(detected.entry.id)
					return
				}
				readable += 1
				for (const item of listing.models) {
					if (canSelectModel(detected.entry, detected.apiKey, item.id))
						candidates.push({ provider: detected.entry.id, model: item.id })
				}
			} catch {
				options.signal?.throwIfAborted()
				unavailable = true
				unlisted.push(detected.entry.id)
			}
		}),
	)
	options.signal?.throwIfAborted()
	const needle = normalized(modelQuery)
	let exact = candidates.filter((item) => normalized(item.model) === needle)
	let matches =
		exact.length > 0
			? exact
			: candidates.filter(
					(item) => /\d/.test(needle) && normalized(item.model).endsWith(`-${needle}`),
				)
	// Turkish dative endings are a fallback, never edits to an already listed ID.
	if (matches.length === 0) {
		const stems = new Set(stemsOf(needle))
		exact = candidates.filter((item) => stems.has(normalized(item.model)))
		matches =
			exact.length > 0
				? exact
				: candidates.filter((item) =>
						[...stems].some(
							(stem) => /\d/.test(stem) && normalized(item.model).endsWith(`-${stem}`),
						),
					)
	}
	// A family alias or `default`, from the provider in use (or the one named).
	if (matches.length === 0) {
		const aliasProvider = selectedProvider ?? options.currentProvider
		const own = candidates.filter((item) => item.provider === aliasProvider)
		const names = [needle, ...stemsOf(needle)]
		const family = names.find((name) => FAMILY_ALIASES.has(name))
		let pick: { provider: ModelSwitchResolverOptions['currentProvider']; model: string } | undefined
		if (family !== undefined) pick = newestOfFamily(family, own)
		else if (names.includes('default')) {
			const fallback = options.detected.find(({ entry }) => entry.id === aliasProvider)?.entry
				.defaultModel
			pick = own.find((item) => normalized(item.model) === normalized(fallback ?? ''))
		}
		if (pick) {
			exact = [pick]
			matches = [pick]
		}
	}
	const currentExact = exact.filter((item) => item.provider === options.currentProvider)
	if (currentExact.length === 1) matches = currentExact
	const unique = [
		...new Map(matches.map((item) => [`${item.provider}:${item.model}`, item])).values(),
	]
	const only = unique.length === 1 ? unique[0] : undefined
	// An unreadable provider could hold a rival match, so a suffix match is taken
	// then only from the provider already in use. A name that cannot be checked
	// is never taken from anywhere else: the change is refused and says so.
	if (only && (!unavailable || exact.length > 0 || only.provider === options.currentProvider)) {
		return { kind: 'resolved', selection: { id: only.provider, model: only.model } }
	}
	const suggestion =
		unique.length === 0 ? closeSuggestion(needle, candidates, options.currentProvider) : undefined
	const didYouMean = suggestion ? ` Did you mean ${suggestion}?` : ''
	return {
		kind: 'rejected',
		reason:
			unique.length > 1
				? `"${query}" matches more than one model, so nothing changed. Use /model to pick one.`
				: unavailable && readable > 0
					? `No model called "${query}" is in the model lists that could be read (could not read: ${unlisted.join(', ')}), so the model was not changed.${didYouMean} Use /model to pick one.`
					: unavailable
						? `Couldn’t check "${query}" against the model lists right now, so the model was not changed. Use /model to pick one.`
						: `No model called "${query}" is available to you, so the model was not changed.${didYouMean} Use /model to see what is.`,
		...(unique.length > 0 ? { choices: unique.slice(0, 8) } : {}),
	}
}

/**
 * Whether a captured model query asks for Auto rather than a model called
 * "auto". Auto is a reserved choice, never a model id, so it is recognised
 * before any model list is consulted: the lookup would otherwise answer
 * "No model called auto".
 */
export function isAutoQuery(query: string): boolean {
	return /^(?:auto|otomatik)(?:['’]?(?:ya|ye|a|e))?$/i.test(query.trim())
}

export const AUTO_ALREADY_ON = 'Auto is already on. Namzu picks a model for each task.'

export const AUTO_ON_NOTICE =
	'Auto is on for this launch: Namzu picks a model for each task. To make it the default every time, set model: auto in your config (see docs/cli/auto-model-routing.md).'

export const AUTO_TURNED_OFF_SUFFIX = ' Auto is off; choose Auto in /model to turn it back on.'

/**
 * Why Auto cannot be chosen right now, in plain words, or `undefined` when it
 * can. Auto needs a `routing` block in the user config to know which models it
 * may pick from, and a Pal keeps the model it was set up with.
 */
export function autoRefusal(routingConfigured: boolean, inPal: boolean): string | undefined {
	if (inPal) return 'Auto is not available in a Pal conversation. A Pal keeps its own model.'
	if (!routingConfigured) {
		return 'Auto is not set up. It needs a routing block in your user config (~/.namzu/config.yaml) that says which models to pick from. See docs/cli/auto-model-routing.md.'
	}
	return undefined
}

export const AUTO_MODEL_LABEL = 'Auto'

/**
 * The model name the status line shows while Auto is on: `Auto` until a turn
 * has been routed, then the tier and model that turn went to.
 */
export function autoModelLabel(
	route: { readonly tier: string; readonly model: string } | undefined,
): string {
	return route ? `${AUTO_MODEL_LABEL} · ${route.tier} · ${route.model}` : AUTO_MODEL_LABEL
}
