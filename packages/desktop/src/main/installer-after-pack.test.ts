import { EventEmitter } from 'node:events'
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bakedFeedDeclared } from './updater.js'

const {
	stripNodePty,
	writeAppUpdateYml,
	verifyPacked,
	verifyComplete,
	copyToolchainModules,
	resourcesFolder,
	packedExecutable,
} = createRequire(import.meta.url)('../../scripts/installer-after-pack.cjs') as {
	packedExecutable(appOutDir: string, platform: string, productFilename: string): string
	resourcesFolder(appOutDir: string, platform: string, productFilename: string): string
	verifyComplete(
		context: unknown,
		deps?: {
			check?: { checkPackedResources(resources: string): unknown }
			log?: (line: string) => void
		},
	): Promise<{ failures: string[] }>
	verifyPacked(
		context: unknown,
		target: Target,
		deps?: { spawn?: Spawn; host?: Target; log?: (line: string) => void },
	): Promise<{ skipped?: boolean }>
	writeAppUpdateYml(file: string): void
	copyToolchainModules(projectDir: string, appOutDir: string): string
	stripNodePty(dir: string, target: { platform: string; arch: string }): boolean
}
type Target = { platform: string; arch: string }
type Spawn = (program: string, args: string[], options: Record<string, any>) => any
type Smoke = {
	runPackedSmoke(input: Record<string, unknown>): Promise<{
		skipped?: boolean
		reason?: string
		failures: string[]
		report: { version?: string; initialized: boolean; killedAfterInitialize: boolean }
	}>
	probeScript(names: string[]): string
}
const smoke = (await import(
	/* @vite-ignore */ new URL('../../scripts/packed-smoke.mjs', import.meta.url).href
)) as Smoke
const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-after-pack-'))
	roots.push(dir)
	const files = [
		'package.json',
		'lib/index.js',
		'typings/node-pty.d.ts',
		'prebuilds/win32-x64/pty.node',
		'prebuilds/win32-x64/pty.pdb',
		'prebuilds/win32-x64/conpty.node',
		'prebuilds/win32-x64/winpty-agent.exe',
		'prebuilds/win32-x64/conpty/OpenConsole.exe',
		'prebuilds/win32-x64/conpty/OpenConsole.pdb',
		'prebuilds/win32-arm64/pty.node',
		'prebuilds/darwin-arm64/pty.node',
		'build/Release/pty.node',
		'src/win/conpty.cc',
		'deps/winpty/x.cc',
		'third_party/conpty/x.dll',
		'scripts/prebuild.js',
		'binding.gyp',
		'node-addon-api@7.1.1/napi.h',
	]
	for (const file of files) {
		mkdirSync(join(dir, file, '..'), { recursive: true })
		writeFileSync(join(dir, file), '')
	}
	return dir
}
const tree = (dir: string, prefix = ''): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? tree(join(dir, entry.name), `${prefix}${entry.name}/`)
			: [`${prefix}${entry.name}`],
	)

it('keeps the target platform binaries and what loads them, and nothing else', () => {
	const dir = fixture()
	expect(stripNodePty(dir, { platform: 'win32', arch: 'x64' })).toBe(true)
	expect(tree(dir).sort()).toEqual([
		'lib/index.js',
		'package.json',
		'prebuilds/win32-x64/conpty.node',
		'prebuilds/win32-x64/conpty/OpenConsole.exe',
		'prebuilds/win32-x64/pty.node',
		'prebuilds/win32-x64/winpty-agent.exe',
		'typings/node-pty.d.ts',
	])
})

it('fails loudly when the package has no binary for the platform', () => {
	const dir = fixture()
	expect(() => stripNodePty(dir, { platform: 'win32', arch: 'ia32' })).toThrow(/win32-ia32/)
})

it('reports a runtime without the package', () => {
	expect(
		stripNodePty(join(tmpdir(), 'namzu-no-such-node-pty'), { platform: 'win32', arch: 'x64' }),
	).toBe(false)
})

function ymlPath() {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-app-update-'))
	roots.push(dir)
	return join(dir, 'app-update.yml')
}
const BUILT = [
	'provider: generic',
	'url: https://github.com/bahadirarda/namzu/releases/download/desktop-latest/',
	'useMultipleRangeRequest: false',
]

