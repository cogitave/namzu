import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { startKeybindings } from './keybindings-watch.js'
import {
	FIXED_ACTIONS,
	ensureKeybindingsFile,
	keybindingsPath,
	keybindingsTemplate,
	loadKeybindings,
	parseKeybindings,
} from './keybindings.js'
import {
	ACTIONS,
	isAction,
	isChordAction,
	isChordLead,
	keysHelpText,
	setKeyOverrides,
} from './keymap.js'

afterEach(() => setKeyOverrides(new Map()))

describe('parsing the keybindings file', () => {
	it('reads a key, a list and a chord, under their context', () => {
		const r = parseKeybindings(
			'{"Chat":{"chat:stash":"alt+y","chat:newline":["shift+return","ctrl+q"],"chat:sendNow":"ctrl+x ctrl+y"}}',
		)
		expect(r.warnings).toEqual([])
		expect(r.overrides.get('chat:stash')).toEqual(['meta+y'])
		expect(r.overrides.get('chat:newline')).toEqual(['shift+return', 'ctrl+q'])
		expect(r.overrides.get('chat:sendNow')).toEqual(['ctrl+x ctrl+y'])
	})

	it('ignores // comment lines and an empty file', () => {
		expect(parseKeybindings('// nothing\n').warnings).toEqual([])
		expect(parseKeybindings('// c\n{"Chat":{"chat:stash":"alt+y"}}').overrides.size).toBe(1)
	})

	it('null unbinds a default', () => {
		const r = parseKeybindings('{"Chat":{"chat:thinkingToggle":null}}')
		expect(r.overrides.get('chat:thinkingToggle')).toEqual([])
		setKeyOverrides(r.overrides)
		expect(isAction('chat:thinkingToggle', 't', { meta: true })).toBe(false)
		expect(keysHelpText()).toContain('unbound')
	})

	it('reports bad entries once each and keeps the good ones', () => {
		const r = parseKeybindings(
			JSON.stringify({
				Nowhere: {},
				Chat: {
					'chat:nope': 'ctrl+q',
					'chat:stash': 'hyper+y',
					'chat:undo': 'ctrl+q ctrl+a ctrl+b',
					'chat:clearScreen': 'x',
					'chat:cycleMode': 5,
					'chat:modelPicker': 'alt+y',
				},
				Global: { 'chat:submit': 'ctrl+q' },
			}),
		)
		expect(r.warnings).toHaveLength(7)
		expect([...r.overrides.keys()]).toEqual(['chat:modelPicker'])
	})

	it('refuses a file that is not JSON and keeps every default', () => {
		const r = parseKeybindings('{ nope')
		expect(r.overrides.size).toBe(0)
		expect(r.warnings[0]).toContain('not valid JSON')
		expect(parseKeybindings('[]').warnings).toHaveLength(1)
	})

	it('refuses reserved keys and the fixed actions', () => {
		const r = parseKeybindings(
			'{"Chat":{"chat:stash":"ctrl+c","chat:undo":"ctrl+d","chat:clearScreen":"ctrl+z"},"Global":{"app:interrupt":"ctrl+q","app:exit":null}}',
		)
		expect(r.overrides.size).toBe(0)
		expect(r.warnings.filter((w) => w.includes('reserved'))).toHaveLength(3)
		expect(r.warnings.filter((w) => w.includes('keeps its key'))).toHaveLength(2)
	})

	it('refuses a key another action in the context already has, unless it is freed', () => {
		const clash = parseKeybindings('{"Chat":{"chat:stash":"ctrl+l"}}')
		expect(clash.overrides.size).toBe(0)
		expect(clash.warnings[0]).toContain('already used by chat:clearScreen')
		const freed = parseKeybindings('{"Chat":{"chat:stash":"ctrl+l","chat:clearScreen":null}}')
		expect(freed.warnings).toEqual([])
		expect(freed.overrides.get('chat:stash')).toEqual(['ctrl+l'])
	})

	it('refuses a single key that is the lead of a chord, and against Global keys', () => {
		expect(parseKeybindings('{"Chat":{"chat:stash":"ctrl+x"}}').warnings[0]).toContain(
			'already used',
		)
		expect(parseKeybindings('{"Chat":{"chat:stash":"ctrl+o"}}').warnings[0]).toContain(
			'app:toggleTranscript',
		)
	})

	it('a rebound chord is led and answered', () => {
		setKeyOverrides(parseKeybindings('{"Chat":{"chat:sendNow":"ctrl+q ctrl+w"}}').overrides)
		expect(isChordLead('q', { ctrl: true })).toBe(true)
		expect(isChordLead('x', { ctrl: true })).toBe(true) // still leads the other chords
		expect(isChordAction('chat:sendNow', 'w', { ctrl: true })).toBe(true)
		expect(isChordAction('chat:sendNow', 's', { ctrl: true })).toBe(false)
	})

	it('a rebound key acts and the old one stops', () => {
		setKeyOverrides(parseKeybindings('{"Chat":{"chat:stash":"alt+y"}}').overrides)
		expect(isAction('chat:stash', 'y', { meta: true })).toBe(true)
		expect(isAction('chat:stash', 's', { ctrl: true })).toBe(false)
		expect(keysHelpText()).toContain('Alt+Y')
	})
})

