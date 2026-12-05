export interface ModelIdentity {
	engine: string
	provider: string
	model: string
}

export interface RememberedModel extends ModelIdentity {
	label?: string
}

export interface ModelMemory {
	favourites: RememberedModel[]
	recent: RememberedModel[]
	hidden: RememberedModel[]
}

export function modelIdentityKey(model: ModelIdentity): string {
	return JSON.stringify([model.engine, model.provider, model.model])
}

function validId(value: unknown): value is string {
	return typeof value === 'string' && value.length <= 400 && Boolean(value.trim())
}

export function readRememberedModel(value: unknown): RememberedModel | undefined {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
	const { engine, provider, model, label } = value as Record<string, unknown>
	if (!validId(engine) || !validId(provider) || !validId(model)) return undefined
	if (label !== undefined && (typeof label !== 'string' || label.length > 400)) return undefined
	return { engine, provider, model, ...(label === undefined ? {} : { label }) }
}

export function emptyModelMemory(): ModelMemory {
	return { favourites: [], recent: [], hidden: [] }
}
