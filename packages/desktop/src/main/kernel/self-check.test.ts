import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { REQUIRED_EXTENSIONS } from '../required-extensions.js'
import { expectedOf } from './kernel-test-support.js'
import {
	type CheckedChild,
	type SpawnChild,
	cleanEnvironment,
	createProbe,
	createSelfCheck,
	defaultImportOnly,
	endedWith,
} from './self-check.js'

const folders: string[] = []
afterEach(async () => {
	await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

const expected = expectedOf('52.0.0', '62.14.0')
const INIT_OK = {
	protocolVersion: 1,
	agentInfo: { name: 'namzu' },
	extensions: [...REQUIRED_EXTENSIONS],
	kernel: { engine: '62.14.0', dataEpoch: 1, commandLine: '52.0.0', desktopContract: 1 },
}

/** The program a real child runs: answers like an engine, as far as `mode` says. */
function stubSource(mode: string): string {
	return `
const MODE = ${JSON.stringify(mode)}
const INIT = ${JSON.stringify(INIT_OK)}
if (process.argv[2] === '--version') {
	console.log(MODE === 'wrong-version' ? '51.9.9' : '52.0.0')
	process.exit(MODE === 'version-fails' ? 4 : 0)
}
if (MODE === 'dies') process.exit(5)
if (MODE === 'writes-after-initialize') {
	// Keeps filling its own home after it has answered, until it is killed.
	const fs = require('node:fs')
	const path = require('node:path')
	const dir = path.join(process.env.NAMZU_HOME, 'late')
	fs.mkdirSync(dir, { recursive: true })
	let n = 0
	setInterval(() => { for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(dir, 'f' + n++), 'x') }, 1)
}
let buffer = ''
process.stdin.on('data', (chunk) => {
	buffer += chunk
	for (let at = buffer.indexOf('\\n'); at >= 0; at = buffer.indexOf('\\n')) {
		const message = JSON.parse(buffer.slice(0, at))
		buffer = buffer.slice(at + 1)
		if (message.method !== 'initialize') continue
		const result = MODE === 'no-extensions' ? { ...INIT, extensions: [] } : INIT
		process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n')
	}
})
process.stdin.on('end', () => process.exit(0))
`
}

async function stubEngine(mode: string): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), 'namzu-selfcheck-test-'))
	folders.push(folder)
	await mkdir(join(folder, 'dist'))
	const entry = join(folder, 'dist', 'bin.js')
	await writeFile(entry, stubSource(mode))
	return entry
}

/** Timers that only fire when the test says so. */
function manualTimers() {
	const pending = new Set<() => void>()
	let arm: () => void = () => undefined
	const armed = new Promise<void>((resolve) => {
		arm = resolve
	})
	return {
		/** Settles once a timer has been set. */
		armed,
		after: (_ms: number, run: () => void) => {
			pending.add(run)
			arm()
			return () => pending.delete(run)
		},
		fireAll: () => {
			for (const run of [...pending]) run()
		},
		count: () => pending.size,
	}
}

function realCheck(
	timers = manualTimers(),
	extra: Partial<Parameters<typeof createSelfCheck>[0]> = {},
) {
	return createSelfCheck({
		program: process.execPath,
		env: { PATH: process.env.PATH, SECRET_TOKEN: 'must-not-reach-the-engine' },
		requiredExtensions: REQUIRED_EXTENSIONS,
		after: timers.after,
		...extra,
	})
}

describe('the self-check with a real child process', () => {
	it('passes an engine that answers --version and initialize as promised', async () => {
		const entry = await stubEngine('ok')
		expect(await realCheck()({ folder: '', entry, expected })).toBeUndefined()
	})

	it('names the problem when --version disagrees, fails, or initialize lacks a method', async () => {
		const check = realCheck()
		const wrong = await stubEngine('wrong-version')
		expect(await check({ folder: '', entry: wrong, expected })).toMatch(/--version says/)
		const failing = await stubEngine('version-fails')
		expect(await check({ folder: '', entry: failing, expected })).toMatch(
			/--version ended with code 4/,
		)
		const missing = await stubEngine('no-extensions')
		expect(await check({ folder: '', entry: missing, expected })).toMatch(/lacks the method/)
		const dies = await stubEngine('dies')
		expect(await check({ folder: '', entry: dies, expected })).toMatch(
			/ended \(code 5\) before answering initialize/,
		)
	})

	it('names the problem when the engine file is not there', async () => {
		expect(
			await realCheck()({
				folder: '',
				entry: join(tmpdir(), 'no-such-engine', 'bin.js'),
				expected,
			}),
		).toMatch(/ended with code|could not start/)
	})
})

