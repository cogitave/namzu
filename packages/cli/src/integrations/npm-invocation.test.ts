import { spawnSync } from 'node:child_process'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import { migrateInstall } from '../commands/update-migrate.js'
import { runNpmUpdate } from '../commands/update.js'
import * as npmInvocation from './npm-invocation.js'
import { runSetupCommand } from './providers/setup.js'

const roots: string[] = []
afterEach(() => {
	vi.restoreAllMocks()
	for (const root of roots) removeTempDir(root)
	roots.length = 0
})

function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'namzu npm & %PATH% !-'))
	roots.push(root)
	const npmCli = join(root, 'node_modules', 'npm', 'bin', 'npm-cli.js')
	mkdirSync(dirname(npmCli), { recursive: true })
	writeFileSync(npmCli, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))')
	return { root, npmCli, nodeExecutable: join(root, 'node.exe') }
}

describe('npm invocation on native Windows', () => {
	it('runs bundled npm as JavaScript with literal paths and arguments', () => {
		const { root, nodeExecutable, npmCli } = fixture()
		const args = ['install', '--prefix', join(root, 'a&b%PATH%!'), '@namzu/cli@1.2.3']
		const invocation = npmInvocation.resolveNpmInvocation('npm.cmd', args, 'win32', nodeExecutable)
		expect(invocation.executable).toBe(nodeExecutable)
		expect(invocation.args[0]).toBe(npmCli)
		// Execute only the synthetic script with the real host Node. A shell
		// would expand or split these arguments on one of the supported systems.
		const child = spawnSync(process.execPath, [...invocation.args], {
			encoding: 'utf8',
			shell: false,
		})
		expect(child.status).toBe(0)
		expect(JSON.parse(child.stdout)).toEqual(args)
	})

	it('reports an unavailable bundle instead of interpreting an ambient npm wrapper', () => {
		const { root } = fixture()
		expect(() =>
			npmInvocation.resolveNpmInvocation(
				'npm',
				['--version'],
				'win32',
				join(root, 'missing', 'node.exe'),
			),
		).toThrow(/npm’s JavaScript entry point is unavailable.*Repair that Node installation/)
	})

	it('keeps pnpm and unrelated Windows commands on their original argv path', () => {
		const args = ['--version']
		expect(npmInvocation.resolveNpmInvocation('pnpm', args, 'win32', 'unused')).toEqual({
			executable: 'pnpm',
			args,
		})
		expect(npmInvocation.resolveNpmInvocation('claude', args, 'win32', 'unused')).toEqual({
			executable: 'claude',
			args,
		})
	})

	it('routes setup installation through the resolver and retains its output', async () => {
		const { root, npmCli } = fixture()
		const args = ['install', '--global', '@anthropic-ai/claude-code']
		const resolve = vi.spyOn(npmInvocation, 'resolveNpmInvocation').mockReturnValue({
			executable: process.execPath,
			args: [npmCli, ...args],
		})
		const result = await runSetupCommand('npm', args, {
			cwd: root,
			signal: new AbortController().signal,
			timeoutMs: 3000,
		})
		expect(resolve).toHaveBeenCalledWith('npm', args)
		expect(result.code).toBe(0)
		expect(JSON.parse(result.output)).toEqual(args)
	})

	it('routes upgrade through the same resolver without changing its exact prefix', async () => {
		const { root, npmCli } = fixture()
		const args = ['install', '--global', '--prefix', root, '@namzu/cli@1.2.3']
		const resolve = vi.spyOn(npmInvocation, 'resolveNpmInvocation').mockReturnValue({
			executable: process.execPath,
			args: [npmCli, ...args],
		})
		let output = ''
		const code = await runNpmUpdate({
			executable: 'npm.cmd',
			args,
			prefix: root,
			onOutput: (text) => {
				output += text
			},
		})
		expect(resolve).toHaveBeenCalledWith('npm.cmd', args)
		expect(code).toBe(0)
		expect(JSON.parse(output)).toEqual(args)
	})
})

