import { describe, expect, it } from 'vitest'
import type { ProviderView } from './protocol.js'
import { readProviderConnections, usableProviders } from './provider-connections.js'

it('counts the keyless Zen free models as usable, as the terminal app does', () => {
	const view: ProviderView = {
		available: [{ id: 'zen', label: 'Zen', defaultModel: 'space-bunny-free', anonymous: true }],
		selected: null,
	}
	expect(usableProviders(view)).toHaveLength(1)
})

it('finds nothing usable only when nothing at all is available', () => {
	expect(usableProviders({ available: [], selected: null })).toEqual([])
})

const row = { id: 'p', label: 'P', state: 'connected', canSaveKey: true, hasSavedKey: false }

describe('readProviderConnections', () => {
	it('reads a state from a newer engine as unknown and keeps the row', () => {
		const rows = readProviderConnections({ providers: [{ ...row, state: 'expired', extra: 1 }] })
		expect(rows).toEqual([{ ...row, state: 'unknown' }])
	})

	it('drops one bad row and keeps the rest', () => {
		const rows = readProviderConnections({ providers: [{ nope: 1 }, row, { ...row, id: 7 }] })
		expect(rows.map((r) => r.id)).toEqual(['p'])
	})

	it('never forwards a field it does not know', () => {
		const rows = readProviderConnections({ providers: [{ ...row, secret: 'KEY' }] })
		expect(JSON.stringify(rows)).not.toContain('KEY')
	})

	it('still refuses a reply that is not a list', () => {
		expect(() => readProviderConnections({ providers: 'x' })).toThrow()
	})
})
