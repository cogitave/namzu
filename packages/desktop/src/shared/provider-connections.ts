import type { ProviderConnectionView, ProviderView } from './protocol.js'

/**
 * Every provider that can answer a message now. The keyless Zen free models count, as they do
 * in the terminal app: a new person's first message works with nothing to set up. Only an
 * empty list means there is truly nothing to answer with.
 */
export function usableProviders(view: ProviderView): ProviderView['available'] {
	return view.available
}

const STATES = new Set(['connected', 'free', 'not-connected'])
const HOWS = new Set([
	'environment',
	'saved-key',
	'claude-sign-in',
	'codex-sign-in',
	'gemini-sign-in',
	'namzu-sign-in',
	'opencode-key',
	'local',
	'free',
])

/**
 * The CLI's provider list, checked and trimmed to known fields. Anything unexpected is
 * dropped rather than forwarded, so a stray field can never carry a credential to the window.
 */
export function readProviderConnections(value: unknown): ProviderConnectionView[] {
	const list = (value as { providers?: unknown } | null)?.providers
	if (!Array.isArray(list) || list.length > 200)
		throw new Error('Namzu returned an invalid provider list.')
	const rows: ProviderConnectionView[] = []
	for (const row of list) {
		const item = row as Record<string, unknown> | null
		// One row this reader cannot use is dropped; the others still show.
		if (
			!item ||
			typeof item.id !== 'string' ||
			item.id.length > 100 ||
			typeof item.label !== 'string' ||
			item.label.length > 200 ||
			typeof item.state !== 'string' ||
			typeof item.canSaveKey !== 'boolean' ||
			typeof item.hasSavedKey !== 'boolean'
		)
			continue
		rows.push({
			id: item.id,
			label: item.label,
			// A state from a newer engine is the explicit `unknown`, never guessed to be connected.
			state: (STATES.has(item.state) ? item.state : 'unknown') as ProviderConnectionView['state'],
			...(typeof item.how === 'string' && HOWS.has(item.how)
				? { how: item.how as NonNullable<ProviderConnectionView['how']> }
				: {}),
			...(typeof item.envName === 'string' && item.envName.length <= 200
				? { envName: item.envName }
				: {}),
			canSaveKey: item.canSaveKey,
			hasSavedKey: item.hasSavedKey,
			...(typeof item.help === 'string' && item.help.length <= 400 ? { help: item.help } : {}),
		})
	}
	return rows
}
