import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { temporaryNameFor } from '../../temp-name.js'
import type { ListedModel } from '../../tui/agent.js'
import { resolveNamzuHome } from '../state/home.js'
import type { DetectedProvider } from './discover.js'

const VERSION = 1
const MAX_BYTES = 1024 * 1024
const MAX_ENTRIES = 48
const MAX_MODELS = 512

/** The last good model list of one provider and account, and when it was fetched. */
export interface CachedModelListing {
	readonly models: readonly ListedModel[]
	/** Milliseconds since the epoch. */
	readonly at: number
}

export interface ModelListingCache {
	read(key: string): Promise<CachedModelListing | undefined>
	write(key: string, models: readonly ListedModel[], at: number): Promise<void>
}

/**
 * What a list is filed under: the provider and the account it was asked as. The account is a short
 * digest of what identifies it (the subscription account id, else the key, else the server
 * address), so two accounts never see each other's list and no credential is written to disk.
 */
export function modelListingCacheKey(
	providerId: string,
	det: Pick<DetectedProvider, 'apiKey' | 'baseUrl' | 'codex'>,
): string {
	const identity = det.codex?.accountId ?? det.apiKey ?? ''
	const digest = createHash('sha256')
		.update(`${identity}\n${det.baseUrl ?? ''}`)
		.digest('hex')
		.slice(0, 16)
	return `${providerId}:${digest}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function model(value: unknown): ListedModel | undefined {
	if (!isRecord(value)) return undefined
	const { id, name } = value
	if (typeof id !== 'string' || !id || id.length > 400 || typeof name !== 'string') return undefined
	const number = (field: string): number | undefined => {
		const found = value[field]
		return typeof found === 'number' && Number.isFinite(found) && found >= 0 ? found : undefined
	}
	const inputPrice = number('inputPrice')
	const outputPrice = number('outputPrice')
	const contextWindow = number('contextWindow')
	const modalities = Array.isArray(value.inputModalities)
		? value.inputModalities.filter((item): item is string => typeof item === 'string')
		: undefined
	// Only the fields a listed model has; a foreign extra key never rides along.
	return {
		id,
		name,
		...(modalities ? { inputModalities: modalities } : {}),
		...(inputPrice !== undefined ? { inputPrice } : {}),
		...(outputPrice !== undefined ? { outputPrice } : {}),
		...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
		...(value.limitsVerified === false ? { limitsVerified: false as const } : {}),
		...(value.requiresKey === true ? { requiresKey: true as const } : {}),
		...(value.group === 'free' || value.group === 'key' ? { group: value.group } : {}),
	} as ListedModel
}

type Entries = Record<string, { models: ListedModel[]; at: number }>

async function load(file: string): Promise<Entries> {
	try {
		if ((await stat(file)).size > MAX_BYTES) return {}
		const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
		if (!isRecord(parsed) || parsed.version !== VERSION || !isRecord(parsed.entries)) return {}
		const clean: Entries = {}
		for (const [key, value] of Object.entries(parsed.entries)) {
			if (!isRecord(value) || typeof value.at !== 'number' || !Number.isFinite(value.at)) continue
			if (!Array.isArray(value.models) || value.models.length > MAX_MODELS) continue
			const models = value.models.map(model)
			if (models.some((item) => item === undefined)) continue
			clean[key] = { models: models as ListedModel[], at: value.at }
		}
		return clean
	} catch {
		// Missing, unreadable or foreign: ignored, and the next success writes it again.
		return {}
	}
}

// Share the queue across cache instances in this process. Separate processes can still race.
// Atomic replacement keeps the file readable, and a later live reply can repopulate a lost list.
const pendingWrites = new Map<string, Promise<void>>()

async function save(file: string, key: string, models: readonly ListedModel[], at: number) {
	const entries = await load(file)
	delete entries[key]
	entries[key] = { models: [...models], at }
	const kept = Object.entries(entries)
		.sort((a, b) => a[1].at - b[1].at)
		.slice(-MAX_ENTRIES)
	const temporary = temporaryNameFor(file)
	try {
		await mkdir(dirname(file), { recursive: true })
		await writeFile(
			temporary,
			JSON.stringify({ version: VERSION, entries: Object.fromEntries(kept) }),
			{ mode: 0o600 },
		)
		await rename(temporary, file)
	} catch {
		await rm(temporary, { force: true }).catch(() => undefined)
	}
}

/**
 * A small file in the application home, `model-listings.json`. It holds ids, names, prices and
 * windows a provider itself published, never a path, a credential or an account name. A listing
 * that cannot be read or written costs only the cache.
 */
export function createModelListingCache(path: string): ModelListingCache {
	const file = resolve(path)
	return {
		async read(key) {
			const found = (await load(file))[key]
			return found ? { models: found.models, at: found.at } : undefined
		},
		async write(key, models, at) {
			if (models.length === 0 || models.length > MAX_MODELS) return
			const previous = pendingWrites.get(file) ?? Promise.resolve()
			const write = previous.then(() => save(file, key, models, at)).catch(() => undefined)
			pendingWrites.set(file, write)
			await write
			if (pendingWrites.get(file) === write) pendingWrites.delete(file)
		},
	}
}

/** The cache in the application home, or nothing when the home cannot be resolved. */
export function defaultModelListingCache(): ModelListingCache | undefined {
	try {
		return createModelListingCache(join(resolveNamzuHome(), 'model-listings.json'))
	} catch {
		return undefined
	}
}

/** "2 hours ago", for a list's age. */
export function describeListingAge(at: number, now: number): string {
	const seconds = Math.max(0, Math.round((now - at) / 1000))
	if (seconds < 90) return 'a moment ago'
	const minutes = Math.round(seconds / 60)
	if (minutes < 90) return `${minutes} minutes ago`
	const hours = Math.round(minutes / 60)
	if (hours < 36) return `${hours} hours ago`
	return `${Math.round(hours / 24)} days ago`
}