describe('the file on disk', () => {
	let dir = ''
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'namzu-kb-'))
	})
	afterEach(() => rmSync(dir, { recursive: true, force: true }))

	it('lives in the Namzu home', () => {
		expect(keybindingsPath({ NAMZU_HOME: dir })).toBe(join(dir, 'keybindings.json'))
	})

	it('a missing file is quiet; the starting point parses clean and lists every action', () => {
		const file = join(dir, 'keybindings.json')
		expect(loadKeybindings(file)).toEqual({ overrides: new Map(), warnings: [] })
		expect(ensureKeybindingsFile(file)).toEqual({ created: true })
		expect(ensureKeybindingsFile(file)).toEqual({ created: false })
		expect(statSync(file).isFile()).toBe(true)
		const text = readFileSync(file, 'utf8')
		expect(text).toBe(keybindingsTemplate())
		for (const a of ACTIONS) {
			if (FIXED_ACTIONS.includes(a.id)) expect(text).not.toContain(`"${a.id}"`)
			else expect(text).toContain(`"${a.id}"`)
		}
		expect(loadKeybindings(file)).toEqual({ overrides: new Map(), warnings: [] })
	})

	it('every sample line works when it alone is uncommented', () => {
		const lines = keybindingsTemplate().split('\n')
		const sample = /^(\s*)\/\/ ("[a-zA-Z]+:[a-zA-Z]+": .*)$/u
		const samples = lines.flatMap((l, i) => (sample.test(l) ? [i] : []))
		const bindable = ACTIONS.filter((a) => !FIXED_ACTIONS.includes(a.id))
		expect(samples).toHaveLength(bindable.length)
		for (const index of samples) {
			const line = lines[index] as string
			const id = /"([^"]+)"/u.exec(line)?.[1] as string
			const on = lines.map((l, i) => (i === index ? l.replace(sample, '$1$2') : l))
			expect(on[index]).not.toBe(line)
			const r = parseKeybindings(on.join('\n'))
			expect(r.warnings, id).toEqual([])
			const spec = bindable.find((a) => a.id === id)
			expect([...r.overrides.keys()], id).toEqual([id])
			expect(r.overrides.get(id), id).toEqual(
				// A default spelled with `alt` is stored as `meta`; the template writes the stored form.
				spec?.keys
					.slice(0, 1)
					.map((k) => k),
			)
		}
	})

	it('uncommenting every sample line at once is still a clean file', () => {
		const text = keybindingsTemplate().replace(/^(\s*)\/\/ ("[a-zA-Z]+:[a-zA-Z]+": )/gmu, '$1$2')
		const r = parseKeybindings(text)
		expect(r.warnings).toEqual([])
		expect(r.overrides.size).toBe(ACTIONS.filter((a) => !FIXED_ACTIONS.includes(a.id)).length)
	})
})

describe('reloading', () => {
	it('loads at start and again after a debounced save, from a fake watcher', () => {
		vi.useFakeTimers()
		const dir = mkdtempSync(join(tmpdir(), 'namzu-kb-'))
		try {
			const file = join(dir, 'keybindings.json')
			let fire: (name: string | null) => void = () => {}
			const seen: number[] = []
			const handle = startKeybindings({
				file,
				onLoad: (r) => seen.push(r.overrides.size),
				watch: (_d, cb) => {
					fire = cb
					return { close() {} }
				},
				debounceMs: 50,
			})
			expect(seen).toEqual([0])
			writeFileSync(file, '{"Chat":{"chat:stash":"alt+y"}}')
			fire('other.txt')
			vi.advanceTimersByTime(100)
			expect(seen).toEqual([0])
			fire('keybindings.json')
			fire('keybindings.json')
			vi.advanceTimersByTime(100)
			expect(seen).toEqual([0, 1])
			expect(isAction('chat:stash', 'y', { meta: true })).toBe(true)
			writeFileSync(file, '{ broken')
			fire(null)
			vi.advanceTimersByTime(100)
			expect(seen).toEqual([0, 1, 0])
			expect(isAction('chat:stash', 's', { ctrl: true })).toBe(true)
			handle.stop()
		} finally {
			vi.useRealTimers()
			rmSync(dir, { recursive: true, force: true })
		}
	})
})
