import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
	applyToolchain,
	createToolchain,
	findOnPath,
	nodeIsNewEnough,
	parseNodeVersion,
	pathKey,
	planToolchain,
	toolchainLayout,
} from './bundled-toolchain.js'

const layout = toolchainLayout('/app/resources')
const files =
	(...present: string[]) =>
	(path: string) =>
		present.includes(path)
const sys = (...folders: string[]) => folders.join(delimiter)

describe('node versions', () => {
	it('reads what node --version prints', () => {
		expect(parseNodeVersion('v22.13.1\n')).toEqual({ major: 22, minor: 13 })
		expect(parseNodeVersion('nonsense')).toBeUndefined()
	})

	it('trusts a machine Node only from the engine line on', () => {
		expect(nodeIsNewEnough('v22.13.0')).toBe(true)
		expect(nodeIsNewEnough('v24.1.0')).toBe(true)
		expect(nodeIsNewEnough('v22.12.9')).toBe(false)
		expect(nodeIsNewEnough('v18.20.0')).toBe(false)
		expect(nodeIsNewEnough('')).toBe(false)
	})
})

describe('finding programs', () => {
	it('walks PATH in order and skips empty entries', () => {
		const found = findOnPath(['git'], `${delimiter}/a${delimiter}/b`, files('/b/git', '/a/git'))
		expect(found).toBe(join('/a', 'git'))
		expect(findOnPath(['git'], undefined, () => true)).toBeUndefined()
	})

	it('names PATH the way Windows spelled it', () => {
		expect(pathKey({ Path: 'x' }, 'win32')).toBe('Path')
		expect(pathKey({}, 'win32')).toBe('Path')
		expect(pathKey({ Path: 'x' }, 'linux')).toBe('PATH')
	})
})

describe('planToolchain', () => {
	const base = { platform: 'linux' as const, layout, alwaysBundledNode: false }

	it('uses the machine Node when it is new enough, and only appends the shims', () => {
		const plan = planToolchain({
			...base,
			env: { PATH: sys('/usr/bin') },
			isFile: files(join('/usr/bin', 'node'), join('/usr/bin', 'git')),
			versionOf: () => 'v22.14.0',
		})
		expect(plan).toEqual({ node: 'system', git: 'system', prepend: [], append: [layout.bin] })
	})

	it('puts the shims first when the setting asks for the app Node', () => {
		const plan = planToolchain({
			...base,
			alwaysBundledNode: true,
			env: { PATH: sys('/usr/bin') },
			isFile: files(join('/usr/bin', 'node')),
			versionOf: () => 'v24.0.0',
		})
		expect(plan.node).toBe('bundled')
		expect(plan.prepend).toEqual([layout.bin])
	})

	it('uses the app Node when the machine has none, or an old one', () => {
		const none = planToolchain({ ...base, env: { PATH: '/usr/bin' }, isFile: () => false })
		expect(none.node).toBe('bundled')
		const old = planToolchain({
			...base,
			env: { PATH: '/usr/bin' },
			isFile: files(join('/usr/bin', 'node')),
			versionOf: () => 'v18.0.0',
		})
		expect(old.node).toBe('bundled')
	})

	it('falls back to the bundled Git on Windows only when no git is on PATH', () => {
		const win = { ...base, platform: 'win32' as const }
		const gitExe = join(layout.gitBin, 'git.exe')
		const without = planToolchain({ ...win, env: { Path: 'C:\\x' }, isFile: files(gitExe) })
		expect(without.git).toBe('bundled')
		expect(without.append).toContain(layout.gitBin)
		const withGit = planToolchain({
			...win,
			env: { Path: '/g' },
			isFile: files(gitExe, join('/g', 'git.exe')),
		})
		expect(withGit.git).toBe('system')
		expect(withGit.append).not.toContain(layout.gitBin)
	})

	it('reports a missing git elsewhere, and bundles none', () => {
		const plan = planToolchain({ ...base, env: { PATH: '/usr/bin' }, isFile: () => false })
		expect(plan.git).toBe('missing')
		expect(plan.append).not.toContain(layout.gitBin)
	})

	it('changes nothing for an app with no toolchain', () => {
		const plan = planToolchain({
			...base,
			layout: undefined,
			env: { PATH: '/x' },
			isFile: () => false,
		})
		expect(plan).toEqual({ node: 'system', git: 'missing', prepend: [], append: [] })
	})
})

describe('applyToolchain', () => {
	it('edits the PATH key the environment already has, and says what the engine should do', () => {
		const env = applyToolchain(
			{ Path: sys('C:\\a') },
			{ node: 'bundled', git: 'bundled', prepend: ['P'], append: ['A'] },
			layout,
			'win32',
		)
		expect(env.Path).toBe(sys('P', 'C:\\a', 'A'))
		expect(env.PATH).toBeUndefined()
		expect(env.NAMZU_TOOLCHAIN_DIR).toBe(layout.root)
		expect(env.NAMZU_TOOLCHAIN_NODE).toBe('bundled')
	})

	it('leaves the environment alone without a toolchain', () => {
		const env = { PATH: 'x' }
		expect(
			applyToolchain(
				env,
				{ node: 'system', git: 'missing', prepend: [], append: [] },
				undefined,
				'linux',
			),
		).toBe(env)
	})
})

describe('createToolchain', () => {
	it('plans at each start, so a changed setting applies at the next one', () => {
		let always = false
		const toolchain = createToolchain({
			platform: 'linux',
			resourcesPath: '/app/resources',
			isPackaged: true,
			alwaysBundledNode: () => always,
			exists: () => true,
			plan: (input) => ({
				node: input.alwaysBundledNode ? 'bundled' : 'system',
				git: 'system',
				prepend: [],
				append: [],
			}),
		})
		expect(toolchain.env({ PATH: '/x' }).NAMZU_TOOLCHAIN_NODE).toBe('system')
		always = true
		expect(toolchain.env({ PATH: '/x' }).NAMZU_TOOLCHAIN_NODE).toBe('bundled')
		expect(toolchain.lastPlan()?.node).toBe('bundled')
	})

	it('does not read the setting when the app carries no toolchain', () => {
		// The app builds its commands while its module loads, before the settings store exists: the read
		// then throws (a temporal dead zone) and the main process dies before any window opens.
		const refuse = () => {
			throw new Error('the setting was read')
		}
		for (const options of [
			{ isPackaged: false, exists: () => true },
			{ isPackaged: true, exists: () => false },
		]) {
			const toolchain = createToolchain({
				platform: 'linux',
				resourcesPath: '/app/resources',
				alwaysBundledNode: refuse,
				...options,
			})
			expect(() => toolchain.env({ PATH: '/x' })).not.toThrow()
		}
	})

	it('is inert for an unpackaged app or a build without the folder', () => {
		for (const options of [
			{ isPackaged: false, exists: () => true },
			{ isPackaged: true, exists: () => false },
		]) {
			const toolchain = createToolchain({
				platform: 'linux',
				resourcesPath: '/app/resources',
				alwaysBundledNode: () => false,
				...options,
			})
			const env = { PATH: '/x' }
			expect(toolchain.env(env)).toEqual(env)
		}
	})
})
