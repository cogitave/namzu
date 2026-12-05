import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { desktopInitializeParams } from '../required-extensions.js'
import { type CheckDeps, SELF_CHECK_TIMEOUT_TEXT } from './check.js'
import { checkHostAnswer } from './facts.js'
import { NATIVE_PACKAGE_NAMES, probeScript, readProbeReport } from './native-probe.mjs'
import { type KernelLog, messageOf } from './store.js'

/**
 * The self-check of section 5.2 step 8: the unpacked engine is run once, as the app's own
 * program in node mode, and what it says is compared with what the signed description promised.
 *
 * The child gets a clean environment (a short allow-list, never the person's own variables, so
 * no key or token of theirs reaches code that has not been used yet), a temporary home that is
 * removed afterwards, and a time limit. Nothing here touches the person's data.
 */

/** The fields of a child process this check reads; `spawn` satisfies it. */
export interface CheckedChild {
	stdout: NodeJS.ReadableStream | null
	stderr: NodeJS.ReadableStream | null
	stdin: NodeJS.WritableStream | null
	on(event: 'error', listener: (error: Error) => void): unknown
	on(
		event: 'close',
		listener: (code: number | null, signal?: NodeJS.Signals | null) => void,
	): unknown
	on(event: 'exit', listener: (code: number | null) => void): unknown
	kill(signal?: NodeJS.Signals): unknown
}

export type SpawnChild = (
	program: string,
	args: string[],
	options: {
		cwd: string
		env: NodeJS.ProcessEnv
		stdio: ['pipe', 'pipe', 'pipe']
		windowsHide: true
	},
) => CheckedChild

export interface SelfCheckDeps {
	/** The program that runs the engine: the app's own executable, used as node. */
	program: string
	/** The app's environment; only a short list of names is taken from it. */
	env: NodeJS.ProcessEnv
	/** The methods `initialize` must list. */
	requiredExtensions: readonly string[]
	/** Runs `run` once after `ms`, unless the returned function is called first. */
	after: (ms: number, run: () => void) => () => void
	/** The most one step may take. */
	stepTimeoutMs?: number
	spawn?: SpawnChild
	/** Makes the temporary home and returns its path. */
	makeHome?: () => Promise<string>
	removeHome?: (path: string) => Promise<void>
	/** The version of the app, told to the host at initialize. */
	clientVersion?: string
	/**
	 * The native packages the probe imports but does not put through their operation. Defaults to
	 * sharp on Linux under Electron: its bundled glib and the glib Electron links collide on the
	 * first image it decodes and the process ends with SIGSEGV (see `defaultImportOnly`).
	 */
	importOnly?: readonly string[]
	/** The most the native-parts probe may take; defaults to the step time. */
	probeTimeoutMs?: number
	/** Told once when the temporary home could not be removed; nothing else is logged here. */
	log?: KernelLog
}

/**
 * On Linux, Electron links the system glib/gobject into its process, and sharp's own libvips brings
 * a second glib. The first decode of an image (a PNG read back with `sharp(png).metadata()`, or any
 * raw output) then calls the wrong g_object_unref from a worker thread and the process ends with
 * SIGSEGV, every time on a machine where the two differ. Importing sharp still works there, so the
 * check keeps the import and leaves out the operation. Desktop ships for Windows, where there is no
 * such clash and the operation stays.
 */
export function defaultImportOnly(
	platform: NodeJS.Platform = process.platform,
	electron: string | undefined = process.versions.electron,
): readonly string[] {
	return platform === 'linux' && electron !== undefined ? ['sharp'] : []
}

/** How a child that ended is told in a log: its exit code, or the signal that ended it. */
export function endedWith(code: number | null, signal?: NodeJS.Signals | null): string {
	if (code !== null) return `code ${code}`
	return signal ? `signal ${signal}` : 'no code'
}

/** Names the engine needs to start at all; everything else is left out. */
const KEEP = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'LANG']

const DEFAULT_STEP_MS = 90_000
const MAX_VERSION_OUTPUT = 64 * 1024
const MAX_INITIALIZE_FRAME = 4 * 1024 * 1024

/** The clean environment: a short allow-list, a home that is not the person's, node mode. */
export function cleanEnvironment(source: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {}
	for (const name of KEEP) if (source[name] !== undefined) env[name] = source[name]
	const temp = join(home, 'tmp')
	return {
		...env,
		HOME: home,
		USERPROFILE: home,
		APPDATA: join(home, 'appdata'),
		LOCALAPPDATA: join(home, 'localappdata'),
		XDG_CONFIG_HOME: join(home, '.config'),
		XDG_DATA_HOME: join(home, '.local', 'share'),
		XDG_CACHE_HOME: join(home, '.cache'),
		TMPDIR: temp,
		TEMP: temp,
		TMP: temp,
		NAMZU_HOME: join(home, 'namzu'),
		CI: 'true',
		ELECTRON_RUN_AS_NODE: '1',
	}
}

