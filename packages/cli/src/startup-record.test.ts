import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDir } from './__fixtures__/temp-dir.js'
import {
	KEEP_STARTS,
	STARTUP_FILE,
	createRecorder,
	readStartRecords,
	slowestFirst,
	startupRecordDir,
} from './startup-record.js'

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

function home(): { home: string; dir: string } {
	const root = mkdtempSync(join(tmpdir(), 'namzu-startup-record-'))
	roots.push(root)
	return { home: root, dir: join(root, 'logs') }
}

/** A clock the test moves by hand. */
function clock(start = 0) {
	let at = start
	return {
		now: () => at,
		advance(ms: number) {
			at += ms
		},
	}
}

function recorder(dir: string, c = clock(), env: NodeJS.ProcessEnv = {}) {
	return createRecorder({
		now: c.now,
		dir: () => dir,
		env,
		clock: () => new Date('2026-11-30T09:00:00.000Z'),
	})
}

describe('the start-up record', () => {
	it('records spans on the injected clock, in the order they were made', () => {
		const c = clock()
		const r = recorder(home().dir, c)
		r.begin('tui', '1.2.3')
		c.advance(40)
		r.mark('main')
		const discoveryStarted = c.now()
		c.advance(14)
		r.span('discovery', discoveryStarted)
		c.advance(500)
		r.ready()

		const record = r.snapshot('ready')
		expect(record?.spans).toEqual([
			['main', 40, 0],
			['discovery', 40, 14],
			['ready', 554, 0],
		])
		expect(record?.readyMs).toBe(554)
		expect(record?.mode).toBe('tui')
		expect(record?.cli).toBe('1.2.3')
	})

	it('adds a span that runs more than once to the first, and counts it', () => {
		const c = clock()
		const r = recorder(home().dir, c)
		r.begin('tui', '1')
		for (const ms of [3, 4]) {
			const at = c.now()
			c.advance(ms)
			r.span('discovery.windows_home', at)
		}
		expect(r.snapshot('ended')?.spans).toEqual([['discovery.windows_home', 0, 7, 2]])
	})

	it('times an async step and records it even when the step throws', async () => {
		const c = clock()
		const r = recorder(home().dir, c)
		r.begin('exec', '1')
		await expect(
			r.time('session_build.skills', async () => {
				c.advance(25)
				throw new Error('no skills today')
			}),
		).rejects.toThrow('no skills today')
		expect(() =>
			r.timeSync('session_build.memory', () => {
				c.advance(2)
				throw new Error('x')
			}),
		).toThrow('x')
		expect(r.snapshot('ended')?.spans).toEqual([
			['session_build.skills', 0, 25],
			['session_build.memory', 25, 2],
		])
	})

	it('writes one line when the start is ready, and nothing more when the process ends after', () => {
		const h = home()
		const c = clock()
		const r = recorder(h.dir, c)
		r.begin('tui', '1')
		mkdirSync(h.dir)
		c.advance(900)
		r.ready()
		r.ready()
		r.end()
		const lines = readFileSync(join(h.dir, STARTUP_FILE), 'utf8').trim().split('\n')
		expect(lines).toHaveLength(1)
		expect(JSON.parse(lines[0] as string)).toMatchObject({ outcome: 'ready', readyMs: 900 })
	})

	it('writes the start that ended before it was ready, with no ready time', () => {
		const h = home()
		const r = recorder(h.dir)
		r.begin('tui', '1')
		r.mark('first_byte')
		r.end()
		const [only] = readStartRecords(h.dir)
		expect(only).toMatchObject({ outcome: 'ended', readyMs: null })
		expect(only?.spans.map((row) => row[0])).toEqual(['first_byte'])
	})

	it('records nothing for a process that was never begun as a start', () => {
		const h = home()
		const r = recorder(h.dir)
		r.span('cli_setup.runtime_import', 0, 200)
		r.ready()
		r.end()
		expect(readStartRecords(h.dir)).toEqual([])
	})

	it('is switched off by NAMZU_STARTUP_RECORD=off', () => {
		const h = home()
		const r = recorder(h.dir, clock(), { NAMZU_STARTUP_RECORD: 'off' })
		r.begin('tui', '1')
		r.ready()
		expect(readStartRecords(h.dir)).toEqual([])
	})

	it('keeps only names from the fixed vocabulary: a path or a word with a space never becomes a span', () => {
		const r = recorder(home().dir)
		r.begin('tui', '1')
		r.span('/home/someone/project', 0, 5)
		r.span('Reading C:\\Users\\someone', 0, 5)
		r.span('x'.repeat(200), 0, 5)
		r.span('discovery', 0, 5)
		expect(r.snapshot('ended')?.spans.map((row) => row[0])).toEqual(['discovery'])
	})

	it('writes no path, no key and no text of the person: the line is the names and the numbers', () => {
		const h = home()
		const r = recorder(h.dir, clock(), {
			WSL_DISTRO_NAME: 'Ubuntu',
			OPENAI_API_KEY: 'sk-secret-123',
		})
		r.begin('tui', '1.2.3')
		r.mark('first_frame')
		r.ready()
		const text = readFileSync(join(h.dir, STARTUP_FILE), 'utf8')
		expect(text).not.toContain(h.home)
		expect(text).not.toContain('sk-secret')
		expect(text).not.toContain('Ubuntu')
		expect(Object.keys(JSON.parse(text)).sort()).toEqual([
			'at',
			'cli',
			'mode',
			'outcome',
			'platform',
			'readyMs',
			'spans',
			'wsl',
		])
		expect(JSON.parse(text).wsl).toBe(true)
	})

	it('keeps a bounded file: the last starts, newest last', () => {
		const h = home()
		mkdirSync(h.dir)
		for (let i = 0; i < 120; i++) {
			const c = clock()
			const r = createRecorder({
				now: c.now,
				dir: () => h.dir,
				env: {},
				clock: () => new Date(Date.UTC(2026, 10, 30, 9, 0, i % 60)),
			})
			r.begin('tui', `v${i}`)
			// A start with many spans, so the file crosses its size limit quickly.
			for (let k = 0; k < 40; k++) r.span(`session_build.step_${k}`, 0, k + 1)
			c.advance(1000 + i)
			r.ready()
		}
		const file = join(h.dir, STARTUP_FILE)
		const lines = readFileSync(file, 'utf8').trim().split('\n')
		expect(lines.length).toBeLessThan(KEEP_STARTS * 2)
		expect(statSync(file).size).toBeLessThan(40 * 1024)
		const read = readStartRecords(h.dir)
		expect(read).toHaveLength(KEEP_STARTS)
		expect(read.at(-1)?.cli).toBe('v119')
		expect(read[0]?.cli).toBe('v100')
	})

	it('skips a line that is torn or foreign when reading', () => {
		const h = home()
		mkdirSync(h.dir)
		const r = recorder(h.dir)
		r.begin('exec', '1')
		r.ready()
		const file = join(h.dir, STARTUP_FILE)
		writeFileSync(file, `not json\n{"at":1}\n${readFileSync(file, 'utf8')}{"at":"x","mo`)
		expect(readStartRecords(h.dir)).toHaveLength(1)
	})

	it('does not make the Namzu home, and uses the logs folder of one that exists', () => {
		const h = home()
		expect(startupRecordDir({ NAMZU_HOME: join(h.home, 'absent') })).toBeNull()
		expect(startupRecordDir({ NAMZU_HOME: h.home })).toBe(join(h.home, 'logs'))
		expect(startupRecordDir({}, () => h.home)).toBeNull()
		mkdirSync(join(h.home, '.namzu'))
		expect(startupRecordDir({}, () => h.home)).toBe(join(h.home, '.namzu', 'logs'))
	})

	it('creates the logs folder under an existing home the first time it writes', () => {
		const h = home()
		const r = createRecorder({ env: { NAMZU_HOME: h.home }, now: () => 5 })
		r.begin('tui', '1')
		r.ready()
		expect(readStartRecords(h.dir)).toHaveLength(1)
	})
})

describe('slowest first', () => {
	it('names the step that was slow before the whole it sits in', () => {
		const c = clock()
		const r = recorder(home().dir, c)
		r.begin('tui', '1')
		r.span('session_build', 0, 500)
		r.span('session_build.browser_import', 20, 420)
		r.span('session_build.skills', 440, 480)
		r.span('module_load', 0, 480)
		const order = slowestFirst(r.snapshot('ended') as NonNullable<ReturnType<typeof r.snapshot>>)
		expect(order.map((row) => row[0])).toEqual([
			'module_load',
			'session_build.browser_import',
			'session_build.skills',
			'session_build',
		])
	})
})
