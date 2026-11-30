import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isCredentialEnvKey } from '@namzu/sdk'
import { ConfigValueError, loadConfig, takeConfigWarnings } from './load.js'
import { findSetting } from './setting-cli.js'
import {
	applySettingsEnv,
	deliberateEnvKeysSettled,
	folderMaySetEnv,
	isCredentialEnvKeyCopy,
} from './settings-env.js'

const deliberate = vi.hoisted(() => vi.fn())
vi.mock('@namzu/sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('@namzu/sdk')>()),
	setDeliberateEnvKeys: deliberate,
}))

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

/** Variables the program reads that only describe the terminal or locale; a folder may set them. */
const READ_BUT_HARMLESS = new Set([
	'ALACRITTY_LOG',
	'ALACRITTY_SOCKET',
	'COLORFGBG',
	'COLORTERM',
	'CURSOR_TRACE_ID',
	'FORCE_COLOR',
	'GHOSTTY_RESOURCES_DIR',
	'ITERM_SESSION_ID',
	'KITTY_WINDOW_ID',
	'KONSOLE_VERSION',
	'LANG',
	'LC_ALL',
	'LC_MESSAGES',
	'MODEL',
	'NO_COLOR',
	'PROCESSOR_ARCHITECTURE',
	'PROCESSOR_ARCHITEW6432',
	'STY',
	'TERM',
	'TERM_PROGRAM',
	'TMUX',
	'VTE_VERSION',
	'WEZTERM_EXECUTABLE',
	'WT_SESSION',
	'ZELLIJ',
])

function sourceFiles(dir: string, out: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === 'node_modules' || entry.name === 'dist') continue
		const full = join(dir, entry.name)
		if (entry.isDirectory()) sourceFiles(full, out)
		else if (/\.ts$/.test(entry.name) && !/\.(test|proc-test)\.ts$/.test(entry.name)) out.push(full)
	}
	return out
}

describe('every variable the program reads', () => {
	it('is refused from a folder unless it is listed as harmless', () => {
		const packages = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
		const roots = [
			join(packages, 'cli', 'src'),
			...readdirSync(join(packages, 'providers'), { withFileTypes: true })
				.filter((entry) => entry.isDirectory())
				.map((entry) => join(packages, 'providers', entry.name, 'src')),
		]
		const names = new Set<string>()
		const read = /\benv(?:ironment)?\.([A-Z][A-Z0-9_]{2,})\b|\benv\[['"]([A-Z][A-Z0-9_]+)['"]\]/g
		for (const root of roots) {
			let files: string[]
			try {
				files = sourceFiles(root)
			} catch {
				continue
			}
			for (const file of files)
				for (const match of readFileSync(file, 'utf8').matchAll(read)) {
					const name = match[1] ?? match[2]
					if (name !== undefined) names.add(name)
				}
		}
		expect(names.size).toBeGreaterThan(50)
		const open = [...names].filter((name) => folderMaySetEnv(name) && !READ_BUT_HARMLESS.has(name))
		expect(open, 'refuse these in settings-env.ts, or list them as harmless here').toEqual([])
	})

	it('refuses the provider addresses and credential homes that carry no key-like suffix', () => {
		for (const name of [
			'OLLAMA_HOST',
			'LMSTUDIO_HOST',
			'CLAUDE_CONFIG_DIR',
			'CODEX_HOME',
			'OPENCODE_AUTH_CONTENT',
			'OTEL_EXPORTER_OTLP_HEADERS',
			'ZDOTDIR',
			'OPENSSL_CONF',
			'ELECTRON_RUN_AS_NODE',
			'DEBUGINFOD_URLS',
			'LDFLAGS',
			'RUSTFLAGS',
			'CC',
			'RSYNC_RSH',
			'MANPAGER',
			'BASH_XTRACEFD',
			'DISPLAY',
			'VSCODE_GIT_ASKPASS_MAIN',
		])
			expect(folderMaySetEnv(name), name).toBe(false)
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

describe('applySettingsEnv and the shell tool scrub', () => {
	afterEach(() => applySettingsEnv(undefined))

	it('tells the shell tool the names were written on purpose, so a credential-shaped one is kept', async () => {
		deliberate.mockClear()
		applySettingsEnv({ DEPLOY_TOKEN: 'x', FEATURE: '1' })
		await deliberateEnvKeysSettled()
		expect(deliberate).toHaveBeenLastCalledWith(['DEPLOY_TOKEN', 'FEATURE'])
		applySettingsEnv(undefined)
		await deliberateEnvKeysSettled()
		expect(deliberate).toHaveBeenLastCalledWith([])
	})

	it('does not do so for a scratch target', () => {
		deliberate.mockClear()
		applySettingsEnv({ DEPLOY_TOKEN: 'x' }, {})
		expect(deliberate).not.toHaveBeenCalled()
		applySettingsEnv(undefined, {})
	})
})

describe('the start-up copy of the credential-name test', () => {
	it.each([
		'PATH',
		'HOME',
		'API_KEY',
		'api_key',
		'MY_TOKEN',
		'PASSWORD',
		'DB_PASSWD',
		'SECRET',
		'GH_PAT',
		'PATH_X',
		'AUTH',
		'X_AUTH_Y',
		'AUTHOR',
		'SESSION_ID',
		'COOKIE',
		'SIGNATURE',
		'KUBECONFIG',
		'kubeconfig',
		'NETRC',
		'AWS_SESSION_TOKEN',
		'NPM_CONFIG__AUTH',
		'GOOGLE_APPLICATION_CREDENTIALS',
		'DOCKER_AUTH_CONFIG',
		'PRIVATE_X',
		'FEATURE',
		'NODE_ENV',
		'PATIENT',
		'',
	])('answers as the SDK does for %s', (name) => {
		expect(isCredentialEnvKeyCopy(name)).toBe(isCredentialEnvKey(name))
	})
})

describe('every host that starts commands exports the block', () => {
	it('exports it from the shared context builder and from the server that reads its own folder', () => {
		const src = join(dirname(fileURLToPath(import.meta.url)), '..')
		expect(readFileSync(join(src, 'cli.ts'), 'utf8')).toMatch(
			/applySettingsEnv\(loadedConfig\.env\)/,
		)
		expect(readFileSync(join(src, 'commands', 'mcp-serve.ts'), 'utf8')).toMatch(
			/applySettingsEnv\(config\.env\)/,
		)
	})
})

describe('a folder block never carries a name the shell scrub would withhold', () => {
	it.each([
		'NETRC',
		'SSLKEYLOGFILE',
		'AUTH_URL',
		'PRIVATE_REGISTRY',
		'KEYRING_BACKEND',
		'SESSION_ID',
		'PAT_FILE',
		'COOKIE_JAR',
		'SIGNATURE_MODE',
		'TOKEN_URL',
		'KEYCHAIN',
	])('refuses %s from a folder', (name) => {
		expect(folderMaySetEnv(name)).toBe(false)
	})

	it('holds for every credential-shaped name tried', () => {
		for (const name of ['MY_AUTH', 'X_KEYFILE', 'APP_PASSWORD_FILE', 'GH_PAT', 'netrc'])
			if (isCredentialEnvKey(name)) expect(folderMaySetEnv(name)).toBe(false)
	})
})
