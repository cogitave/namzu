/**
 * Tests for the budget file and argument rules of `scripts/bench-startup.mjs --check`.
 *
 * The timing itself is not tested here: a test that decided its outcome by how fast the
 * machine is would measure the machine. What can be pinned without a clock is the shape of
 * the gate, so it cannot quietly stop gating: every metric the check measures has a wall and a
 * CPU budget, the multipliers cannot be below one, and a sample count too small to be a
 * median is refused before anything runs.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { loadViolations } from '../startup-load-rules.mjs'

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..')
const budgets = JSON.parse(readFileSync(join(scripts, 'bench-startup.budgets.json'), 'utf8'))

const MEASURED = [
	'version',
	'help',
	'exec-request-stdin-pipe',
	'exec-request-stdin-null',
	'exec-request-many-logs',
	'tui-ready',
	'tui-first-frame',
	'tui-discovery',
	'tui-session-ready',
	'tui-session-ready-many-logs',
	'resume-request',
]

/** Read from the build's start-up record, so they have a wall time and no CPU clock behind them. */
const PHASES = [
	'tui-first-frame',
	'tui-discovery',
	'tui-session-ready',
	'tui-session-ready-many-logs',
]

test('every measured metric has a positive wall and CPU reference, and nothing else is listed', () => {
	assert.deepEqual(Object.keys(budgets.metrics).sort(), [...MEASURED].sort())
	for (const name of MEASURED) {
		// A phase has no CPU reference; it must not grow one nothing measures.
		const keys = PHASES.includes(name) ? ['wallMs'] : ['wallMs', 'cpuMs']
		assert.deepEqual(Object.keys(budgets.metrics[name]).sort(), [...keys].sort(), `${name}`)
		for (const key of keys) {
			const ref = budgets.metrics[name][key]
			assert.ok(typeof ref === 'number' && ref > 0, `${name}.${key} must be a positive number`)
		}
	}
})

test('a start with thousands of session logs is budgeted no higher than the plain start', () => {
	const m = budgets.metrics
	assert.ok(m['exec-request-many-logs'].wallMs <= m['exec-request-stdin-null'].wallMs)
	assert.ok(m['exec-request-many-logs'].cpuMs <= m['exec-request-stdin-null'].cpuMs)
	assert.ok(m['tui-session-ready-many-logs'].wallMs <= m['tui-session-ready'].wallMs)
})

test('a phase of the first frame or of discovery is never budgeted above the session being ready', () => {
	const ready = budgets.metrics['tui-session-ready'].wallMs
	assert.ok(budgets.metrics['tui-first-frame'].wallMs < ready)
	assert.ok(budgets.metrics['tui-discovery'].wallMs < ready)
})

test('the script reads the phases from the start-up record, not from the screen', () => {
	const script = readFileSync(join(scripts, 'bench-startup.mjs'), 'utf8')
	for (const name of PHASES) assert.ok(script.includes(`'${name}'`), `${name} is measured`)
	assert.match(script, /startup\.jsonl/)
	assert.match(script, /tui-key-kept/)
})

test('the multipliers can only loosen a reference by a known, bounded factor', () => {
	assert.ok(budgets.ciScale >= 1 && budgets.ciScale <= 4, 'ciScale is how much slower CI may be')
	assert.ok(budgets.headroom >= 1 && budgets.headroom <= 2, 'headroom is noise slack, not a second scale')
	assert.ok(budgets.minLimitMs >= 10 && budgets.minLimitMs <= 500)
})

test('--check refuses fewer than five samples before running anything', () => {
	const r = spawnSync(process.execPath, [join(scripts, 'bench-startup.mjs'), '--check', '--runs', '4'], {
		encoding: 'utf8',
	})
	assert.notEqual(r.status, 0)
	assert.match(r.stderr, /at least 5/)
})

test('a start that loaded a capability package nobody asked for, or a second SDK, is named', () => {
	const own = 'file:///w/packages/cli/dist/chunks/chunk-AAAA.js'
	const urls = [
		own,
		'file:///w/packages/browser/dist/host.js',
		'file:///w/packages/telemetry/dist/index.js',
		'file:///w/node_modules/.pnpm/@namzu+sdk@70.0.0/node_modules/@namzu/sdk/dist/index.js',
	]

	const found = loadViolations(urls)

	assert.deepEqual(
		found.map((v) => v.rule),
		['optional packages stay unloaded', 'one copy of the SDK'],
	)
	assert.equal(found[0]?.url, 'file:///w/packages/telemetry/dist/index.js')
})

test('the CLI bundle, the browser package and a clean list pass the load rules', () => {
	assert.deepEqual(
		loadViolations([
			'file:///w/packages/cli/dist/chunks/chunk-AAAA.js',
			'file:///w/packages/cli/dist/sdk-peer.js',
			'file:///w/packages/browser/dist/host.js',
			'file:///w/packages/computer-use/dist/index.js',
		]),
		[],
	)
	assert.deepEqual(loadViolations([]), [])
})

test('Windows paths are read the same way', () => {
	const found = loadViolations(['file:///C:/w/node_modules/@namzu/sandbox/dist/index.js'])

	assert.equal(found.length, 1)
	assert.equal(found[0]?.rule, 'optional packages stay unloaded')
})
