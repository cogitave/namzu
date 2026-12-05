/**
 * What the model step of the picker offers, and what it says about the list.
 *
 * Pure on purpose. The TUI has no component tests, so logic that lives inside a
 * React component is logic nobody can check — and the owner is currently the
 * only person able to see this screen at all. Everything decidable is decided
 * here, and `Picker` is left as a thin caller.
 *
 * ## The default is offered when permitted
 *
 * Without an access filter, every branch offers namzu's `defaultModel`.
 * A filtered path must not bring back a default whose access was withdrawn.
 *
 * ## The notice says which case it is
 *
 * "No models" is the same words for four different facts — the driver does not
 * implement listing, the provider publishes none, it timed out, it errored —
 * and three of them are not "this provider has no models". The timeout matters
 * most: the honest line is "it did not answer in time", because the operator
 * can retry that, and cannot retry a provider that genuinely has one model.
 */

import type { ModelGroup, ModelListing, ModelListingCause } from './agent.js'
import { localEndpoint, productName } from './person-terms.js'
import { debugRequested } from './plain-interruption.js'
import { terminalDisplayText } from './terminal-display.js'

export interface ModelChoice {
	readonly id: string
	readonly label: string
	/** Shown beside the row. `(namzu default)` for the value namzu picks. */
	readonly note?: string
	/** Zen only: the heading this row sits under when the list shows both. */
	readonly group?: ModelGroup
}

/**
 * The id of the "Auto" row. Not a model id: it can never collide with one a
 * provider lists, and the picker hands it to the Auto path instead of saving
 * it as a provider/model pick.
 */
export const AUTO_CHOICE_ID = '\u0000namzu:auto'

/** What the Auto row says about itself. */
export const AUTO_CHOICE_NOTE = '(picks a model for each task)'

/** Whether a row is the Auto row. */
export function isAutoChoice(choice: { readonly id: string } | undefined): boolean {
	return choice?.id === AUTO_CHOICE_ID
}

/**
 * Put the Auto row first. Auto is a way of choosing, not a model of this
 * provider, so it sits above the list and the provider's own default and
 * current rows keep their place below it.
 *
 * When Auto is the active choice it is the row the picker opens on.
 */
export function withAutoChoice(step: ModelStep, active: boolean): ModelStep {
	return {
		...step,
		choices: [{ id: AUTO_CHOICE_ID, label: 'Auto', note: AUTO_CHOICE_NOTE }, ...step.choices],
		initialIndex: active ? 0 : step.initialIndex + 1,
	}
}

export interface ModelStep {
	readonly choices: readonly ModelChoice[]
	/**
	 * Why the list is short or absent, or `null` when it is a real full list.
	 *
	 * Rendered above the choices. `null` means the list is exactly what the
	 * provider said it was, so a notice would be noise.
	 */
	readonly notice: string | null
	/** Index of the row to start on: the current model, else the default. */
	readonly initialIndex: number
}

/**
 * Whether the provider said, in as many words, that a model costs nothing.
 *
 * Both rates present AND zero — and the strict comparison is the whole fix. As
 * `=== 0` on two required numbers this rule read "free" on the drivers that
 * had no rates at all, because those drivers wrote `0` for a rate they never
 * learned. On four of them that labelled every paid model on the menu free.
 *
 * Absence is not a price of zero. It is the absence of a rate, and the honest
 * rendering of it beside a model is nothing at all: marking an unknown as free
 * is worse than not marking it, because it is a claim about a bill made by a
 * screen the operator has no reason to doubt.
 *
 * A rate of `0` still means free and still prints, because the drivers that
 * write one are the drivers that know it — the local servers, and Zen's free
 * tier. See `ModelInfo.inputPrice`.
 */
function isKnownFree(model: {
	readonly inputPrice?: number
	readonly outputPrice?: number
}): boolean {
	return model.inputPrice === 0 && model.outputPrice === 0
}

/**
 * Whether the row's own label already says it, so the marker would say it twice.
 *
 * A free variant is often NAMED free — the catalogue this was measured against
 * writes `NVIDIA: Nemotron 3.5 Lightning (free)` as the display name of
 * `nvidia/nemotron-3.5-lightning:free` — and appending the marker beside that
 * name printed `(free) (free)` on 22 of its 25 zero-priced rows. The marker is
 * what makes a row scannable and what the search matches, so it stays; what is
 * dropped is the second occurrence.
 *
 * The word and not the spelling: this asks whether the label contains `free` as
 * a word, case-insensitively, so it neither depends on one vendor's punctuation
 * — `(free)`, `[Free]`, `- free`, `Free tier` all count — nor fires on a word
 * that merely contains the letters (`Freehand`, `freeware` is a word but not
 * what a product name says).
 */