it('keeps the feed electron-builder wrote and sets the cache folder name once', () => {
	const file = ymlPath()
	writeFileSync(file, `${[...BUILT, 'updaterCacheDirName: namzu-desktop-updater'].join('\n')}\n`)
	writeAppUpdateYml(file)
	expect(readFileSync(file, 'utf8')).toBe(
		`${[...BUILT, 'updaterCacheDirName: namzu-updater'].join('\n')}\n`,
	)
})

it('appends the cache folder name when the file has none', () => {
	const file = ymlPath()
	writeFileSync(file, `${BUILT.join('\n')}\n`)
	writeAppUpdateYml(file)
	expect(readFileSync(file, 'utf8')).toBe(
		`${[...BUILT, 'updaterCacheDirName: namzu-updater'].join('\n')}\n`,
	)
})

it('writes a cache-only file when electron-builder wrote none', () => {
	const file = ymlPath()
	writeAppUpdateYml(file)
	expect(readFileSync(file, 'utf8')).toBe('updaterCacheDirName: namzu-updater\n')
	expect(bakedFeedDeclared(readFileSync(file, 'utf8'))).toBe(false)
})

it('keeps the publish block of electron-builder.yml what bakedFeedDeclared reads as a feed', () => {
	const config = readFileSync(join(__dirname, '../../electron-builder.yml'), 'utf8')
	const block = /^publish:\s*\n((?:[ \t]+.*\n?)+)/m.exec(config)?.[1] ?? ''
	expect(block).toMatch(/^\s+provider:\s*generic\s*$/m)
	expect(block).toMatch(
		/^\s+url:\s*https:\/\/github\.com\/bahadirarda\/namzu\/releases\/download\/desktop-latest\/\s*$/m,
	)
	const file = ymlPath()
	writeFileSync(file, `${BUILT.join('\n')}\n`)
	writeAppUpdateYml(file)
	expect(bakedFeedDeclared(readFileSync(file, 'utf8'))).toBe(true)
})

// The packed-engine check: a fake packed tree and a fake spawn stand in for a Windows build machine.
const WIN: Target = { platform: 'win32', arch: 'x64' }
const LINUX: Target = { platform: 'linux', arch: 'x64' }
const VERSION = '1.2.3'

function packedTree() {
	const dir = mkdtempSync(join(tmpdir(), 'namzu-packed-'))
	roots.push(dir)
	const cli = join(dir, 'resources', 'cli')
	for (const file of ['dist/bin.js', 'skills/one.md', 'assets/a.py']) {
		mkdirSync(join(cli, file, '..'), { recursive: true })
		writeFileSync(join(cli, file), '')
	}
	writeFileSync(join(cli, 'package.json'), JSON.stringify({ version: VERSION }))
	writeFileSync(join(dir, 'Namzu.exe'), '')
	const toolchain = join(dir, 'resources', 'toolchain')
	for (const file of [
		'bin/node.cmd',
		'bin/npm.cmd',
		'bin/npx.cmd',
		'npm/bin/npm-cli.js',
		'npm/bin/npx-cli.js',
		'git/cmd/git.exe',
	]) {
		mkdirSync(join(toolchain, file, '..'), { recursive: true })
		writeFileSync(join(toolchain, file), '')
	}
	writeFileSync(join(toolchain, 'npm', 'package.json'), JSON.stringify({ version: '11.21.3' }))
	return { dir, cli, exe: join(dir, 'Namzu.exe'), toolchain }
}