const INITIALIZE = (clientVersion: string) =>
	`${JSON.stringify({
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: desktopInitializeParams(clientVersion),
	})}\n`

type Outcome<T> = { ok: true; value: T } | { ok: false; problem: string }

/**
 * Runs one child until it answers, ends, or the time is up; always stops the child, and answers
 * only once the child has really exited, so the caller may remove the folder the child wrote in.
 */
function runStep<T>(
	deps: SelfCheckDeps,
	spawnChild: SpawnChild,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string },
	label: string,
	onData: (
		chunk: string,
		stream: 'stdout' | 'stderr',
		finish: (value: T) => void,
	) => string | undefined,
	onClose: (code: number | null, stderr: string, signal?: NodeJS.Signals | null) => Outcome<T>,
): Promise<Outcome<T>> {
	return new Promise((resolve) => {
		let settled = false
		let stderr = ''
		let child: CheckedChild | undefined
		// True once the child is known to be gone: it exited, it never started, or it could not be stopped.
		let gone = false
		let outcome: Outcome<T> | undefined
		const cancel = deps.after(deps.stepTimeoutMs ?? DEFAULT_STEP_MS, () =>
			settle({ ok: false, problem: `${label} ${SELF_CHECK_TIMEOUT_TEXT}` }),
		)
		const answer = (): void => {
			if (outcome && gone) resolve(outcome)
		}
		const exited = (): void => {
			gone = true
			answer()
		}
		function settle(result: Outcome<T>): void {
			if (settled) return
			settled = true
			cancel()
			outcome = result
			if (!child) gone = true
			try {
				child?.kill('SIGKILL')
			} catch {
				// already gone
				gone = true
			}
			answer()
		}
		try {
			child = spawnChild(deps.program, args, {
				cwd: options.cwd,
				env: options.env,
				stdio: ['pipe', 'pipe', 'pipe'],
				windowsHide: true,
			})
		} catch (error) {
			settle({ ok: false, problem: `${label} could not start (${messageOf(error)})` })
			return
		}
		const fail = (problem: string) => settle({ ok: false, problem })
		child.on('error', (error) => {
			// An error means the child never started (or cannot be reached): nothing is left to wait for.
			fail(`${label} could not start (${messageOf(error)})`)
			exited()
		})
		child.on('exit', exited)
		child.on('close', (code, signal) => {
			settle(onClose(code, stderr, signal))
			exited()
		})
		const running = child
		running.stderr?.on('data', (chunk: Buffer | string) => {
			stderr = (stderr + String(chunk)).slice(-2000)
		})
		running.stdout?.on('data', (chunk: Buffer | string) => {
			const problem = onData(String(chunk), 'stdout', (value) => settle({ ok: true, value }))
			if (problem) fail(problem)
		})
		running.stdin?.on?.('error', () => undefined)
		if (options.stdin !== undefined) running.stdin?.write(options.stdin)
		else running.stdin?.end()
	})
}

/**
 * Loads the engine folder's native parts (the same packages, and the same one cheap operation each,
 * as the installer's packed check) with the app's own program in node mode, from inside the folder.
 * Says what failed in words for a log, or undefined when all loaded or the folder carries none.
 */
