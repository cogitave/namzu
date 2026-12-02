import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { temporaryNameFor } from './temp-name.js'

describe('temporaryNameFor', () => {
	it('stays in the same folder so the rename is atomic', () => {
		const name = temporaryNameFor('/data/state/record.json')
		expect(dirname(name)).toBe('/data/state')
		expect(name.startsWith('/data/state/record.json.')).toBe(true)
		expect(name.endsWith('.tmp')).toBe(true)
		expect(name).toContain(`.${process.pid}.`)
	})

	it('gives two writers in one process different names for the same record', () => {
		const names = new Set<string>()
		for (let i = 0; i < 1000; i++) names.add(temporaryNameFor('/data/record.json'))
		expect(names.size).toBe(1000)
	})
})
