import { expect, it } from 'vitest'
import { modelIdentityKey } from '../shared/model-memory.js'
import { modelMemorySections, rememberedModelReason } from './model-memory-model.js'

const first = { engine: 'namzu', provider: 'fixture', model: 'one', label: 'İlk 🎨 模型' }
const second = { ...first, model: 'two', label: 'Second' }
const third = { ...first, model: 'three', label: 'Third' }
const otherEngine = { ...first, engine: 'other' }
const memory = {
	favourites: [first, otherEngine, third],
	recent: [first, second, third],
	hidden: [first, second],
}

it('puts favourites before deduplicated recents and keeps the hidden selection visible', () => {
	const sections = modelMemorySections(memory, 'namzu', modelIdentityKey(first), '', false)
	expect(sections.favourites).toEqual([first, third])
	expect(sections.recent).toEqual([])
	const unselected = modelMemorySections(memory, 'namzu', '', '', false)
	expect(unselected.favourites).toEqual([third])
})

it('only matches hidden models in Manage and retains reasons for missing saved rows', () => {
	expect(modelMemorySections(memory, 'namzu', '', 'ilk', false).managed).toEqual([])
	expect(modelMemorySections(memory, 'namzu', '', 'ilk', true).managed).toEqual([first])
	expect(rememberedModelReason(false, false, false)).toBe('Provider unavailable')
	expect(rememberedModelReason(true, false, false)).toBe('Catalogue unavailable')
	expect(rememberedModelReason(true, false, true)).toBe('Model no longer listed')
	expect(rememberedModelReason(true, true, true)).toBeUndefined()
})