type Mode = {
	version?: 'ok' | 'wrong' | 'crash' | 'hang'
	init?: 'ok' | 'error' | 'exit' | 'silent' | 'stays'
	probe?: 'ok' | 'bad' | 'mute'
	schedule?: 'broken'
	toolchain?: 'ok' | 'wrong'
}
function fakeSpawn(mode: Mode = {}) {
	const calls: {
		program: string
		args: string[]
		options: Record<string, any>
		kill: any
		stdin?: any
	}[] = []
	const spawn: Spawn = (program, args, options) => {
		const child: any = new EventEmitter()
		child.pid = 100 + calls.length
		child.stdout = new EventEmitter()
		child.stderr = new EventEmitter()
		child.kill = vi.fn()
		child.stdin = { on: vi.fn(), write: vi.fn(), end: vi.fn() }
		const call = { program, args, options, kill: child.kill, stdin: child.stdin }
		calls.push(call)
		const close = (code: number) => queueMicrotask(() => child.emit('close', code))
		if (program === 'taskkill') return child
		const line = [program, ...args].join(' ')
		if (line.includes('toolchain') && line.includes('--version')) {
			const name = /(?:node|npm|npx|git)(?=\.(?:cmd|exe))/.exec(line)?.[0]
			const text =
				name === 'node'
					? 'v24.1.0'
					: name === 'git'
						? 'git version 2.56.1.windows.2'
						: mode.toolchain === 'wrong'
							? '1.0.0'
							: '11.21.3'
			queueMicrotask(() => {
				child.stdout.emit('data', `${text}\n`)
				child.emit('close', 0)
			})
		} else if (args.includes('--version')) {
			const m = mode.version ?? 'ok'
			if (m === 'hang') return child
			queueMicrotask(() => {
				child.stdout.emit('data', m === 'wrong' ? 'namzu 9.9.9\n' : `namzu ${VERSION}\n`)
				if (m === 'crash') child.stderr.emit('data', 'Error: Cannot find module x')
				child.emit('close', m === 'crash' ? 1 : 0)
			})
		} else if (args.includes('schedule')) {
			queueMicrotask(() => {
				if (mode.schedule === 'broken') child.stderr.emit('data', 'Cannot load scheduler')
				else child.stdout.emit('data', '{"v":1,"jobs":[]}\n')
				child.emit('close', mode.schedule === 'broken' ? 1 : 0)
			})
		} else if (args.includes('acp')) {
			const m = mode.init ?? 'ok'
			if (m === 'exit') {
				queueMicrotask(() => child.stderr.emit('data', 'boom: no such module'))
				close(1)
			}
			child.stdin.write = vi.fn((line: string) => {
				const id = JSON.parse(line).id
				if (m === 'ok' || m === 'stays' || m === 'error')
					queueMicrotask(() => {
						child.stdout.emit(
							'data',
							`${JSON.stringify(m === 'error' ? { jsonrpc: '2.0', id, error: { code: -1 } } : { jsonrpc: '2.0', id, result: { ok: 1 } })}\n`,
						)
					})
			})
			child.stdin.end = vi.fn(() => {
				if (m !== 'stays') close(0)
			})
		} else if (args.includes('-e')) {
			const m = mode.probe ?? 'ok'
			queueMicrotask(() => {
				if (m !== 'mute')
					child.stdout.emit(
						'data',
						`noise\nNAMZU_SMOKE ${JSON.stringify(m === 'bad' ? [{ name: 'sharp', message: 'no binary for win32-x64' }] : [])}\n`,
					)
				child.emit('close', 0)
			})
		}
		return child
	}
	return { spawn, calls }
}

const run = (
	tree: ReturnType<typeof packedTree>,
	mode: Mode,
	extra: Record<string, unknown> = {},
) => {
	const fake = fakeSpawn(mode)
	return {
		fake,
		result: smoke.runPackedSmoke({
			target: WIN,
			host: WIN,
			exe: tree.exe,
			cliDir: tree.cli,
			natives: ['sharp', 'oxc-parser', '@lydell/node-pty'],
			requiredFiles: ['dist/bin.js', 'skills/'],
			scratchRoot: tmpdir(),
			spawn: fake.spawn,
			baseEnv: { PATH: 'p', NODE_PATH: '/elsewhere', NODE_OPTIONS: '--x', WSL_DISTRO_NAME: 'u' },
			...extra,
		}),
	}
}

