import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ModelMemoryStore } from './model-memory-store.js'

let directory: string
beforeEach(() => {
	directory = mkdtempSync(join(tmpdir(), 'namzu-model-memory-'))
})
afterEach(() => {
	rmSync(directory, { recursive: true, force: true })
})

const model = (id: string, provider = 'fixture', engine = 'namzu') => ({
	engine,
	provider,
	model: id,
	label: `Model ${id}`,
})

it('keeps five newest distinct picks across engines and providers, and restores them', () => {
	const store = new ModelMemoryStore(directory)
	for (const id of ['1', '2', '3', '4', '5', '6']) store.remember(model(id))
	store.remember(model('3'))
	store.remember(model('3', 'another'))
	store.remember(model('3', 'another', 'other-engine'))
	expect(new ModelMemoryStore(directory).get().recent).toEqual([
		model('3', 'another', 'other-engine'),
		model('3', 'another'),
		model('3'),
		model('6'),
		model('5'),
	])
})

it('tolerates extra fields, damaged rows and duplicate identities', () => {
	writeFileSync(
		join(directory, 'model-memory.json'),
		JSON.stringify({
			version: 1,
			favourites: [null, model('1'), { ...model('1'), label: 'Duplicate' }],
			hidden: [model('2')],
			future: true,
		}),
	)
	const store = new ModelMemoryStore(directory)
	expect(store.get()).toEqual({ recent: [], favourites: [model('1')], hidden: [model('2')] })
	store.set('hidden', model('2'), false)
	store.set('favourites', model('2'), true)
	expect(new ModelMemoryStore(directory).get()).toEqual({
		recent: [],
		favourites: [model('1'), model('2')],
		hidden: [],
	})
	expect(() => store.set('recent', model('2'), true)).toThrow('Invalid model preference.')
})
