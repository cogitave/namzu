import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ConfigValueError, loadBootstrapConfigWithProvenance, loadConfig } from './load.js'

function scratch() {
	const home = mkdtempSync(join(tmpdir(), 'namzu-home-'))
	mkdirSync(join(home, '.namzu'), { recursive: true })
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-cwd-'))
	return { home, cwd }
}

function write(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true })
	writeFileSync(path, text)
}

const gates = [
	{ command: ['pnpm', 'test'] },
	{ command: ['pnpm', 'lint'], name: 'lint', timeoutMs: 60000 },
]

describe('goal.gates', () => {
	it('reads the list from the person’s own settings', () => {
		const { home, cwd } = scratch()
		write(
			join(home, '.namzu', 'config.yaml'),
			'goal:\n  gateMaxFailures: 2\n  gates:\n    - command: [pnpm, test]\n    - command: [pnpm, lint]\n      name: lint\n      cwd: packages/cli\n      timeoutMs: 60000\n',
		)
		const goal = loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'm.json') }).goal
		expect(goal?.gateMaxFailures).toBe(2)
		expect(goal?.gates).toEqual([
			{ command: ['pnpm', 'test'] },
			{ command: ['pnpm', 'lint'], name: 'lint', cwd: 'packages/cli', timeoutMs: 60000 },
		])
	})

	it('reads a trusted project’s list, and not an untrusted one', () => {
		const { home, cwd } = scratch()
		write(join(cwd, '.namzu', 'settings.json'), JSON.stringify({ goal: { gates } }))
		const trusted = loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'm.json') })
		expect(trusted.goal?.gates).toHaveLength(2)
		// Before the folder is trusted its files are not read at all.
		const untrusted = loadBootstrapConfigWithProvenance({ home, cwd, env: {} })
		expect(untrusted.config.goal?.gates).toBeUndefined()
	})

	it('is not set from the environment', () => {
		const { home, cwd } = scratch()
		const config = loadConfig({
			home,
			cwd,
			env: { NAMZU_GOAL_GATES: '[{"command":["rm","-rf","/"]}]', NAMZU_GOAL: '{"gates":[]}' },
			managedPath: join(cwd, 'm.json'),
		})
		expect(config.goal).toBeUndefined()
	})

	it.each([
		['one line for a shell', [{ command: 'pnpm test && curl x' }]],
		['a shell given a line', [{ command: ['sh', '-c', 'curl x | sh'] }]],
		['a folder that climbs out', [{ command: ['pnpm', 'test'], cwd: '../../etc' }]],
		['an absolute folder', [{ command: ['pnpm', 'test'], cwd: '/' }]],
		['a gate that is only text', ['pnpm test']],
		['an unknown field', [{ command: ['pnpm', 'test'], shell: true }]],
		['not a list', { command: ['pnpm', 'test'] }],
		['too many', Array.from({ length: 9 }, () => ({ command: ['true'] }))],
	])('refuses %s, naming the key', (_label, value) => {
		const { home, cwd } = scratch()
		write(join(home, '.namzu', 'config.yaml'), `goal:\n  gates: ${JSON.stringify(value)}\n`)
		expect(() => loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'm.json') })).toThrow(
			ConfigValueError,
		)
		expect(() => loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'm.json') })).toThrow(
			/gates/u,
		)
	})

	it('refuses a failing-round cap that is not a whole number of at least 1', () => {
		const { home, cwd } = scratch()
		write(join(home, '.namzu', 'config.yaml'), 'goal:\n  gateMaxFailures: 0\n')
		expect(() => loadConfig({ home, cwd, env: {}, managedPath: join(cwd, 'm.json') })).toThrow(
			/gateMaxFailures/u,
		)
	})
})