describe('the packed engine check', () => {
	it('is skipped, with the reason, when the host is not the target, and starts nothing', async () => {
		const tree = packedTree()
		const { fake, result } = run(tree, {}, { host: LINUX })
		const out = await result
		expect(out.skipped).toBe(true)
		expect(out.reason).toMatch(/linux-x64.*win32-x64/)
		expect(fake.calls).toEqual([])
	})

	it('runs the version, initialize, schedule and native checks with the packed executable as Node', async () => {
		const tree = packedTree()
		const { fake, result } = run(tree, {})
		const out = await result
		expect(out.failures).toEqual([])
		expect(out.report).toMatchObject({
			version: `namzu ${VERSION}`,
			initialized: true,
			killedAfterInitialize: false,
		})
		const bin = join(tree.cli, 'dist', 'bin.js')
		expect(fake.calls.map((c) => c.args.slice(0, 2))).toEqual([
			[bin, '--version'],
			[bin, 'acp'],
			[bin, 'schedule'],
			['--input-type=module', '-e'],
		])
		const homes = new Set<string>()
		for (const call of fake.calls) {
			expect(call.program).toBe(tree.exe)
			expect(call.options.cwd).toBe(tree.cli)
			const env = call.options.env
			expect(env.ELECTRON_RUN_AS_NODE).toBe('1')
			expect(env.NODE_PATH).toBeUndefined()
			expect(env.NODE_OPTIONS).toBeUndefined()
			expect(env.WSL_DISTRO_NAME).toBeUndefined()
			expect(env.NAMZU_HOME).toBe(join(env.HOME, 'namzu'))
			expect(env.HOME.startsWith(join(tmpdir(), 'namzu-packed-smoke-'))).toBe(true)
			homes.add(env.HOME)
		}
		expect(homes.size).toBe(1)
		expect(existsSync([...homes][0])).toBe(false)
		expect(fake.calls[1].args).toEqual([bin, 'acp', '--desktop'])
		expect(fake.calls[1].stdin.write.mock.calls[0][0]).toContain('"method":"initialize"')
		expect(fake.calls[1].stdin.end).toHaveBeenCalled()
		expect(fake.calls[2].args).toEqual([bin, 'schedule', 'list', '--json'])
		const script = fake.calls[3].args[2]
		for (const name of ['sharp', 'oxc-parser', '@lydell/node-pty'])
			expect(script).toContain(`import("${name}")`)
		expect(script).toContain('let a = 1')
		expect(script).toContain('metadata()')
		expect(script).not.toMatch(/\.spawn\(/)
	})

	it('names a wrong version', async () => {
		const { result } = run(packedTree(), { version: 'wrong' })
		expect((await result).failures).toEqual([
			expect.stringMatching(/--version should print 1\.2\.3.*namzu 9\.9\.9/),
		])
	})

	it('names an engine that crashes on start', async () => {
		const { result } = run(packedTree(), { version: 'crash' })
		expect((await result).failures[0]).toMatch(/--version.*exited 1.*Cannot find module x/)
	})

	it('names an initialize that is not answered because the engine exited', async () => {
		const { result } = run(packedTree(), { init: 'exit' })
		expect((await result).failures).toEqual([
			expect.stringMatching(
				/acp --desktop exited \(1\) before it answered initialize: boom: no such module/,
			),
		])
	})

	it('names an initialize that answers with an error', async () => {
		const { result } = run(packedTree(), { init: 'error' })
		expect((await result).failures[0]).toMatch(/answered initialize with .*"error"/)
	})

	it('names a native package that does not work, with its reason', async () => {
		const { result } = run(packedTree(), { probe: 'bad' })
		expect((await result).failures).toEqual([
			'the native package sharp does not work from the packed runtime: no binary for win32-x64',
		])
	})

	it('fails when the probe prints nothing', async () => {
		const { result } = run(packedTree(), { probe: 'mute' })
		expect((await result).failures[0]).toMatch(/probe did not report/)
	})

	it('names a file loaded by path that is not in the packed tree', async () => {
		const tree = packedTree()
		const { result } = run(
			tree,
			{},
			{ requiredFiles: ['dist/bin.js', 'CHANGELOG.md', 'skills/', 'empty/'] },
		)
		mkdirSync(join(tree.cli, 'empty'))
		const out = await result
		expect(out.failures).toEqual([
			'the packed runtime is missing CHANGELOG.md, which the engine loads by path',
			'the packed runtime is missing empty/, which the engine loads by path',
		])
	})

	it('fails without starting anything when the packed program is missing', async () => {
		const tree = packedTree()
		rmSync(tree.exe)
		const { fake, result } = run(tree, {})
		expect((await result).failures).toEqual([expect.stringMatching(/Namzu\.exe does not exist/)])
		expect(fake.calls).toEqual([])
	})

	describe('with a clock', () => {
		it('kills a version check that hangs, by handle and by pid', async () => {
			vi.useFakeTimers()
			try {
				const tree = packedTree()
				const { fake, result } = run(tree, { version: 'hang' }, { platform: 'win32' })
				await vi.advanceTimersByTimeAsync(61_000)
				const out = await result
				expect(out.failures[0]).toMatch(/did not print its version within 60 s/)
				const hung = fake.calls[0]
				expect(hung.kill).toHaveBeenCalled()
				expect(
					fake.calls.some((c) => c.program === 'taskkill' && c.args.includes(String(100))),
				).toBe(true)
			} finally {
				vi.useRealTimers()
			}
		})

		it('kills an engine that never answers initialize', async () => {
			vi.useFakeTimers()
			try {
				const { fake, result } = run(packedTree(), { init: 'silent' })
				await vi.advanceTimersByTimeAsync(61_000)
				const out = await result
				expect(out.failures).toEqual([
					expect.stringMatching(/did not answer initialize within 60 s/),
				])
				expect(fake.calls[1].kill).toHaveBeenCalled()
			} finally {
				vi.useRealTimers()
			}
		})

		it('stops an engine that outlives the end of its input, and says so without failing', async () => {
			vi.useFakeTimers()
			try {
				const { fake, result } = run(packedTree(), { init: 'stays' })
				await vi.advanceTimersByTimeAsync(16_000)
				const out = await result
				expect(out.failures).toEqual([])
				expect(out.report.killedAfterInitialize).toBe(true)
				expect(fake.calls[1].kill).toHaveBeenCalled()
			} finally {
				vi.useRealTimers()
			}
		})
	})
})

describe('the hook around it', () => {
	function context(tree: ReturnType<typeof packedTree>, projectDir: string) {
		return {
			appOutDir: tree.dir,
			packager: { projectDir, appInfo: { productFilename: 'Namzu' } },
		}
	}
	const manifest = JSON.stringify({
		target: 'win32-x64',
		natives: ['sharp'],
		requiredFiles: ['dist/bin.js'],
	})

	it('finds the packed executable of each platform', () => {
		expect(packedExecutable('/o', 'win32', 'Namzu')).toBe(join('/o', 'Namzu.exe'))
		expect(packedExecutable('/o', 'darwin', 'Namzu')).toBe(
			join('/o', 'Namzu.app', 'Contents', 'MacOS', 'Namzu'),
		)
	})

	it('reports a skip on another host and does not fail', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		const log = vi.fn()
		const { spawn, calls } = fakeSpawn()
		const out = await verifyPacked(context(tree, project), WIN, { spawn, host: LINUX, log })
		expect(out.skipped).toBe(true)
		expect(log.mock.calls[0][0]).toMatch(/skipped: .*linux-x64.*win32-x64/)
		expect(calls).toEqual([])
	})

	it('fails the packaging with a plain message naming what is wrong', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		const { spawn } = fakeSpawn({ probe: 'bad' })
		await expect(
			verifyPacked(context(tree, project), WIN, { spawn, host: WIN, log: vi.fn() }),
		).rejects.toThrow(
			/does not work, so it was not produced:\n {2}the native package sharp does not work/,
		)
	})

	it('passes and says what it checked', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		const log = vi.fn()
		const { spawn } = fakeSpawn()
		await verifyPacked(context(tree, project), WIN, { spawn, host: WIN, log })
		expect(log.mock.calls[0][0]).toMatch(
			/passed: --version namzu 1\.2\.3.*1 native packages loaded \(sharp\)/,
		)
	})

	it('fails packaging when the bundled schedule command cannot start', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		const { spawn } = fakeSpawn({ schedule: 'broken' })
		await expect(
			verifyPacked(context(tree, project), WIN, { spawn, host: WIN, log: vi.fn() }),
		).rejects.toThrow(/could not list scheduled tasks: exit 1, Cannot load scheduler/)
	})

	it('runs node, npm, npx and git through the packed shims and names a wrong answer', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		const log = vi.fn()
		const { spawn, calls } = fakeSpawn()
		await verifyPacked(context(tree, project), WIN, { spawn, host: WIN, log })
		expect(log.mock.calls[0][0]).toMatch(
			/toolchain: node v24\.1\.0, npm 11\.21\.3, npx 11\.21\.3, git git version 2\.56/,
		)
		const shim = calls.find((call) => call.args.join(' ').includes('npx.cmd'))
		expect(shim?.program.toLowerCase()).toContain('cmd')
		expect(shim?.options.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
		const wrong = fakeSpawn({ toolchain: 'wrong' })
		await expect(
			verifyPacked(context(tree, project), WIN, { spawn: wrong.spawn, host: WIN, log: vi.fn() }),
		).rejects.toThrow(/npm --version through the packed toolchain exited 0 and printed "1\.0\.0"/)
	})

	it('fails the packaging when the toolchain is not packed', async () => {
		const tree = packedTree()
		rmSync(tree.toolchain, { recursive: true, force: true })
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		writeFileSync(join(project, 'packed-smoke.json'), manifest)
		await expect(
			verifyPacked(context(tree, project), WIN, {
				spawn: fakeSpawn().spawn,
				host: WIN,
				log: vi.fn(),
			}),
		).rejects.toThrow(/the packed toolchain is missing bin/)
	})

	it('fails when the staged folder has no list to check against, on the target host only', async () => {
		const tree = packedTree()
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		roots.push(project)
		await expect(
			verifyPacked(context(tree, project), WIN, { host: WIN, log: vi.fn() }),
		).rejects.toThrow(/no packed-smoke\.json/)
		expect(
			(await verifyPacked(context(tree, project), WIN, { host: LINUX, log: vi.fn() })).skipped,
		).toBe(true)
	})
})

