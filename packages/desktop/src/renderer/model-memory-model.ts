import { type ModelMemory, type RememberedModel, modelIdentityKey } from '../shared/model-memory.js'
import { foldedIncludes } from './text-fold.js'

export function modelMemorySections(
	memory: ModelMemory,
	engine: string,
	selected: string,
	query: string,
	managing: boolean,
) {
	const hidden = new Set(memory.hidden.map(modelIdentityKey))
	const inEngine = (item: RememberedModel) => item.engine === engine
	const visible = (item: RememberedModel) =>
		inEngine(item) && (!hidden.has(modelIdentityKey(item)) || modelIdentityKey(item) === selected)
	const favourites = memory.favourites.filter(visible)
	const starred = new Set(favourites.map(modelIdentityKey))
	return {
		hidden,
		favourites: query || managing ? [] : favourites,
		recent:
			query || managing
				? []
				: memory.recent.filter((item) => visible(item) && !starred.has(modelIdentityKey(item))),
		managed: managing
			? memory.hidden.filter(
					(item) =>
						inEngine(item) &&
						foldedIncludes(`${item.label ?? ''} ${item.model} ${item.provider}`, query),
				)
			: [],
	}
}

export function rememberedModelReason(
	providerAvailable: boolean,
	listed: boolean,
	listAvailable: boolean,
): string | undefined {
	if (!providerAvailable) return 'Provider unavailable'
	if (!listed) return listAvailable ? 'Model no longer listed' : 'Catalogue unavailable'
}
