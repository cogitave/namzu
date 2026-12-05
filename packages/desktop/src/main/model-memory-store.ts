import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { temporaryPathFor } from '@namzu/sdk'
import {
	type ModelMemory,
	type RememberedModel,
	emptyModelMemory,
	modelIdentityKey,
	readRememberedModel,
} from '../shared/model-memory.js'

const RECENT_LIMIT = 5

export class ModelMemoryStore {
	private readonly file?: string
	private readonly memory: ModelMemory

	constructor(
		directory?: string,
		private readonly onError?: (error: unknown) => void,
	) {
		this.file = directory && join(directory, 'model-memory.json')
		this.memory = this.read()
	}

	get(): ModelMemory {
		return structuredClone(this.memory)
	}

	remember(model: RememberedModel): void {
		const recent = this.memory.recent
		if (
			recent[0] &&
			modelIdentityKey(recent[0]) === modelIdentityKey(model) &&
			recent[0].label === model.label
		)
			return
		this.memory.recent = [model, ...this.without(recent, model)].slice(0, RECENT_LIMIT)
		this.save()
	}

	set(kind: unknown, value: unknown, enabled: unknown): ModelMemory {
		const model = readRememberedModel(value)
		if ((kind !== 'favourites' && kind !== 'hidden') || !model || typeof enabled !== 'boolean')
			throw new Error('Invalid model preference.')
		const list = this.memory[kind]
		const remaining = this.without(list, model)
		if (enabled === (remaining.length === list.length)) {
			this.memory[kind] = enabled ? [...remaining, model] : remaining
			if (!this.save()) {
				this.memory[kind] = list
				throw new Error('Couldn’t save your model lists.')
			}
		}
		return this.get()
	}

	private without(list: RememberedModel[], model: RememberedModel): RememberedModel[] {
		const key = modelIdentityKey(model)
		return list.filter((item) => modelIdentityKey(item) !== key)
	}

	private read(): ModelMemory {
		const memory = emptyModelMemory()
		try {
			if (!this.file) return memory
			const value = JSON.parse(readFileSync(this.file, 'utf8'))
			if (value?.version !== 1) return memory
			for (const kind of ['recent', 'favourites', 'hidden'] as const) {
				const list: unknown = value[kind]
				if (!Array.isArray(list)) continue
				const seen = new Set<string>()
				for (const item of list) {
					const model = readRememberedModel(item)
					if (!model || seen.has(modelIdentityKey(model))) continue
					seen.add(modelIdentityKey(model))
					memory[kind].push(model)
					if (kind === 'recent' && memory.recent.length === RECENT_LIMIT) break
				}
			}
		} catch {
			// A missing or unreadable file starts with an empty list.
		}
		return memory
	}

	private save(): boolean {
		if (!this.file) return true
		const temporary = temporaryPathFor(this.file)
		try {
			mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
			writeFileSync(temporary, JSON.stringify({ version: 1, ...this.memory }), { mode: 0o600 })
			renameSync(temporary, this.file)
			return true
		} catch (error) {
			try {
				unlinkSync(temporary)
			} catch {
				/* Nothing was written. */
			}
			this.onError?.(error)
			return false
		}
	}
}