describe('the completeness check in the hook', () => {
	const context = (appOutDir: string, platform = 'win32') => ({
		appOutDir,
		electronPlatformName: platform,
		packager: { projectDir: appOutDir, appInfo: { productFilename: 'Namzu' } },
	})

	it('looks for the resources folder of each platform', () => {
		expect(resourcesFolder('/o', 'win32', 'Namzu')).toBe(join('/o', 'resources'))
		expect(resourcesFolder('/o', 'linux', 'Namzu')).toBe(join('/o', 'resources'))
		expect(resourcesFolder('/o', 'darwin', 'Namzu')).toBe(
			join('/o', 'Namzu.app', 'Contents', 'Resources'),
		)
	})

	it('fails the packaging with every missing thing named, and passes a complete app', async () => {
		const failing = { checkPackedResources: () => ({ failures: ['no zod', 'no ws'], report: {} }) }
		await expect(verifyComplete(context('/o'), { check: failing, log: vi.fn() })).rejects.toThrow(
			/missing something it needs[\s\S]*no zod[\s\S]*no ws/,
		)
		const log = vi.fn()
		const passing = {
			checkPackedResources: (resources: string) => {
				expect(resources).toBe(join('/o', 'resources'))
				return {
					failures: [],
					report: { app: { scanned: 10, packages: 3 }, engine: { scanned: 20 } },
				}
			},
		}
		await verifyComplete(context('/o'), { check: passing, log })
		expect(log.mock.calls[0][0]).toMatch(
			/completeness check passed: .*10 files, 3 packages.*20 files/,
		)
	})

	it('runs the real check on a packed folder and refuses one with no archive', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'namzu-complete-'))
		roots.push(dir)
		mkdirSync(join(dir, 'resources'), { recursive: true })
		await expect(verifyComplete(context(dir))).rejects.toThrow(/app\.asar does not exist/)
		const { writeAsar } = (await import(
			/* @vite-ignore */ new URL('../../scripts/__tests__/asar-fixture.mjs', import.meta.url).href
		)) as { writeAsar(resources: string, files: Record<string, string>): void }
		writeAsar(join(dir, 'resources'), {
			'dist/main/index.js': "import 'zod'\n",
		})
		await expect(verifyComplete(context(dir))).rejects.toThrow(/the package "zod" is not packed/)
	})
})

describe('the pinned npm dependencies', () => {
	it('are copied beside the packed toolchain, nested ones included, and a missing set fails', () => {
		const project = mkdtempSync(join(tmpdir(), 'namzu-project-'))
		const out = mkdtempSync(join(tmpdir(), 'namzu-out-'))
		roots.push(project, out)
		expect(() => copyToolchainModules(project, out)).toThrow(/no npm\/node_modules/)
		for (const file of ['semver/package.json', 'a/node_modules/b/package.json']) {
			const full = join(project, 'extra/toolchain/npm/node_modules', file)
			mkdirSync(join(full, '..'), { recursive: true })
			writeFileSync(full, '{}')
		}
		const to = copyToolchainModules(project, out)
		expect(to).toBe(join(out, 'resources/toolchain/npm/node_modules'))
		expect(tree(to).sort()).toEqual(['a/node_modules/b/package.json', 'semver/package.json'])
	})
})
