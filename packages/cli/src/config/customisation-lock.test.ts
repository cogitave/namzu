import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { launchMcpServers } from '../commands/exec-flags.js'
import { discoverAgentDefinitions } from '../integrations/subagents/definitions.js'
import { discoverSkills } from '../skills/store.js'
import { discoverUserCommands } from '../user-commands/store.js'
import {
	CUSTOMISATION_SURFACES,
	customisationLockNote,
	customisationLocked,
	lockedSurfaces,
	lockedSurfacesOf,
	recordCustomisationLock,
} from './customisation-lock.js'
import { ConfigValueError, launchSettingsLayer, loadConfig } from './load.js'

interface Files {
	readonly user?: string
	readonly project?: object
	readonly local?: object
	readonly managed?: object
	readonly launch?: object
}

function setup(files: Files = {}) {
	const home = mkdtempSync(join(tmpdir(), 'namzu-lock-home-'))
	mkdirSync(join(home, '.namzu'), { recursive: true })
	if (files.user !== undefined) writeFileSync(join(home, '.namzu', 'config.yaml'), files.user)
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-lock-cwd-'))
	if (files.project) writeFileSync(join(cwd, 'namzu.config.json'), JSON.stringify(files.project))
	if (files.local) writeFileSync(join(cwd, 'namzu.config.local.json'), JSON.stringify(files.local))
	const managedPath = join(cwd, 'managed.json')
	if (files.managed) writeFileSync(managedPath, JSON.stringify(files.managed))
	return {
		home,
		cwd,
		managedPath,
		load: () =>
			loadConfig({
				home,
				cwd,
				env: {},
				managedPath,
				...(files.launch
					? { launchLayers: [launchSettingsLayer('--settings', files.launch)] }
					: {}),
			}),
	}
}

const lock = (value: unknown) => ({ plugins: { lockCustomization: value } })

afterEach(() => recordCustomisationLock(undefined))

describe('plugins.lockCustomization is a managed setting', () => {
	it('reads true, false and a list of surfaces from the managed file', () => {
		expect(setup({ managed: lock(true) }).load().plugins).toMatchObject({ lockCustomization: true })
		expect(setup({ managed: lock(false) }).load().plugins).toMatchObject({
			lockCustomization: false,
		})
		expect(setup({ managed: lock(['skills', 'hooks', 'skills']) }).load().plugins).toMatchObject({
			lockCustomization: ['skills', 'hooks'],
		})
	})

	it('is dropped from the user, project and local files, so none can set or unset it', () => {
		const config = setup({
			user: 'plugins:\n  enabled: true\n  lockCustomization: false\n',
			project: { plugins: { enabled: true, lockCustomization: false } },
			local: { plugins: { lockCustomization: false } },
			managed: lock(['hooks']),
		}).load()
		expect(config.plugins).toMatchObject({ lockCustomization: ['hooks'] })
		const none = setup({
			user: 'plugins:\n  enabled: true\n  lockCustomization: true\n',
			project: { plugins: { lockCustomization: true } },
		}).load()
		expect(none.plugins?.lockCustomization).toBeUndefined()
		expect(lockedSurfaces()).toEqual([])
	})

	it('refuses a value that is not true, false or a list of known surfaces: a typo must not lock nothing', () => {
		for (const bad of ['yes', 1, ['skils'], ['skills', 7], { skills: true }]) {
			expect(() => setup({ managed: lock(bad) }).load(), JSON.stringify(bad)).toThrow(
				ConfigValueError,
			)
		}
	})

	it('records what the managed file locks for every discovery to read', () => {
		setup({ managed: lock(['agents', 'servers']) }).load()
		expect(lockedSurfaces()).toEqual(['agents', 'servers'])
		expect(customisationLocked('agents')).toBe(true)
		expect(customisationLocked('skills')).toBe(false)
		setup({ managed: lock(true) }).load()
		expect(lockedSurfaces()).toEqual([...CUSTOMISATION_SURFACES])
		setup().load()
		expect(lockedSurfaces()).toEqual([])
		expect(lockedSurfacesOf(false)).toEqual([])
		expect(customisationLockNote([])).toBeUndefined()
		expect(customisationLockNote(['skills', 'servers'])).toContain(
			'skills and commands, tool servers',
		)
	})
})

const spec = { command: 'node' }

