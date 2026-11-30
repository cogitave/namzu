import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { turnPluginOn } from '../../__fixtures__/plugin-turned-on.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { discoverUserCommands } from '../../user-commands/store.js'
import { discoverAgentDefinitions } from '../subagents/definitions.js'
import { checkHint, readPluginFileSources, resolvePluginFileDirs } from './files.js'

let root: string
let cwd: string
let home: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-plugin-files-'))
	cwd = join(root, 'project')
	home = join(root, 'home')
	mkdirSync(cwd, { recursive: true })
	mkdirSync(home, { recursive: true })
})

afterEach(() => removeTempDir(root))

function plugin(dir: string, name: string, extra: Record<string, unknown> = {}): string {
	mkdirSync(join(dir, 'commands'), { recursive: true })
	mkdirSync(join(dir, 'agents'), { recursive: true })
	writeFileSync(
		join(dir, 'plugin.json'),
		JSON.stringify({
			name,
			version: '1.0.0',
			description: 'Test plugin',
			commands: ['commands'],
			agents: ['agents'],
			...extra,
		}),
	)
	writeFileSync(
		join(dir, 'commands', 'audit.md'),
		'---\ndescription: Audit it\n---\nAudit $ARGUMENTS',
	)
	writeFileSync(
		join(dir, 'agents', 'checker.md'),
		'---\nname: checker\ndescription: Checks things.\n---\nCHECKER-PROMPT',
	)
	// A folder the repository carries starts off until the person turns it on.
	if (dir.startsWith(cwd)) turnPluginOn(home, dir, name)
	return dir
}

