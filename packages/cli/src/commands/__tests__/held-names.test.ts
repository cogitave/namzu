import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { type HeldName, createHeldNames } from '../held-names.js'

const dirs: string[] = []
afterEach(() => {
	for (const dir of dirs.splice(0)) removeTempDir(dir)
})

function setup(failures = 0) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-held-names-'))
	dirs.push(home)
	const saved: [string, HeldName][] = []
	const warnings: { sessionId: string; step: string; error: string }[] = []
	let remaining = failures
	const make = () =>
		createHeldNames({
			home: () => home,
			save: async (id, name) => {
				if (remaining > 0) {
					remaining -= 1
					throw new Error('the log is busy')
				}
				saved.push([id, name])
			},
			warn: (facts) => warnings.push(facts),
		})
	return { home, saved, warnings, make, file: join(home, 'pending-session-names.json') }
}
const name = (title: string): HeldName => ({ title, cwd: '/work/project' })

describe('names held while a reply runs', () => {
	it('keeps a name in the home, and removes it once it was written', async () => {
		const t = setup()
		const held = t.make()
		held.hold('s1', name('Budget plan'))
		expect(JSON.parse(readFileSync(t.file, 'utf8'))).toEqual({ s1: name('Budget plan') })
		expect(held.has('s1')).toBe(true)
		expect(await held.flush('s1')).toBe(true)
		expect(t.saved).toEqual([['s1', name('Budget plan')]])
		expect(held.has('s1')).toBe(false)
		expect(existsSync(t.file)).toBe(false)
	})

	it('a host that exits before the reply ends loses nothing: the next start writes the name', async () => {
		const t = setup()
		t.make().hold('s1', name('Trip to Izmir'))
		const next = t.make()
		expect(next.has('s1')).toBe(false)
		await next.applyStored()
		expect(t.saved).toEqual([['s1', name('Trip to Izmir')]])
		expect(existsSync(t.file)).toBe(false)
	})

	it('a failed write keeps the name in the file, logs once, and the next try succeeds', async () => {
		const t = setup(2)
		const held = t.make()
		held.hold('s1', name('Kept'))
		expect(await held.flush('s1')).toBe(false)
		expect(await held.flush('s1')).toBe(false)
		expect(t.warnings).toHaveLength(1)
		expect(t.warnings[0]?.step).toBe('write')
		expect(held.has('s1')).toBe(true)
		expect(JSON.parse(readFileSync(t.file, 'utf8')).s1.title).toBe('Kept')
		expect(await held.flush('s1')).toBe(true)
		expect(t.saved).toHaveLength(1)
		expect(existsSync(t.file)).toBe(false)
	})

	it('a close with a held name writes it, and clears the memory entry', async () => {
		const t = setup()
		const held = t.make()
		held.hold('s1', name('Closing'))
		await held.release('s1')
		expect(t.saved).toEqual([['s1', name('Closing')]])
		expect(held.has('s1')).toBe(false)
		expect(existsSync(t.file)).toBe(false)
	})

	it('a close whose write fails clears the memory entry but keeps the file for the next start', async () => {
		const t = setup(1)
		const held = t.make()
		held.hold('s1', name('Still here'))
		await held.release('s1')
		expect(held.has('s1')).toBe(false)
		expect(t.saved).toEqual([])
		expect(t.warnings).toHaveLength(1)
		const next = t.make()
		await next.applyStored()
		expect(t.saved).toEqual([['s1', name('Still here')]])
	})

	it('a newer name for the same conversation replaces the older one', async () => {
		const t = setup()
		const held = t.make()
		held.hold('s1', name('First'))
		held.hold('s1', name('Second'))
		await held.flush('s1')
		expect(t.saved.map(([, n]) => n.title)).toEqual(['Second'])
	})

	it('reports a pending file it cannot write once, and still keeps the name in memory', async () => {
		const t = setup()
		const held = createHeldNames({
			home: () => join(t.home, 'missing', 'not-a-dir', '\0bad'),
			save: async () => {},
			warn: (facts) => t.warnings.push(facts),
		})
		held.hold('s1', name('Memory only'))
		held.hold('s1', name('Memory only again'))
		expect(held.has('s1')).toBe(true)
		expect(t.warnings).toHaveLength(1)
		expect(t.warnings[0]?.step).toBe('keep')
	})

	it('ignores a pending file that is damaged', async () => {
		const t = setup()
		const { writeFileSync } = await import('node:fs')
		writeFileSync(t.file, '{ not json')
		const held = t.make()
		await held.applyStored()
		expect(t.saved).toEqual([])
	})
})
