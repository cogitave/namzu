import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import stringWidth from 'string-width'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import { type StartRecord, createRecorder } from '../../startup-record.js'
import { parseDebugStartupArgs, renderStartups, startupsJson } from '../debug.js'

const roots: string[] = []
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	for (const root of roots.splice(0)) removeTempDir(root)
})

function record(over: Partial<StartRecord> = {}): StartRecord {
	return {
		at: '2026-11-30T09:15:30.000Z',
		mode: 'tui',
		cli: '1',
		platform: 'linux-x64',
		wsl: false,
		outcome: 'ready',
		readyMs: 1200,
		spans: [
			['module_load', 0, 40],
			['session_build', 600, 500],
			['session_build.browser_import', 610, 400],
			['session_build.skills', 1020, 30],
			['discovery', 560, 14],
			['ready', 1200, 0],
		],
		...over,
	}
}

describe('namzu debug startup arguments', () => {
	it('takes --last 1 to 20, --spans and --json, and nothing else', () => {
		expect(parseDebugStartupArgs([])).toEqual({ last: 10, spans: false, json: false })
		expect(parseDebugStartupArgs(['--last', '3', '--spans', '--json'])).toEqual({
			last: 3,
			spans: true,
			json: true,
		})
		expect(parseDebugStartupArgs(['--last=20'])).toMatchObject({ last: 20 })
		expect(parseDebugStartupArgs(['--last', '21'])).toMatchObject({ error: expect.any(String) })
		expect(parseDebugStartupArgs(['--last', '0'])).toMatchObject({ error: expect.any(String) })
		expect(parseDebugStartupArgs(['--last'])).toMatchObject({ error: expect.any(String) })
		expect(parseDebugStartupArgs(['--bogus'])).toMatchObject({ error: expect.any(String) })
	})
})

describe('the start-up table', () => {
	it('lists the newest start first with its slowest step named first', () => {
		const text = renderStartups(
			[
				record({ at: '2026-11-29T08:00:00.000Z', readyMs: 900 }),
				record({ wsl: true, readyMs: 1500 }),
			],
			false,
		)
		const rows = text.split('\n')
		const header = rows.findIndex((row) => row.startsWith('start (UTC)'))
		expect(rows[header + 1]).toContain('2026-11-30 09:15:30')
		expect(rows[header + 1]).toContain('tui (WSL)')
		expect(rows[header + 1]).toContain('1500')
		expect(rows[header + 2]).toContain('2026-11-29 08:00:00')
		// The step that was slow, not the whole it sits in, comes first.
		expect(rows[header + 1]).toContain('session_build.browser_import 400')
		expect(rows[header + 1]?.indexOf('session_build.browser_import')).toBeLessThan(
			rows[header + 1]?.indexOf('module_load') ?? 0,
		)
	})

	it('says what is missing when nothing is recorded, and says a start that never got ready', () => {
		expect(renderStartups([], false)).toContain('No starts are recorded yet')
		expect(renderStartups([record({ readyMs: null, outcome: 'ended' })], false)).toContain(
			'not ready',
		)
	})

	it('shows every step under a start with --spans', () => {
		const text = renderStartups([record()], true)
		expect(text).toContain('    discovery: at 560, 14 long')
		expect(text).toContain('    ready: at 1200')
	})

	it('has a JSON form with every step and the order slowest first', () => {
		const json = startupsJson([record()]) as {
			schemaVersion: number
			starts: { slowest: string[]; spans: { name: string; count: number }[] }[]
		}
		expect(json.schemaVersion).toBe(1)
		expect(json.starts[0]?.slowest[0]).toBe('session_build.browser_import')
		expect(json.starts[0]?.spans).toHaveLength(6)
		expect(json.starts[0]?.spans[0]).toMatchObject({ name: 'module_load', count: 1 })
	})
})

describe('namzu debug startup, run as the command', () => {
	function capture() {
		const out = { stdout: '', stderr: '' }
		vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
			out.stdout += String(chunk)
			return true
		})
		vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
			out.stderr += String(chunk)
			return true
		})
		return out
	}

	function homeWithStarts(count: number): string {
		const home = mkdtempSync(join(tmpdir(), 'namzu-debug-startup-'))
		roots.push(home)
		mkdirSync(join(home, 'logs'))
		for (let i = 0; i < count; i++) {
			let at = 0
			const r = createRecorder({
				now: () => at,
				env: { NAMZU_HOME: home },
				clock: () => new Date(Date.UTC(2026, 10, 30, 9, i, 0)),
			})
			r.begin('tui', '1')
			at = 100
			r.span('discovery', 0)
			at = 1000 + i
			r.ready()
		}
		return home
	}

	it('prints the table from the Namzu home', async () => {
		vi.stubEnv('NAMZU_HOME', homeWithStarts(2))
		const out = capture()
		const code = await runCli({ argv: ['node', 'namzu', 'debug', 'startup'] })
		expect(code).toBe(0)
		expect(out.stdout).toContain('The last 2 starts, newest first')
		expect(out.stdout).toContain('1001')
	})

	it('prints JSON with --json and limits with --last', async () => {
		vi.stubEnv('NAMZU_HOME', homeWithStarts(3))
		const out = capture()
		const code = await runCli({
			argv: ['node', 'namzu', 'debug', 'startup', '--json', '--last', '2'],
		})
		expect(code).toBe(0)
		const parsed = JSON.parse(out.stdout) as { starts: { readyMs: number }[] }
		expect(parsed.starts.map((s) => s.readyMs)).toEqual([1002, 1001])
	})

	it.each([
		[['--last', '21'], 'got 21'],
		[['--last', 'abc'], 'got abc'],
		[['--frob'], '--frob'],
	])('explains invalid startup arguments %j', async (args, problem) => {
		vi.stubEnv('NAMZU_HOME', homeWithStarts(1))
		const out = capture()
		expect(await runCli({ argv: ['node', 'namzu', 'debug', 'startup', ...args] })).toBe(64)
		expect(out.stderr).toContain(problem)
	})

	it('refuses an area it does not know with a usage error', async () => {
		vi.stubEnv('NAMZU_HOME', homeWithStarts(1))
		const out = capture()
		const code = await runCli({ argv: ['node', 'namzu', 'debug', 'nothing'] })
		expect(code).toBe(64)
		expect(out.stderr).toContain('Unknown debug command: nothing')
	})
})

it.each([46, 120])('aligns the startup columns at %i cells', (columns) => {
	const mode = 'Türkçe 界 🐈'
	const rows = renderStartups(
		[record({ readyMs: 1234 }), record({ mode: mode as StartRecord['mode'], readyMs: 2345 })],
		false,
		columns,
	).split('\n')
	const first = rows.find((row) => row.includes('1234')) ?? ''
	const second = rows.find((row) => row.includes('2345')) ?? ''
	expect(second).toContain(mode)
	expect(stringWidth(first.split('1234')[0] ?? '')).toBe(stringWidth(second.split('2345')[0] ?? ''))
})