describe.skipIf(process.platform === 'win32')('package manager invocation on Linux', () => {
	function linuxFixture() {
		const { root } = fixture()
		const windows = join(root, 'windows drive')
		const linux = join(root, 'linux')
		const bin = join(root, 'node', 'bin')
		const node = join(bin, 'node')
		const mountInfo = () =>
			`42 1 0:42 / ${windows.replaceAll(' ', '\\040')} rw - 9p C:\\134 rw,aname=drvfs;path=C:\\`
		for (const dir of [windows, linux, bin]) mkdirSync(dir, { recursive: true })
		return { root, windows, linux, bin, node, mountInfo }
	}

	it.each(['npm', 'pnpm'])(
		'skips an earlier Windows-mount %s and Windows shim targets',
		(manager) => {
			const { windows, linux, bin, node, mountInfo } = linuxFixture()
			const args = ['--version']
			const local = join(linux, manager)
			writeFileSync(join(windows, manager), '#!/bin/sh\nexit 98\n', { mode: 0o755 })
			writeFileSync(local, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
			const shim = join(bin, 'manager.CMD')
			writeFileSync(shim, '#!/bin/sh\nexit 99\n', { mode: 0o755 })
			symlinkSync(shim, join(bin, manager))
			expect(
				npmInvocation.resolveNpmInvocation(
					manager,
					args,
					'linux',
					node,
					[windows, linux].join(delimiter),
					mountInfo,
				),
			).toEqual({ executable: local, args })
		},
	)

	it('prefers npm next to the running Node, then its bundled JavaScript entry point', () => {
		const { linux, bin, node, mountInfo } = linuxFixture()
		const args = ['--version']
		const npm = join(bin, 'npm')
		const npmCli = join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')
		mkdirSync(dirname(npmCli), { recursive: true })
		symlinkSync(process.execPath, node)
		writeFileSync(npmCli, '')
		writeFileSync(join(linux, 'npm'), '', { mode: 0o755 })
		const resolve = () =>
			npmInvocation.resolveNpmInvocation('npm', args, 'linux', node, linux, mountInfo)
		expect(resolve()).toEqual({ executable: node, args: [npmCli, ...args] })
		writeFileSync(npm, '', { mode: 0o755 })
		expect(resolve()).toEqual({ executable: npm, args })
	})

	it('refuses migration with only Windows npm and leaves the old installation and launcher intact', async () => {
		const { root, windows, linux, node, mountInfo } = linuxFixture()
		const originalResolve = npmInvocation.resolveNpmInvocation
		vi.spyOn(npmInvocation, 'resolveNpmInvocation').mockImplementation((executable, args) =>
			originalResolve(executable, args, 'linux', node, linux, mountInfo),
		)
		const windowsNpm = join(windows, 'npm')
		const marker = join(root, 'windows-npm-ran')
		writeFileSync(windowsNpm, `#!/bin/sh\nprintf ran > "${marker}"\nexit 98\n`, { mode: 0o755 })
		symlinkSync(windowsNpm, join(linux, 'npm'))
		const oldDir = join(root, 'old')
		const oldRoot = join(oldDir, 'node_modules', '@namzu', 'cli')
		const home = join(root, 'home')
		const launcher = join(root, 'namzu')
		mkdirSync(join(oldRoot, 'dist'), { recursive: true })
		const oldEntry = join(oldRoot, 'dist', 'bin.js')
		writeFileSync(oldEntry, 'old copy')
		const launcherScript = `#!/bin/sh\nexec node "${oldEntry}" "$@"\n`
		writeFileSync(launcher, launcherScript)
		const error = vi.fn()
		const installedVersion = vi.fn()
		const status = await migrateInstall({
			ctx: { config: {}, formatter: { name: 'text', error, print: vi.fn(), info: vi.fn() } },
			install: { kind: 'wrapper', root: oldRoot, wrapperDir: oldDir, spec: 'local' },
			release: {
				version: '2.0.0',
				integrity: 'sha512-AAAA',
				tarball: 'https://registry.npmjs.org/@namzu/cli/-/cli-2.0.0.tgz',
			},
			yes: true,
			deps: {
				currentVersion: '1.0.0',
				platform: 'linux',
				home,
				launcherPath: launcher,
				fetchTarball: async (_release, file) => writeFileSync(file, 'verified tarball fixture'),
				runNpm: runNpmUpdate,
				installedVersion,
				smokeTest: vi.fn(),
			},
		})
		expect(status).toBe(1)
		expect(error).toHaveBeenCalledWith({
			message:
				'No Linux npm was found next to this Node or on PATH; Windows npm cannot install into a Linux folder',
		})
		expect(installedVersion).not.toHaveBeenCalled()
		expect(existsSync(marker)).toBe(false)
		expect(existsSync(join(home, 'lib'))).toBe(false)
		expect(readFileSync(oldEntry, 'utf8')).toBe('old copy')
		expect(readFileSync(launcher, 'utf8')).toBe(launcherScript)
	})
})