async function probeNatives(
	deps: SelfCheckDeps,
	spawnChild: SpawnChild,
	folder: string,
	options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<string | undefined> {
	const names = NATIVE_PACKAGE_NAMES.filter((name) =>
		existsSync(join(folder, 'node_modules', ...name.split('/'), 'package.json')),
	)
	if (names.length === 0) return undefined
	let output = ''
	const result = await runStep<string>(
		{ ...deps, stepTimeoutMs: deps.probeTimeoutMs ?? deps.stepTimeoutMs },
		spawnChild,
		['--input-type=module', '-e', probeScript(names, deps.importOnly ?? defaultImportOnly())],
		options,
		'the native parts check',
		(chunk, stream) => {
			if (stream !== 'stdout') return undefined
			output = (output + chunk).slice(-MAX_VERSION_OUTPUT)
			return undefined
		},
		(code, stderr, signal) => {
			const failures = readProbeReport(output)
			if (!failures)
				return {
					ok: false,
					problem: `the native parts check did not report (${endedWith(code, signal)})${stderr.trim() ? ` (${stderr.trim().slice(-200)})` : ''}`,
				}
			return failures.length === 0
				? { ok: true, value: '' }
				: {
						ok: false,
						problem: failures
							.map((bad) => `the native package ${bad.name} does not load (${bad.message})`)
							.join('; '),
					}
		},
	)
	return result.ok ? undefined : result.problem
}

export type ProbeResult =
	| { ok: true; versionOutput: string; initialize: unknown }
	| { ok: false; problem: string }

/**
 * Runs an engine twice, as the self-check does (`--version`, then the `initialize` exchange of
 * `acp --desktop`), in a clean environment with a temporary home. Says what it saw, or what went
 * wrong in words for a log. Compares nothing.
 */
export function createProbe(
	deps: SelfCheckDeps,
): (entry: string, folder?: string) => Promise<ProbeResult> {
	const spawnChild: SpawnChild =
		deps.spawn ?? ((program, args, options) => spawn(program, args, options))
	const makeHome =
		deps.makeHome ??
		(async () => {
			const home = await mkdtemp(join(tmpdir(), 'namzu-engine-check-'))
			await mkdir(join(home, 'project'), { recursive: true })
			await mkdir(join(home, 'tmp'), { recursive: true })
			// The command line refuses to start when NAMZU_HOME names a folder that is not there.
			await mkdir(join(home, 'namzu'), { recursive: true })
			return home
		})
	// The child has exited by now, but on Windows its files can stay locked for a moment (EBUSY,
	// EPERM) and a late write can leave a folder non-empty (ENOTEMPTY); `rm` retries those itself.
	const removeHome =
		deps.removeHome ??
		((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
	return async (entry, folder) => {
		let home: string
		try {
			home = await makeHome()
		} catch (error) {
			return { ok: false, problem: `could not make a temporary folder (${messageOf(error)})` }
		}
		try {
			const cwd = join(home, 'project')
			const env = cleanEnvironment(deps.env, home)

			let output = ''
			const version = await runStep<string>(
				deps,
				spawnChild,
				[entry, '--version'],
				{ cwd, env },
				'--version',
				(chunk, stream) => {
					if (stream !== 'stdout') return undefined
					output += chunk
					return output.length > MAX_VERSION_OUTPUT ? '--version printed too much' : undefined
				},
				(code, stderr, signal) =>
					code === 0
						? { ok: true, value: output }
						: {
								ok: false,
								problem: `--version ended with ${endedWith(code, signal)}${stderr.trim() ? ` (${stderr.trim().slice(-200)})` : ''}`,
							},
			)
			if (!version.ok) return version

			let buffer = ''
			const initialize = await runStep<unknown>(
				deps,
				spawnChild,
				[entry, 'acp', '--desktop'],
				{ cwd, env, stdin: INITIALIZE(deps.clientVersion ?? '0.0.0') },
				'initialize',
				(chunk, _stream, finish) => {
					buffer += chunk
					for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
						const line = buffer.slice(0, at)
						buffer = buffer.slice(at + 1)
						let message: { id?: unknown; result?: unknown; error?: unknown }
						try {
							message = JSON.parse(line)
						} catch {
							continue
						}
						if (message && message.id === 1) {
							if (message.error || message.result === undefined) return 'initialize was refused'
							finish(message.result)
							return undefined
						}
					}
					return buffer.length > MAX_INITIALIZE_FRAME
						? 'initialize answered with too much'
						: undefined
				},
				(code, stderr, signal) => ({
					ok: false,
					problem: `acp --desktop ended (${endedWith(code, signal)}) before answering initialize${stderr.trim() ? ` (${stderr.trim().slice(-200)})` : ''}`,
				}),
			)
			if (!initialize.ok) return initialize
			if (folder) {
				const natives = await probeNatives(deps, spawnChild, folder, { cwd: folder, env })
				if (natives) return { ok: false, problem: natives }
			}
			return { ok: true, versionOutput: version.value, initialize: initialize.value }
		} catch (error) {
			return { ok: false, problem: messageOf(error) }
		} finally {
			await removeHome(home).catch((error: unknown) => {
				deps.log?.('self-check-home-left', { message: messageOf(error) })
			})
		}
	}
}

/** The self-check as the check wants it: a problem in words, or undefined when it passed. */
export function createSelfCheck(deps: SelfCheckDeps): CheckDeps['selfCheck'] {
	const probe = createProbe(deps)
	return async ({ folder, entry, expected }) => {
		const seen = await probe(entry, folder)
		if (!seen.ok) return seen.problem
		return checkHostAnswer({
			expected,
			versionOutput: seen.versionOutput,
			initialize: seen.initialize,
			requiredExtensions: deps.requiredExtensions,
		})
	}
}