describe('what a plugin contributes as files', () => {
	it('contributes nothing while plugins are off', async () => {
		plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		const found = await readPluginFileSources({ cwd, userRoot: home, config: {} })
		expect(found.commands).toEqual([])
		expect(found.agents).toEqual([])
	})

	it('turns a plugin command file into /<plugin>__<file> and fills its arguments', async () => {
		plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		const [command] = discoverUserCommands({
			home,
			cwd,
			pluginCommandDirs: found.commands,
		})
		expect(command).toMatchObject({
			name: 'ledger__audit',
			source: 'plugin',
			description: 'Audit it',
			template: 'Audit $ARGUMENTS',
		})
	})

	it('lets the project own a command of the same name over a plugin', async () => {
		plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		mkdirSync(join(cwd, '.namzu', 'commands'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'commands', 'ledger__audit.md'), 'project wins')
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		const commands = discoverUserCommands({ home, cwd, pluginCommandDirs: found.commands })
		expect(commands).toHaveLength(1)
		expect(commands[0]).toMatchObject({ source: 'project', template: 'project wins' })
	})

	it('names a plugin agent <plugin>__<name> and keeps the user own agents ahead of it', async () => {
		plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		const discovered = await discoverAgentDefinitions({
			cwd,
			home,
			pluginAgentDirs: found.agents,
		})
		expect(discovered.definitions.map((d) => [d.name, d.source])).toEqual([
			['ledger__checker', 'plugin'],
		])
		expect(discovered.definitions[0]?.prompt).toContain('CHECKER-PROMPT')
	})

	it('keeps a plugin agent file’s plan mode and drops a mode that would ask less', async () => {
		const dir = plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		writeFileSync(
			join(dir, 'agents', 'checker.md'),
			'---\nname: checker\ndescription: Checks things.\npermissionMode: accept-edits\n---\nCHECKER-PROMPT',
		)
		writeFileSync(
			join(dir, 'agents', 'planner.md'),
			'---\nname: planner\ndescription: Plans things.\npermissionMode: plan\n---\nPLANNER-PROMPT',
		)
		mkdirSync(join(home, '.namzu', 'agents'), { recursive: true })
		writeFileSync(
			join(home, '.namzu', 'agents', 'mine.md'),
			'---\nname: mine\ndescription: Mine.\npermissionMode: accept-edits\n---\nMINE',
		)
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		const discovered = await discoverAgentDefinitions({ cwd, home, pluginAgentDirs: found.agents })
		const modes = Object.fromEntries(
			discovered.definitions.map((d) => [d.name, d.permissionMode ?? 'none']),
		)
		expect(modes['ledger__checker']).toBe('none')
		expect(modes['ledger__planner']).toBe('plan')
	})

	it('skips a plugin that is saved as disabled', async () => {
		const dir = plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		const { PluginSettingsStore } = await import('./settings.js')
		const { realpathSync } = await import('node:fs')
		new PluginSettingsStore(home).write({ rootDir: realpathSync(dir), name: 'ledger' }, false)
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		expect(found.commands).toEqual([])
		expect(found.agents).toEqual([])
	})

	it('lets a disabled hand-placed plugin keep its name against an installed one', async () => {
		const dir = plugin(join(cwd, '.namzu', 'plugins', 'ledger'), 'ledger')
		const { PluginSettingsStore } = await import('./settings.js')
		const { realpathSync } = await import('node:fs')
		new PluginSettingsStore(home).write({ rootDir: realpathSync(dir), name: 'ledger' }, false)
		const { installFixture } = await import('../../__fixtures__/installed-plugin.js')
		const { recordLayerPath, setEnabledPlugin } = await import('./enabled-records.js')
		installFixture(home, { id: 'ledger@m' })
		setEnabledPlugin(recordLayerPath('user', { home, cwd }), home, 'ledger@m', true)
		const found = await readPluginFileSources({ cwd, userRoot: home, config: { enabled: true } })
		expect(found.commands).toEqual([])
	})

	it('loads a folder named with --plugin-dir even though plugins are off, from outside the project', async () => {
		const outside = plugin(join(root, 'elsewhere', 'tryout'), 'tryout')
		const found = await readPluginFileSources({
			cwd,
			userRoot: home,
			config: { launchDirs: [outside] },
		})
		expect(found.commands.map((c) => c.plugin)).toEqual(['tryout'])
		expect(found.agents.map((c) => c.plugin)).toEqual(['tryout'])
	})

	it('refuses a declared folder that is a link out of the plugin', () => {
		const dir = plugin(join(root, 'p'), 'p')
		mkdirSync(join(root, 'secret'))
		symlinkSync(join(root, 'secret'), join(dir, 'linked'))
		const resolved = resolvePluginFileDirs('p', dir, ['linked', 'missing'])
		expect(resolved.dirs).toEqual([])
		expect(resolved.problems).toHaveLength(2)
		expect(resolved.problems[0]).toMatch(/outside the plugin folder/)
		expect(resolved.problems[1]).toMatch(/not found/)
		// The line names this command and the folder, never a placeholder.
		for (const problem of resolved.problems) {
			expect(problem).toContain(`namzu plugin validate ${dir}`)
			expect(problem).not.toContain('<')
		}
	})

	it('ends the reason of a plugin command that cannot be used with the line naming the command', () => {
		const dir = plugin(join(root, 'q'), 'q')
		writeFileSync(join(dir, 'commands', 'broken.md'), '---\ndescription: x\nno end\n')
		const broken = discoverUserCommands({
			home,
			cwd,
			pluginCommandDirs: [{ plugin: 'q', dir: join(dir, 'commands') }],
		}).find((c) => c.name === 'q__broken')
		expect(broken?.problem).toContain('namzu plugin validate')
		expect(broken?.problem).not.toContain('<')
		// A project's own command carries no such line.
		mkdirSync(join(cwd, '.namzu', 'commands'), { recursive: true })
		writeFileSync(join(cwd, '.namzu', 'commands', 'own.md'), '---\ndescription: x\nno end\n')
		const own = discoverUserCommands({ home, cwd }).find((c) => c.name === 'own')
		expect(own?.problem).toBeDefined()
		expect(own?.problem).not.toContain('namzu plugin validate')
	})

	it('quotes a folder with a space in the hint', () => {
		expect(checkHint('/a b/c')).toBe('Run `namzu plugin validate "/a b/c"` to see every problem.')
	})

	it("reads a user plugin's commands when the working folder is the Namzu home", async () => {
		plugin(join(home, 'plugins', 'mine'), 'mine')
		const found = await readPluginFileSources({
			cwd: home,
			userRoot: home,
			config: { enabled: true },
		})
		expect(found.commands.length).toBeGreaterThan(0)
	})
})