function labelAlreadySaysFree(label: string): boolean {
	return /\bfree\b/i.test(label)
}

/**
 * Build the model step for one provider.
 *
 * @param defaultModel namzu's default for this provider, offered when permitted.
 * @param listing What asking the provider produced.
 * @param currentModel The model in force now, if any — so re-opening the picker
 *   starts on what is already selected rather than resetting to the default.
 */
export function modelStep(
	defaultModel: string,
	suppliedListing: ModelListing,
	suppliedCurrentModel?: string,
	options: {
		readonly allowModel?: (id: string) => boolean
		/** The provider's id, so the notice can name it by its product name. */
		readonly providerId?: string
		/** Whether the provider list (where `k` enters a key) is one Esc away. */
		readonly keyEntryReachable?: boolean
		/** Show the driver's own text too (`--debug`). */
		readonly debug?: boolean
		/** The provider's configured base URL, so a local server is named as one. */
		readonly baseUrl?: string
	} = {},
): ModelStep {
	const defaultAllowed = options.allowModel?.(defaultModel) !== false
	// A saved pin does not grant access. In particular, losing a Zen account
	// credential must not put a paid model back into its public-only list.
	const currentModel =
		suppliedCurrentModel && options.allowModel?.(suppliedCurrentModel) === false
			? undefined
			: suppliedCurrentModel
	const listing =
		suppliedListing.kind === 'ok' && options.allowModel
			? {
					...suppliedListing,
					models: suppliedListing.models.filter((model) => options.allowModel?.(model.id)),
				}
			: suppliedListing
	const fallback = (notice: string): ModelStep => {
		const choices: ModelChoice[] = defaultAllowed
			? [{ id: defaultModel, label: defaultModel, note: '(namzu default)' }]
			: []
		if (currentModel && currentModel !== defaultModel) {
			choices.push({
				id: currentModel,
				label: currentModel,
				note: '(current)',
			})
		}
		return {
			choices,
			notice:
				choices.length === 0
					? `${notice} No selectable models are available for this access path; choose another provider or enter a credential.`
					: notice,
			initialIndex: Math.max(0, choices.length - 1),
		}
	}

	// "namzu's pick", never "its default", in all four. The row beside these
	// sentences is labelled `(namzu default)` because the value comes from
	// namzu's registry and not from the provider — and these said the opposite
	// on the same screen. It changes what an operator does about a model they
	// did not expect: whose default it is decides whether they go looking at the
	// provider, or pin `model` on this member in `preferences.json`.
	if (listing.kind === 'unsupported') {
		return fallback('This provider does not publish a model list. Showing namzu’s pick for it.')
	}
	if (listing.kind === 'timeout' || listing.kind === 'failed') {
		const problem = listingProblem(listing, options)
		return fallback(`${problem} Showing namzu’s pick for it.`)
	}
	if (listing.models.length === 0) {
		return fallback('The provider returned no models. Showing namzu’s pick for it.')
	}

	// A real list. Make sure the default is in it and marked, because a list
	// that omits the value the user would otherwise get is missing the one entry
	// they can be sure works.
	const seen = new Set<string>()
	const choices: ModelChoice[] = []
	for (const m of listing.models) {
		if (seen.has(m.id)) continue
		seen.add(m.id)
		const notes: string[] = []
		if (m.id === defaultModel) notes.push('namzu default')
		if (m.inputModalities?.includes('image')) notes.push('image input')
		if (isKnownFree(m) && !labelAlreadySaysFree(m.name)) notes.push('free')
		if (m.limitsVerified === false) notes.push('Limits not published yet')
		choices.push({
			id: m.id,
			label: m.name,
			...(notes.length > 0 ? { note: `(${notes.join(' · ')})` } : {}),
			...(m.group ? { group: m.group } : {}),
		})
	}
	// The picker draws "Free" and "API key" headings only when both groups are present. A list
	// with one group keeps the note on its key rows, so the fact is not lost with no heading.
	if (!hasBothGroups(choices)) {
		for (let i = 0; i < choices.length; i++) {
			const c = choices[i]
			if (c?.group !== 'key') continue
			choices[i] = { ...c, note: withKeyNote(c.note) }
		}
	}
	if (defaultAllowed && !seen.has(defaultModel)) {
		choices.unshift({
			id: defaultModel,
			label: defaultModel,
			note: '(namzu default)',
		})
	}
	if (currentModel && currentModel !== defaultModel && !seen.has(currentModel)) {
		choices.push({ id: currentModel, label: currentModel, note: '(current)' })
	}

	const wanted = currentModel ?? (defaultAllowed ? defaultModel : undefined)
	const idx = choices.findIndex((c) => c.id === wanted)

	return { choices, notice: null, initialIndex: idx >= 0 ? idx : 0 }
}