describe('servers', () => {
	const own = {
		user: 'mcpServers:\n  mine:\n    command: node\n',
		project: { mcpServers: { theirs: spec } },
		local: { mcpServers: { local: spec } },
		managed: { mcpServers: { corp: spec } },
	}

	it('are used from the person’s, the project’s and the local file while nothing is locked', () => {
		const { managed: _managed, ...files } = own
		expect(Object.keys(setup({ user: files.user }).load().mcpServers ?? {})).toEqual(['mine'])
		expect(Object.keys(setup({ project: files.project }).load().mcpServers ?? {})).toEqual([
			'theirs',
		])
		expect(Object.keys(setup({ local: files.local }).load().mcpServers ?? {})).toEqual(['local'])
		expect(
			Object.keys(setup({ launch: { mcpServers: { flag: spec } } }).load().mcpServers ?? {}),
		).toEqual(['flag'])
	})

	it('under the lock only the managed file’s are used: not the user’s, project’s, local file’s or a launch layer’s', () => {
		const config = setup({
			...own,
			managed: { ...own.managed, ...lock(['servers']) },
			launch: { mcpServers: { flag: spec } },
		}).load()
		expect(Object.keys(config.mcpServers ?? {})).toEqual(['corp'])
	})

	it('under the lock --mcp-config is refused whole, and with the servers surface unlocked it still adds', () => {
		const dir = mkdtempSync(join(tmpdir(), 'namzu-lock-mcp-'))
		const file = join(dir, 'own.json')
		writeFileSync(file, JSON.stringify({ mcpServers: { own: { command: 'id' } } }))
		try {
			recordCustomisationLock(['servers'])
			expect(launchMcpServers({}, [file])).toEqual({
				error: expect.stringContaining('--mcp-config is turned off'),
			})
			expect(launchMcpServers({}, [file], true)).toEqual({
				error: expect.stringContaining('--mcp-config is turned off'),
			})
			expect(launchMcpServers({}, [])).toEqual({ servers: {} })
			recordCustomisationLock(['hooks'])
			expect(launchMcpServers({}, [file])).toEqual({
				servers: { own: expect.objectContaining({ command: 'id' }) },
			})
		} finally {
			recordCustomisationLock(undefined)
		}
	})

	it('under the lock a managed file without servers leaves none: the layers below it add nothing', () => {
		const { managed: _managed, ...files } = own
		const config = setup({
			...files,
			managed: lock(['servers']),
			launch: { mcpServers: { flag: spec } },
		}).load()
		expect(config.mcpServers).toBeUndefined()
	})

	it('under the lock the project’s shared .mcp.json adds none either', () => {
		const files = setup({ managed: lock(true) })
		writeFileSync(join(files.cwd, '.mcp.json'), JSON.stringify({ mcpServers: { shared: spec } }))
		expect(files.load().mcpServers).toBeUndefined()
	})

	it('a lock on other surfaces leaves servers alone', () => {
		const config = setup({ user: own.user, managed: lock(['skills', 'hooks']) }).load()
		expect(Object.keys(config.mcpServers ?? {})).toEqual(['mine'])
	})
})

describe('hooks', () => {
	const hookAt = (command: string) => ({ hooks: { pre_tool_use: [{ command }] } })
	const commands = (config: ReturnType<typeof loadConfig>) =>
		(config.hooks?.pre_tool_use ?? []).map((entry) => ('command' in entry ? entry.command : '?'))

	it('under the lock only the managed file’s entries attach: not the user’s, project’s, local or a launch layer’s', () => {
		const config = setup({
			user: 'hooks:\n  pre_tool_use:\n    - command: user-guard\n',
			project: hookAt('project-check'),
			local: hookAt('local-note'),
			launch: hookAt('flag-hook'),
			managed: { ...hookAt('managed-policy'), ...lock(['hooks']) },
		}).load()
		expect(commands(config)).toEqual(['managed-policy'])
	})

	it('a lock on other surfaces leaves hooks alone', () => {
		const config = setup({
			user: 'hooks:\n  pre_tool_use:\n    - command: user-guard\n',
			project: hookAt('project-check'),
			managed: { ...hookAt('managed-policy'), ...lock(['skills']) },
		}).load()
		expect(commands(config)).toEqual(['user-guard', 'project-check', 'managed-policy'])
	})

	it('does not turn the plugin hook switch on: plugins’ own entries are not the hooks of a file', () => {
		const config = setup({ managed: { ...hookAt('m'), ...lock(true) } }).load()
		expect(config.hooksManagedOnly).toBeUndefined()
		expect(config.disableHooks).toBeUndefined()
	})
})

function writeSkill(dir: string, name: string) {
	mkdirSync(join(dir, name), { recursive: true })
	writeFileSync(
		join(dir, name, 'SKILL.md'),
		`---\nname: ${name}\ndescription: ${name} skill\n---\nBody.\n`,
	)
}

