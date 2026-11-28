import { VENDOR_RATES } from '@namzu/sdk'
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

/** The vendor whose built-in rate table names a provider's models (a Codex subscription is priced like the API). */
const catalogueVendor = (provider: string) => (provider === 'codex' ? 'openai' : provider)

/**
 * A model the built-in catalogue knows for one of the providers whose live list
 * could not be read: an exact name, or a name that is the start of exactly one
 * catalogue name at a dash (`gpt-6.2` for `gpt-6.2-sol`). Unknown names match nothing.
 */
function catalogueMatch(
	needle: string,
	providers: readonly ModelSwitchResolverOptions['currentProvider'][],
	current: ModelSwitchResolverOptions['currentProvider'],
): { provider: ModelSwitchResolverOptions['currentProvider']; model: string } | undefined {
	if (!/\d/.test(needle)) return undefined
	const found: Array<{ provider: ModelSwitchResolverOptions['currentProvider']; model: string }> =
		[]
	for (const provider of new Set(providers)) {
		const vendor = VENDOR_RATES.find((v) => v.providerId === catalogueVendor(provider))
		if (!vendor) continue
		const ids = [...vendor.models.keys()].map(normalized)
		const exact = ids.filter((id) => id === needle)
		const hits = exact.length > 0 ? exact : ids.filter((id) => id.startsWith(`${needle}-`))
		if (hits.length === 1 && hits[0]) found.push({ provider, model: hits[0] })
	}
	const own = found.filter((item) => item.provider === current)
	const pick = own.length > 0 ? own : found
	return pick.length === 1 ? pick[0] : undefined
}

/** Exact IDs first, then a unique complete suffix; never infer a model family or effort. */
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
	// Providers whose live list could not be read; the built-in catalogue stands in for them.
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
	let prefixed = false
	let matches =
		exact.length > 0
			? exact
			: candidates.filter(
					(item) => /\d/.test(needle) && normalized(item.model).endsWith(`-${needle}`),
				)
	// A name that is the start of one listed model at a dash (`gpt-6.2` for `gpt-6.2-sol`).
	if (matches.length === 0 && /\d/.test(needle)) {
		matches = candidates.filter((item) => normalized(item.model).startsWith(`${needle}-`))
		prefixed = matches.length > 0
	}
	// Turkish dative endings are a fallback, never edits to an already listed ID.
	if (matches.length === 0) {
		const stems = new Set<string>()
		for (const ending of ['ya', 'ye', 'a', 'e']) {
			if (needle.endsWith(ending)) stems.add(needle.slice(0, -ending.length).replace(/['’]$/, ''))
		}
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
	const currentExact = exact.filter((item) => item.provider === options.currentProvider)
	if (currentExact.length === 1) matches = currentExact
	const unique = [
		...new Map(matches.map((item) => [`${item.provider}:${item.model}`, item])).values(),
	]
	const only = unique.length === 1 ? unique[0] : undefined
	// An unreadable provider could hold a rival match, so a partial name is taken
	// then only from the provider already in use.
	if (only && (!unavailable || exact.length > 0 || only.provider === options.currentProvider)) {
		return {
			kind: 'resolved',
			selection: { id: only.provider, model: only.model },
			...(prefixed
				? { note: `"${modelQuery}" is the start of one model, so ${only.model} was picked.` }
				: {}),
		}
	}
	if (unique.length === 0 && unlisted.length > 0) {
		const known = catalogueMatch(needle, unlisted, options.currentProvider)
		if (known) {
			return {
				kind: 'resolved',
				selection: { id: known.provider, model: known.model },
				note: `The ${known.provider} model list could not be checked, so ${known.model} was taken from the built-in model catalogue.`,
			}
		}
	}
	return {
		kind: 'rejected',
		reason:
			unique.length > 1
				? `"${query}" matches more than one model, so nothing changed. Use /model to pick one.`
				: unavailable && readable > 0
					? `No model called "${query}" is in the model lists that could be read (could not read: ${unlisted.join(', ')}), so the model was not changed. Use /model to pick one.`
					: unavailable
						? `Couldn’t check "${query}" against the model lists right now, so the model was not changed. Use /model to pick one.`
						: `No model called "${query}" is available to you, so the model was not changed. Use /model to see what is.`,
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
