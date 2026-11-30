import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { PluginRegistry } from '../../registry/plugin/index.js'
import { SkillRegistry } from '../../skills/registry.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import { appendDirsToPath, resolvePluginBinDirectory } from '../bin-path.js'
import { PluginLifecycleManager } from '../lifecycle.js'

const tmp = () => mkdtempSync(join(tmpdir(), 'namzu-plugin-bin-'))

function make(parent: string, name: string, files: Record<string, string>): string {
	const root = join(parent, name)
	mkdirSync(root, { recursive: true })
	for (const [path, content] of Object.entries(files)) {
		const full = join(root, path)
		mkdirSync(dirname(full), { recursive: true })
		writeFileSync(full, content)
		if (path.startsWith('bin/')) chmodSync(full, 0o755)
	}
	return root
}

const skill = '---\nname: a\ndescription: Does a.\n---\nBody.\n'

function manager(authority: string) {
	return new PluginLifecycleManager({
		pluginRegistry: new PluginRegistry(),
		scopeRoots: { project: authority, user: authority },
		log: NOOP_LOGGER,
		skillRegistry: new SkillRegistry(NOOP_LOGGER),
	})
}

describe('a plugin bin folder on the shell PATH', () => {
	it('is listed only while the plugin is enabled', async () => {
		const parent = tmp()
		const root = make(parent, 'tools', {
			'bin/hello': '#!/bin/sh\necho hi\n',
			'skills/a/SKILL.md': skill,
		})
		const mgr = manager(parent)
		const plugin = await mgr.install(root, 'project')
		expect(mgr.enabledBinDirs()).toEqual([])
		await mgr.enable(plugin.id)
		expect(mgr.enabledBinDirs()).toEqual([join(root, 'bin')])
		await mgr.disable(plugin.id)
		expect(mgr.enabledBinDirs()).toEqual([])
	})

	it('is absent for a plugin with no bin folder', async () => {
		const parent = tmp()
		const root = make(parent, 'plain', { 'skills/a/SKILL.md': skill })
		const mgr = manager(parent)
		await mgr.enable((await mgr.install(root, 'project')).id)
		expect(mgr.enabledBinDirs()).toEqual([])
	})

	it('goes after the existing PATH, so a system command is never shadowed', () => {
		const env = { PATH: '/usr/bin:/bin' }
		appendDirsToPath(env, ['/plugins/a/bin'], 'linux')
		expect(env.PATH).toBe('/usr/bin:/bin:/plugins/a/bin')
		appendDirsToPath(env, ['/usr/bin', '/plugins/a/bin', '/plugins/b/bin'], 'linux')
		expect(env.PATH).toBe('/usr/bin:/bin:/plugins/a/bin:/plugins/b/bin')
	})

	it('leaves an environment with no PATH, or no folders, alone', () => {
		const none: Record<string, string> = {}
		expect(appendDirsToPath(none, ['/x'], 'linux')).toEqual({})
		const env = { PATH: '/bin' }
		expect(appendDirsToPath(env, [], 'linux').PATH).toBe('/bin')
	})

	it('refuses a bin folder that is a link out of the plugin', () => {
		const parent = tmp()
		const outside = make(parent, 'outside', { evil: 'x' })
		const root = make(parent, 'linked', { 'skills/a/SKILL.md': skill })
		symlinkSync(outside, join(root, 'bin'))
		const found = resolvePluginBinDirectory(root)
		expect(found?.dir).toBeUndefined()
		expect(found).toMatchObject({ refused: expect.stringContaining('outside') })
	})

	it('refuses a bin folder holding a link out of the plugin, and keeps one holding a link inside', () => {
		const parent = tmp()
		const root = make(parent, 'sneaky', { 'bin/real': '#!/bin/sh\n', 'skills/a/SKILL.md': skill })
		symlinkSync(join(root, 'bin', 'real'), join(root, 'bin', 'alias'))
		expect(resolvePluginBinDirectory(root)?.dir).toBe(join(root, 'bin'))
		symlinkSync('/usr/bin/id', join(root, 'bin', 'id'))
		const found = resolvePluginBinDirectory(root)
		expect(found?.dir).toBeUndefined()
		expect(found).toMatchObject({ refused: expect.stringContaining('bin/id') })
	})

	it('leaves a refused plugin off the list without failing the others', async () => {
		const parent = tmp()
		const good = make(parent, 'good', { 'bin/ok': '#!/bin/sh\n', 'skills/a/SKILL.md': skill })
		const bad = make(parent, 'bad', { 'skills/a/SKILL.md': skill })
		mkdirSync(join(bad, 'bin'))
		symlinkSync('/usr/bin/id', join(bad, 'bin', 'id'))
		const mgr = manager(parent)
		await mgr.enable((await mgr.install(good, 'project')).id)
		await mgr.enable((await mgr.install(bad, 'project')).id)
		expect(mgr.enabledBinDirs()).toEqual([join(good, 'bin')])
	})
})