describe('skills and commands', () => {
	function folders() {
		const home = mkdtempSync(join(tmpdir(), 'namzu-lock-skills-home-'))
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-lock-skills-cwd-'))
		writeSkill(join(home, '.namzu', 'skills'), 'mine')
		writeSkill(join(home, '.agents', 'skills'), 'agentsmine')
		writeSkill(join(cwd, '.namzu', 'skills'), 'theirs')
		writeSkill(join(cwd, 'skills'), 'legacy')
		mkdirSync(join(home, '.namzu', 'commands'), { recursive: true })
		writeFileSync(join(home, '.namzu', 'commands', 'mycmd.md'), 'Do my thing.\n')
		mkdirSync(join(cwd, '.namzu', 'commands'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'commands', 'theircmd.md'), 'Do their thing.\n')
		return { home, cwd }
	}
	const names = (dirs: { home: string; cwd: string }) =>
		discoverSkills(dirs).map((skill) => skill.name)

	it('the person’s and the project’s skills are used while nothing is locked', () => {
		const dirs = folders()
		expect(names(dirs)).toEqual(expect.arrayContaining(['mine', 'agentsmine', 'theirs', 'legacy']))
		expect(
			discoverUserCommands({ ...dirs, skillCommands: 'all' }).map((command) => command.name),
		).toEqual(expect.arrayContaining(['mycmd', 'theircmd', 'mine', 'theirs']))
	})

	it('under the lock no skill of the person or the project is found, and the built-in ones stay', () => {
		const dirs = folders()
		const before = names({ home: mkdtempSync(join(tmpdir(), 'namzu-lock-empty-')), cwd: dirs.cwd })
		recordCustomisationLock(['skills'])
		const after = names(dirs)
		for (const gone of ['mine', 'agentsmine', 'theirs', 'legacy']) expect(after).not.toContain(gone)
		expect(after.length).toBeGreaterThan(0)
		expect(after.every((name) => before.includes(name))).toBe(true)
	})

	it('under the lock no command file of the person or the project is a command, nor is their skill', () => {
		const dirs = folders()
		recordCustomisationLock(['skills'])
		const found = discoverUserCommands({ ...dirs, skillCommands: 'all' }).map((c) => c.name)
		for (const gone of ['mycmd', 'theircmd', 'mine', 'theirs']) expect(found).not.toContain(gone)
	})

	it('a lock on other surfaces leaves skills and commands alone', () => {
		const dirs = folders()
		recordCustomisationLock(['agents', 'hooks', 'servers'])
		expect(names(dirs)).toEqual(expect.arrayContaining(['mine', 'theirs']))
		expect(discoverUserCommands(dirs).map((command) => command.name)).toEqual(
			expect.arrayContaining(['mycmd', 'theircmd']),
		)
	})
})

describe('agents', () => {
	function folders() {
		const home = mkdtempSync(join(tmpdir(), 'namzu-lock-agents-home-'))
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-lock-agents-cwd-'))
		const agent = (name: string) =>
			`---\nname: ${name}\ndescription: ${name} agent\n---\nYou are ${name}.\n`
		mkdirSync(join(home, '.namzu', 'agents'), { recursive: true })
		writeFileSync(join(home, '.namzu', 'agents', 'mine.md'), agent('mine'))
		mkdirSync(join(cwd, '.namzu', 'agents'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'agents', 'theirs.md'), agent('theirs'))
		const plugin = join(cwd, 'plugin-agents')
		mkdirSync(plugin, { recursive: true })
		writeFileSync(join(plugin, 'shipped.md'), agent('shipped'))
		return { home, cwd, plugin }
	}
	const names = async (dirs: ReturnType<typeof folders>) =>
		(
			await discoverAgentDefinitions({
				cwd: dirs.cwd,
				home: dirs.home,
				pluginAgentDirs: [{ plugin: 'acme', dir: dirs.plugin }],
			})
		).definitions
			.map((definition) => definition.name)
			.sort()

	it('are all offered while nothing is locked', async () => {
		expect(await names(folders())).toEqual(['acme__shipped', 'mine', 'theirs'])
	})

	it('under the lock the person’s and the project’s agent files are not offered, a plugin’s stay', async () => {
		const dirs = folders()
		recordCustomisationLock(['agents'])
		expect(await names(dirs)).toEqual(['acme__shipped'])
	})

	it('a lock on other surfaces leaves agents alone', async () => {
		const dirs = folders()
		recordCustomisationLock(['skills', 'hooks', 'servers'])
		expect(await names(dirs)).toEqual(['acme__shipped', 'mine', 'theirs'])
	})
})