/** The key that asks the provider for its list again. */
export const RETRY_HINT = 'Press Ctrl+R to try again.'

/**
 * One plain sentence for a list that did not arrive: the provider did not answer in time, or why
 * it failed. Deliberately not "no models": the provider may have hundreds.
 */
export function listingProblem(
	listing: Extract<ModelListing, { kind: 'timeout' | 'failed' }>,
	options: {
		readonly providerId?: string
		readonly baseUrl?: string
		readonly keyEntryReachable?: boolean
		readonly debug?: boolean
	},
): string {
	const who = productName(options.providerId) ?? 'The provider'
	if (listing.kind === 'timeout') return `${who} did not answer in time.`
	const localAt = localEndpoint(options.providerId, options.baseUrl)
	const sentence = plainListingFailure(listing.cause ?? 'unknown', {
		name: who,
		keyEntryReachable: options.keyEntryReachable === true,
		credentialGone: listing.failure === 'credential-unavailable',
		...(localAt !== undefined ? { localAt } : {}),
	})
	const raw = (options.debug ?? debugRequested()) ? ` Details: ${rawDetail(listing.reason)}` : ''
	return `${sentence}${raw}`
}

/** Whether a list holds both Zen groups, which is when a picker draws their headings. */
export function hasBothGroups(choices: readonly { readonly group?: ModelGroup }[]): boolean {
	return choices.some((c) => c.group === 'free') && choices.some((c) => c.group === 'key')
}

/**
 * The heading a row sits under in a headed list: its own group, or `other` for a row after the
 * first grouped one that carries no group (no published price, the current model). A row before
 * every grouped one, such as namzu's own default, sits under no heading.
 */
export function rowSection(
	choices: readonly { readonly group?: ModelGroup }[],
	index: number,
): ModelGroup | 'other' | undefined {
	const group = choices[index]?.group
	if (group) return group
	for (let i = 0; i < index; i++) if (choices[i]?.group) return 'other'
	return undefined
}

export function sectionHeading(section: ModelGroup | 'other'): string {
	return section === 'free' ? 'Free' : section === 'key' ? 'API key' : 'Other models'
}

/** Adds `API key` to a parenthesised note, ahead of the limits remark, which stays last. */
export function withKeyNote(note: string | undefined): string {
	const parts = note ? note.slice(1, -1).split(' · ') : []
	const at = parts.indexOf('Limits not published yet')
	parts.splice(at < 0 ? parts.length : at, 0, 'API key')
	return `(${parts.join(' · ')})`
}

/**
 * The driver's own text for `--debug`: one line, a request ID labelled as one,
 * and ending in a full stop so the next sentence starts cleanly.
 */
export function rawDetail(reason: string): string {
	const flat = terminalSafe(reason)
		.replace(/\s*\(?\brequest[_ -]?id[:=]?\s*([\w.-]+)\)?/gi, ' Request ID: $1')
		.replace(/\s+/g, ' ')
		.trim()
	const cut = flat.length > 300 ? `${flat.slice(0, 299)}…` : flat
	return /[.!?…]$/.test(cut) ? cut : `${cut}.`
}

function terminalSafe(text: string): string {
	return terminalDisplayText(text).replace(/\s+/g, ' ').trim()
}

/** One sentence, with a next step, for a model list that could not be fetched. */
export function plainListingFailure(
	cause: ModelListingCause,
	context: {
		name: string
		keyEntryReachable: boolean
		credentialGone?: boolean
		/** `host:port` when the provider is a server on this computer or network. */
		localAt?: string
	},
): string {
	const { name } = context
	const newKey = context.keyEntryReachable
		? 'Press Esc, then k to enter a new key.'
		: 'Check the key in /setup.'
	if (context.credentialGone) {
		return `Namzu can no longer read the saved ${name} key. ${newKey}`
	}
	switch (cause) {
		case 'rejected':
			return `${name} rejected the saved API key. ${newKey}`
		case 'forbidden':
			return `${name} does not let this key list models. ${newKey}`
		case 'limited':
			return `${name} is limiting requests right now. Wait a moment, then open the list again.`
		case 'server':
			return `${name} is having problems on its side. Try again in a minute.`
		case 'network':
			return context.localAt
				? `Namzu could not reach ${name} at ${context.localAt}. Start it, then try again.`
				: `Namzu could not reach ${name}. Check your internet connection, then try again.`
		case 'unknown':
			return `Namzu could not list models from ${name}. Run with --debug for details.`
	}
}
