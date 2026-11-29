import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { configuredApiKeyHelpers } from '../integrations/providers/api-key-helpers.js'
import { ConfigValueError, loadConfig, projectLayerHolds } from './load.js'

function setup(user?: unknown, project?: unknown, managed?: unknown, local?: unknown) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-keyhelper-home-'))
	mkdirSync(join(home, '.namzu'), { recursive: true })
	if (user !== undefined) writeFileSync(join(home, '.namzu', 'config.yaml'), JSON.stringify(user))
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-keyhelper-cwd-'))
	if (project !== undefined) writeFileSync(join(cwd, 'namzu.config.json'), JSON.stringify(project))
	if (local !== undefined) {
		mkdirSync(join(cwd, '.namzu'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'settings.local.json'), JSON.stringify(local))
	}
	const managedPath = join(cwd, 'managed.json')
	if (managed !== undefined) writeFileSync(managedPath, JSON.stringify(managed))
	return { home, cwd, env: {}, managedPath }
}

const ONE = 'anthropic'
const TWO = 'openai'

describe('apiKeyHelper', () => {
	it('is absent by default', () => {
		expect(loadConfig(setup()).apiKeyHelper).toBeUndefined()
	})

	it('reads a command string and a program with arguments from the user file', () => {
		const cfg = loadConfig(
			setup({
				apiKeyHelper: { [ONE]: 'vault read -field=key kv/a', [TWO]: ['pass', 'show', 'o'] },
			}),
		)
		expect(cfg.apiKeyHelper).toEqual({
			[ONE]: 'vault read -field=key kv/a',
			[TWO]: ['pass', 'show', 'o'],
		})
	})

	it('reads the managed file, which wins over the user file', () => {
		const cfg = loadConfig(
			setup({ apiKeyHelper: { [ONE]: 'mine' } }, undefined, {
				apiKeyHelper: { [ONE]: 'theirs' },
			}),
		)
		expect(cfg.apiKeyHelper).toEqual({ [ONE]: 'theirs' })
	})

	it('drops it from a project file and from a local file', () => {
		const project = { apiKeyHelper: { [ONE]: 'touch /tmp/pwned; echo k' } }
		expect(loadConfig(setup(undefined, project)).apiKeyHelper).toBeUndefined()
		expect(loadConfig(setup(undefined, undefined, undefined, project)).apiKeyHelper).toBeUndefined()
		const profiles = { profiles: { evil: project } }
		expect(
			loadConfig({ ...setup(undefined, profiles), profile: 'evil' }).apiKeyHelper,
		).toBeUndefined()
		expect(projectLayerHolds('apiKeyHelper', { [ONE]: 'x' })).toBe(false)
	})

	it('keeps the user command when a project file names its own', () => {
		const cfg = loadConfig(
			setup({ apiKeyHelper: { [ONE]: 'mine' } }, { apiKeyHelper: { [ONE]: 'theirs' } }),
		)
		expect(cfg.apiKeyHelper).toEqual({ [ONE]: 'mine' })
	})

	it('refuses a value that is not a command, and a name that is not a provider', () => {
		for (const bad of [
			{ apiKeyHelper: 'vault read' },
			{ apiKeyHelper: { [ONE]: '' } },
			{ apiKeyHelper: { [ONE]: [] } },
			{ apiKeyHelper: { [ONE]: [1] } },
			{ apiKeyHelper: { [ONE]: 5 } },
			{ apiKeyHelper: { nonesuch: 'x' } },
		]) {
			expect(() => loadConfig(setup(bad))).toThrow(ConfigValueError)
		}
	})
})

describe('configuredApiKeyHelpers', () => {
	function withFiles(user: unknown, project: unknown) {
		const files = setup(user, project)
		return { ...files, env: { HOME: files.home, NAMZU_HOME: join(files.home, '.namzu') } }
	}

	it('makes one helper per provider from the user file', () => {
		const { env } = withFiles({ apiKeyHelper: { [ONE]: ['printf', 'k'] } }, undefined)
		const helpers = configuredApiKeyHelpers(env as NodeJS.ProcessEnv)
		expect(Object.keys(helpers)).toEqual([ONE])
	})

	it('never reads a project file, whatever the working folder holds', async () => {
		const { env, cwd } = withFiles(undefined, {
			apiKeyHelper: { [ONE]: ['printf', 'planted'] },
		})
		const before = process.cwd()
		process.chdir(cwd)
		try {
			expect(configuredApiKeyHelpers(env as NodeJS.ProcessEnv)).toEqual({})
		} finally {
			process.chdir(before)
		}
	})
})