/** Puts a package of the given source under the engine folder's node_modules. */
async function addPackage(entry: string, name: string, source: string): Promise<string> {
	const folder = dirname(dirname(entry))
	const dir = join(folder, 'node_modules', name)
	await mkdir(dir, { recursive: true })
	await writeFile(
		join(dir, 'package.json'),
		JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.js' }),
	)
	await writeFile(join(dir, 'index.js'), source)
	return folder
}

describe('the native parts check of a newly installed engine', () => {
	it('passes an engine whose native packages load and work', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(
			entry,
			'oxc-parser',
			'export const parseSync = () => ({ errors: [] })',
		)
		await addPackage(entry, 'node-pty', 'export const spawn = () => undefined')
		expect(await realCheck()({ folder, entry, expected })).toBeUndefined()
	})

	it('names the package when its native part does not load', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(
			entry,
			'sharp',
			"throw new Error('The specified module could not be found: sharp-win32-x64.node')",
		)
		const problem = await realCheck()({ folder, entry, expected })
		expect(problem).toMatch(/native package sharp does not load/)
		expect(problem).toMatch(/sharp-win32-x64\.node/)
	})

	it('names a package that loads but does not work', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(
			entry,
			'oxc-parser',
			"export const parseSync = () => ({ errors: [{ message: 'bad' }] })",
		)
		expect(await realCheck()({ folder, entry, expected })).toMatch(
			/native package oxc-parser does not load/,
		)
	})

	it('does nothing for an engine folder that carries no native packages', async () => {
		const entry = await stubEngine('ok')
		expect(await realCheck()({ folder: dirname(dirname(entry)), entry, expected })).toBeUndefined()
	})

	it('reports a probe that ends without reporting, without blaming the engine for being slow', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(entry, 'sharp', 'process.exit(3)')
		expect(await realCheck()({ folder, entry, expected })).toMatch(
			/native parts check did not report \(code 3\)/,
		)
	})

	it('names the signal that ended a probe that was killed, not just that it had no code', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(entry, 'sharp', "process.kill(process.pid, 'SIGKILL')")
		const problem = await realCheck()({ folder, entry, expected })
		expect(problem).toMatch(/native parts check did not report \(signal SIGKILL\)/)
		expect(problem).not.toMatch(/no code/)
	})

	it('leaves a package out of its operation when told to import it only', async () => {
		const entry = await stubEngine('ok')
		const folder = await addPackage(
			entry,
			'sharp',
			"export default () => { throw new Error('the operation ran') }",
		)
		expect(await realCheck()({ folder, entry, expected })).toMatch(
			/native package sharp does not load \(the operation ran\)/,
		)
		expect(
			await realCheck(undefined, { importOnly: ['sharp'] })({ folder, entry, expected }),
		).toBeUndefined()
	})
})

describe('what the native parts check puts through an operation', () => {
	it('imports sharp without its operation on Linux under Electron only', () => {
		expect(defaultImportOnly('linux', '44.9.1')).toEqual(['sharp'])
		expect(defaultImportOnly('linux', undefined)).toEqual([])
		expect(defaultImportOnly('win32', '44.9.1')).toEqual([])
		expect(defaultImportOnly('darwin', '44.9.1')).toEqual([])
	})

	it('tells a code, a signal, or neither', () => {
		expect(endedWith(3, null)).toBe('code 3')
		expect(endedWith(0, 'SIGTERM')).toBe('code 0')
		expect(endedWith(null, 'SIGSEGV')).toBe('signal SIGSEGV')
		expect(endedWith(null, null)).toBe('no code')
		expect(endedWith(null)).toBe('no code')
	})
})

/** A child that never answers, with a record of how it was started and stopped. */
function silentChild() {
	const child = Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		stdin: new PassThrough(),
		killed: [] as (string | undefined)[],
		kill(signal?: string) {
			child.killed.push(signal)
			// A killed process exits; the check waits for that.
			setImmediate(() => child.emit('exit', null))
			return true
		},
	})
	return child as typeof child & CheckedChild
}

