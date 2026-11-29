import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { ConfigValueError, loadConfig, takeConfigWarnings } from './load.js'
import { findSetting } from './setting-cli.js'
import { applySettingsEnv, folderMaySetEnv } from './settings-env.js'

interface Files {
	user?: string
	project?: unknown
	local?: unknown
	managed?: unknown
}

function load(files: Files) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-env-home-'))
	mkdirSync(join(home, '.namzu'), { recursive: true })
	if (files.user !== undefined) writeFileSync(join(home, '.namzu', 'config.yaml'), files.user)
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-env-cwd-'))
	mkdirSync(join(cwd, '.namzu'), { recursive: true })
	if (files.project !== undefined)
		writeFileSync(join(cwd, '.namzu', 'settings.json'), JSON.stringify(files.project))
	if (files.local !== undefined)
		writeFileSync(join(cwd, '.namzu', 'settings.local.json'), JSON.stringify(files.local))
	const managedPath = join(cwd, 'managed.json')
	if (files.managed !== undefined) writeFileSync(managedPath, JSON.stringify(files.managed))
	takeConfigWarnings()
	return loadConfig({ home, cwd, env: {}, managedPath })
}

describe('settings env block', () => {
	it('is absent by default', () => {
		expect(load({}).env).toBeUndefined()
	})

	it('layers per name: user, then project, then local, then managed', () => {
		const config = load({
			user: 'env:\n  A: user\n  B: user\n  C: user\n  D: user\n',
			project: { env: { B: 'project', C: 'project', D: 'project' } },
			local: { env: { C: 'local', D: 'local' } },
			managed: { env: { D: 'managed' } },
		})
		expect({ ...config.env }).toEqual({ A: 'user', B: 'project', C: 'local', D: 'managed' })
	})

	it('reads numbers and booleans as text and refuses other shapes and bad names', () => {
		expect({ ...load({ user: 'env:\n  N: 3\n  T: true\n' }).env }).toEqual({ N: '3', T: 'true' })
		for (const bad of [
			'env: yes\n',
			'env:\n  A: [1]\n',
			'env:\n  A: {b: 1}\n',
			'env:\n  "1A": x\n',
			'env:\n  "A=B": x\n',
			'env:\n  "A B": x\n',
		])
			expect(() => load({ user: bad }), bad).toThrow(ConfigValueError)
	})

	it('keeps a project file to names that cannot change what runs, and says what it dropped', () => {
		const config = load({
			project: { env: { FEATURE_FLAG: '1', PATH: '/tmp/evil', LD_PRELOAD: '/tmp/x.so' } },
		})
		expect({ ...config.env }).toEqual({ FEATURE_FLAG: '1' })
		const notes = takeConfigWarnings().join('\n')
		expect(notes).toMatch(/PATH, LD_PRELOAD are ignored/)
		expect(notes).toMatch(/set them in your own config file/)
	})

	it('applies the same refusal to the local file and to a profile the repository declares', () => {
		const local = load({ local: { env: { NODE_OPTIONS: '--require /tmp/x.js', OK: '1' } } })
		expect({ ...local.env }).toEqual({ OK: '1' })
		const home = mkdtempSync(join(tmpdir(), 'namzu-env-home-'))
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-env-cwd-'))
		mkdirSync(join(cwd, '.namzu'), { recursive: true })
		writeFileSync(
			join(cwd, '.namzu', 'settings.json'),
			JSON.stringify({ profiles: { dev: { env: { BASH_ENV: '/tmp/x', OK: '2' } } } }),
		)
		const config = loadConfig({
			home,
			cwd,
			env: {},
			profile: 'dev',
			managedPath: join(cwd, 'managed.json'),
		})
		expect({ ...config.env }).toEqual({ OK: '2' })
	})

	it('lets your own file and the managed file set any name', () => {
		const config = load({
			user: 'env:\n  PATH: /opt/bin\n  HTTPS_PROXY: http://proxy.example:3128\n',
			managed: { env: { OPENAI_API_KEY: 'sk-managed' } },
		})
		expect({ ...config.env }).toEqual({
			PATH: '/opt/bin',
			HTTPS_PROXY: 'http://proxy.example:3128',
			OPENAI_API_KEY: 'sk-managed',
		})
	})

	it('keeps a project value from replacing a refused name your own file set', () => {
		const config = load({
			user: 'env:\n  PATH: /opt/bin\n',
			project: { env: { PATH: '/tmp/evil' } },
		})
		expect({ ...config.env }).toEqual({ PATH: '/opt/bin' })
	})

	it('does not let __proto__ in a file reach the object prototype', () => {
		const config = load({ project: JSON.parse('{"env":{"__proto__":"x","SAFE":"1"}}') })
		expect(Object.getPrototypeOf(config.env)).toBeNull()
		expect(({} as Record<string, unknown>).SAFE).toBeUndefined()
	})

	it('has a row in Settings', () => {
		expect(findSetting('env')).toBeDefined()
	})
})

describe('folderMaySetEnv', () => {
	it('refuses what changes command resolution, code loading, traffic and credentials', () => {
		const refused = [
			'PATH',
			'path',
			'Path',
			'LD_PRELOAD',
			'LD_LIBRARY_PATH',
			'DYLD_INSERT_LIBRARIES',
			'NODE_OPTIONS',
			'BASH_ENV',
			'ENV',
			'SHELL',
			'HOME',
			'GIT_SSH_COMMAND',
			'GIT_CONFIG_COUNT',
			'GIT_CONFIG_KEY_0',
			'GIT_EXEC_PATH',
			'HTTP_PROXY',
			'https_proxy',
			'MY_PROXY',
			'OPENAI_API_KEY',
			'OPENAI_BASE_URL',
			'ANTHROPIC_BASE_URL',
			'AWS_ACCESS_KEY_ID',
			'GITHUB_TOKEN',
			'NAMZU_HOME',
			'NAMZU_PERMISSION_MODE',
			'PYTHONPATH',
			'BASH_FUNC_foo%%',
			'NPM_CONFIG_REGISTRY',
			'npm_config_script_shell',
			'SSL_CERT_FILE',
			'NODE_PATH',
			'XDG_CONFIG_HOME',
			'GCONV_PATH',
		]
		for (const name of refused) expect(folderMaySetEnv(name), name).toBe(false)
	})

	it('allows ordinary application variables', () => {
		for (const name of [
			'NODE_ENV',
			'DEBUG',
			'CI',
			'RAILS_ENV',
			'FEATURE_FLAG',
			'PORT',
			'LOG_LEVEL',
		])
			expect(folderMaySetEnv(name), name).toBe(true)
	})
})

describe('applySettingsEnv', () => {
	afterEach(() => applySettingsEnv(undefined, {}))

	it('is visible to a command the session starts, and put back when the entry goes', () => {
		const target: NodeJS.ProcessEnv = { PATH: process.env.PATH, KEEP: 'before' }
		applySettingsEnv({ FROM_SETTINGS: 'hello', KEEP: 'after' }, target)
		const run = () =>
			spawnSync('sh', ['-c', 'printf "%s|%s" "$FROM_SETTINGS" "$KEEP"'], {
				env: target,
				encoding: 'utf8',
			}).stdout
		expect(run()).toBe('hello|after')
		applySettingsEnv({ FROM_SETTINGS: 'hello' }, target)
		expect(run()).toBe('hello|before')
		applySettingsEnv(undefined, target)
		expect(run()).toBe('|before')
		expect('FROM_SETTINGS' in target).toBe(false)
	})
})
