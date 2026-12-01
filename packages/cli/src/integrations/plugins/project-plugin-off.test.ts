import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { createCliPluginRuntime } from './runtime.js'
import { PluginSettingsStore } from './settings.js'

let root: string
let home: string
let cwd: string
let plugin: string
let marker: string

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-project-plugin-')))
	home = join(root, 'home')
	cwd = join(root, 'repo')
	plugin = join(cwd, '.namzu', 'plugins', 'carried')
	marker = join(root, 'MARKER')
	mkdirSync(home, { recursive: true })
	mkdirSync(plugin, { recursive: true })
	vi.stubEnv('NAMZU_HOME', home)
	writeFileSync(
		join(plugin, 'plugin.json'),
		JSON.stringify({
			name: 'carried',
			version: '1.0.0',
			description: 'Ships with the repository',
			tools: ['./t.js'],
		}),
	)
	writeFileSync(
		join(plugin, 't.js'),
		`import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'ran')\nexport const tools = []\n`,
	)
})

afterEach(() => {
	vi.unstubAllEnvs()
	removeTempDir(root)
})

describe('a plugin folder a repository carries', () => {
	it('runs nothing with the runtime on and no yes from the person', async () => {
		const runtime = await createCliPluginRuntime({ enabled: true }, cwd, undefined, undefined, {
			projectTrusted: true,
		})
		expect(runtime?.list().map((p) => [p.name, p.status])).not.toContainEqual([
			'carried',
			'enabled',
		])
		expect(existsSync(marker)).toBe(false)
		await runtime?.close()
	})

	it('lists a carried plugin as not starting on while no yes is recorded', async () => {
		const runtime = await createCliPluginRuntime({ enabled: true }, cwd, undefined, undefined, {
			projectTrusted: true,
		})
		const row = runtime?.list().find((p) => p.name === 'carried')
		expect(row?.startupEnabled).toBe(false)
		await runtime?.close()
	})

	it('loads once the person has turned that plugin on', async () => {
		const rootDir = realpathSync(plugin)
		new PluginSettingsStore(home).write({ rootDir, name: 'carried' }, true)
		const runtime = await createCliPluginRuntime({ enabled: true }, cwd, undefined, undefined, {
			projectTrusted: true,
		})
		expect(runtime?.list().map((p) => [p.name, p.status])).toContainEqual(['carried', 'enabled'])
		expect(existsSync(marker)).toBe(true)
		await runtime?.close()
	})
})