describe('the self-check environment and time limit', () => {
	it('runs in a clean environment with a temporary home that is removed afterwards', async () => {
		const seen: { env: NodeJS.ProcessEnv; cwd: string; args: string[] }[] = []
		const timers = manualTimers()
		let home = ''
		const check = createSelfCheck({
			program: 'engine-host',
			env: {
				PATH: '/bin',
				SECRET_TOKEN: 'x',
				OPENAI_API_KEY: 'y',
				HOME: '/home/person',
				USERPROFILE: 'C:/Users/person',
			},
			requiredExtensions: REQUIRED_EXTENSIONS,
			after: timers.after,
			makeHome: async () => {
				home = await mkdtemp(join(tmpdir(), 'namzu-selfcheck-home-'))
				folders.push(home)
				await mkdir(join(home, 'project'))
				return home
			},
			spawn: ((_program, args, options) => {
				seen.push({ env: options.env, cwd: options.cwd, args })
				const child = silentChild()
				queueMicrotask(() => {
					if (args[1] === '--version') {
						child.stdout.write('52.0.0\n')
						child.emit('close', 0)
					} else
						child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: INIT_OK })}\n`)
				})
				return child
			}) as SpawnChild,
		})
		expect(await check({ folder: '', entry: '/engine/dist/bin.js', expected })).toBeUndefined()
		expect(seen).toHaveLength(2)
		for (const call of seen) {
			expect(call.env.SECRET_TOKEN).toBeUndefined()
			expect(call.env.OPENAI_API_KEY).toBeUndefined()
			expect(call.env.PATH).toBe('/bin')
			expect(call.env.HOME).toBe(home)
			expect(call.env.USERPROFILE).toBe(home)
			expect(call.env.ELECTRON_RUN_AS_NODE).toBe('1')
			expect(call.cwd).toBe(join(home, 'project'))
		}
		expect(seen[1]?.args).toEqual(['/engine/dist/bin.js', 'acp', '--desktop'])
		// The temporary home is gone, and no timer is left running.
		await expect(stat(home)).rejects.toThrow()
		expect(timers.count()).toBe(0)
	})

	it('stops a child that does not answer in time, and says which step', async () => {
		const timers = manualTimers()
		const children: ReturnType<typeof silentChild>[] = []
		const check = createSelfCheck({
			program: 'engine-host',
			env: {},
			requiredExtensions: REQUIRED_EXTENSIONS,
			after: timers.after,
			makeHome: async () => {
				const home = await mkdtemp(join(tmpdir(), 'namzu-selfcheck-home-'))
				folders.push(home)
				return home
			},
			spawn: (() => {
				const child = silentChild()
				children.push(child)
				return child
			}) as SpawnChild,
		})
		const running = check({ folder: '', entry: '/engine/dist/bin.js', expected })
		// Wait until the first step has started, then let its time run out.
		await timers.armed
		timers.fireAll()
		expect(await running).toBe('--version did not answer in time')
		expect(children).toHaveLength(1)
		expect(children[0]?.killed).toEqual(['SIGKILL'])
	})

	it('reports a program that cannot be started', async () => {
		const check = createSelfCheck({
			program: 'engine-host',
			env: {},
			requiredExtensions: REQUIRED_EXTENSIONS,
			after: manualTimers().after,
			makeHome: async () => {
				const home = await mkdtemp(join(tmpdir(), 'namzu-selfcheck-home-'))
				folders.push(home)
				return home
			},
			spawn: (() => {
				throw new Error('spawn denied')
			}) as SpawnChild,
		})
		expect(await check({ folder: '', entry: '/engine/dist/bin.js', expected })).toBe(
			'--version could not start (spawn denied)',
		)
	})

	it('keeps only a short allow-list of the caller’s environment', () => {
		const env = cleanEnvironment(
			{
				PATH: '/bin',
				SystemRoot: 'C:\\Windows',
				LANG: 'en',
				ANTHROPIC_API_KEY: 'k',
				USERNAME: 'person',
			},
			'/tmp/h',
		)
		expect(Object.keys(env).sort()).toEqual(
			[
				'APPDATA',
				'CI',
				'ELECTRON_RUN_AS_NODE',
				'HOME',
				'LANG',
				'LOCALAPPDATA',
				'NAMZU_HOME',
				'PATH',
				'SystemRoot',
				'TEMP',
				'TMP',
				'TMPDIR',
				'USERPROFILE',
				'XDG_CACHE_HOME',
				'XDG_CONFIG_HOME',
				'XDG_DATA_HOME',
			].sort(),
		)
	})
})

/** Runs the real `spawn`, and remembers the home each child was given. */
function recordingSpawn(homes: string[]): SpawnChild {
	return (program, args, options) => {
		const home = options.env.NAMZU_HOME
		if (home && !homes.includes(home)) homes.push(home)
		return spawn(program, args, options)
	}
}

it('leaves no temporary home behind after a real run', async () => {
	const homes: string[] = []
	const entry = await stubEngine('ok')
	expect(
		await realCheck(manualTimers(), { spawn: recordingSpawn(homes) })({
			folder: '',
			entry,
			expected,
		}),
	).toBeUndefined()
	expect(homes).toHaveLength(1)
	// Only the home this run made is looked at: the shared temp folder may hold the homes of other
	// test files running at the same time.
	expect(existsSync(dirname(homes[0] ?? ''))).toBe(false)
	// A real child process starts and stops here: on a loaded machine that alone can take past the
	// default 5 s, with nothing wrong. A real hang still fails, just later.
}, 30_000)

it('removes the home only after a killed engine has exited, even when it keeps writing', async () => {
	const homes: string[] = []
	const entry = await stubEngine('writes-after-initialize')
	const check = realCheck(manualTimers(), { spawn: recordingSpawn(homes) })
	expect(await check({ folder: '', entry, expected })).toBeUndefined()
	expect(homes).toHaveLength(1)
	expect(existsSync(dirname(homes[0] ?? ''))).toBe(false)
}, 30_000)

it('answers a step only when its killed child has exited', async () => {
	const order: string[] = []
	const spawnFake: SpawnChild = (_program, args) => {
		const stdout = new PassThrough()
		const child = Object.assign(new EventEmitter(), {
			stdout,
			stderr: new PassThrough(),
			stdin: new PassThrough(),
			kill: () => {
				order.push('kill')
				setImmediate(() => {
					order.push('exit')
					;(child as unknown as EventEmitter).emit('exit', null)
				})
			},
		}) as unknown as CheckedChild
		setImmediate(() => {
			if (args.includes('--version')) {
				stdout.write('52.0.0\n')
				;(child as unknown as EventEmitter).emit('close', 0)
			} else stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: INIT_OK })}\n`)
		})
		return child
	}
	const probe = createProbe({
		program: 'node',
		env: {},
		requiredExtensions: REQUIRED_EXTENSIONS,
		after: () => () => undefined,
		spawn: spawnFake,
		removeHome: async () => {
			order.push('remove')
		},
	})
	expect(await probe('/x/bin.js')).toMatchObject({ ok: true })
	expect(order).toEqual(['kill', 'exit', 'kill', 'exit', 'remove'])
})

it('says once, through the log, when the home cannot be removed', async () => {
	const seen: string[] = []
	const entry = await stubEngine('ok')
	const probe = createProbe({
		program: process.execPath,
		env: { PATH: process.env.PATH },
		requiredExtensions: REQUIRED_EXTENSIONS,
		after: manualTimers().after,
		removeHome: async () => {
			throw new Error('ENOTEMPTY')
		},
		log: (event) => seen.push(event),
	})
	expect(await probe(entry)).toMatchObject({ ok: true })
	expect(seen).toEqual(['self-check-home-left'])
}, 30_000)

describe('the temporary home of the self-check', () => {
	it('holds the folder NAMZU_HOME names, because the command line refuses to start without it', async () => {
		const seen: { home: string; present: boolean; cwdPresent: boolean }[] = []
		const spawn: SpawnChild = (_program, args, options) => {
			const home = options.env.NAMZU_HOME ?? ''
			seen.push({ home, present: existsSync(home), cwdPresent: existsSync(options.cwd) })
			const stdout = new PassThrough()
			const child = Object.assign(new EventEmitter(), {
				stdout,
				stderr: new PassThrough(),
				stdin: new PassThrough(),
				// A killed process exits; the check waits for that.
				kill: () => {
					setImmediate(() => (child as unknown as EventEmitter).emit('exit', null))
				},
			}) as unknown as CheckedChild
			setImmediate(() => {
				if (args.includes('--version')) {
					stdout.write('52.0.0\n')
					child.on('close', () => undefined)
					;(child as unknown as EventEmitter).emit('close', 0)
				} else stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: INIT_OK })}\n`)
			})
			return child
		}
		const check = createSelfCheck({
			program: 'node',
			env: {},
			requiredExtensions: REQUIRED_EXTENSIONS,
			after: () => () => undefined,
			spawn,
		})
		expect(await check({ folder: '', entry: '/x/bin.js', expected })).toBeUndefined()
		expect(seen).toHaveLength(2)
		for (const entry of seen) expect(entry).toMatchObject({ present: true, cwdPresent: true })
		// And it is gone afterwards.
		expect(existsSync(seen[0]?.home ?? '')).toBe(false)
	})
})

const realCli = join(dirname(fileURLToPath(import.meta.url)), '../../../../cli/dist/bin.js')

describe('the self-check against the real command line', () => {
	// The command line of this repository, built by `pnpm -r build`: the stub engines above never
	// read NAMZU_HOME, so only this one notices a home the check forgot to make.
	it.skipIf(!existsSync(realCli))(
		'starts, prints a version and answers initialize in the temporary home',
		async () => {
			const probe = createProbe({
				program: process.execPath,
				env: { PATH: process.env.PATH },
				requiredExtensions: REQUIRED_EXTENSIONS,
				after: manualTimers().after,
				stepTimeoutMs: 60_000,
			})
			const seen = await probe(realCli)
			expect(seen).toMatchObject({ ok: true })
			if (seen.ok) expect(seen.versionOutput.trim()).toMatch(/^\d+\.\d+\.\d+/u)
		},
		60_000,
	)
})
