/**
 * Running the completion gates of a goal.
 *
 * A gate is a command the person wrote in their own settings (or in a project
 * folder they trusted) and that Namzu runs by itself when a round of a goal
 * ends. Because nothing asks first, the rules here are narrow on purpose:
 *
 * - the command is a list of words and is started as that list. There is no
 *   shell, nothing expands, and a list that hands a shell a line to run was
 *   already refused when the settings were read;
 * - it runs only in a folder the person trusted, in the project folder or a
 *   folder inside it. A name that leaves the project, by `..` or by a symbolic
 *   link, is refused before anything starts;
 * - it starts with the environment's credential-shaped variables left out, no
 *   input, its own process group, a time limit and a cap on what is kept of
 *   its output, so a hung or very noisy command cannot hold the round or the
 *   memory;
 * - the operator's deny rules and the dangerous-command floor are asked about
 *   the command as they are for a model's own call, and a gate they refuse is
 *   not run;
 * - inside a sandbox it runs there, through the sandbox's own exec.
 *
 * A gate that failed is not run again until the files change: the kernel's
 * fingerprint of the working tree is kept with each result. A fingerprint that
 * cannot be taken is never a match, so the gate runs.
 */

import { type ChildProcess, spawn } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
	GOAL_GATE_DEFAULT_TIMEOUT_MS,
	GOAL_GATE_MAX_TAIL_CHARS,
	type GoalGateEntry,
	type GoalGateHost,
	type GoalGateResult,
	type GoalGateRunInput,
	SESSION_CHILD_ENV,
	type Sandbox,
	type SandboxProvider,
	goalGateCommandText,
	goalGateTail,
	isCredentialEnvKey,
	isGitProgram,
	parseGoalGateEntry,
	withSafeGitConfig,
} from '@namzu/sdk'

/** What one command did. */
export interface GateRunOutcome {
	/** `null` when it was stopped before it exited, or could not start. */
	readonly exitCode: number | null
	readonly timedOut: boolean
	/** The run was stopped from outside (the turn was cancelled). */
	readonly aborted: boolean
	/** The end of what it printed, bounded and cleaned of control characters. */
	readonly output: string
	/** It could not be started, and why. */
	readonly startError?: string
	readonly durationMs: number
}

export interface GateRunRequest {
	readonly argv: readonly string[]
	/** An absolute folder inside the project; absent runs where the sandbox puts it. */
	readonly cwd?: string
	readonly timeoutMs: number
	readonly signal?: AbortSignal
}

/** Starts one command as a list of words and says how it ended. */
export type GateExec = (request: GateRunRequest) => Promise<GateRunOutcome>

/** The longest all the gates of one look may run, together, in milliseconds (one hour). */
export const GATE_TOTAL_TIMEOUT_MS = 3_600_000

/** The most of a command's output held in memory while it runs, per stream. */
export const GATE_OUTPUT_KEEP_BYTES = 64 * 1024
/** After the command exits or is killed, how long its pipes may stay open before the run is called over. */
export const GATE_DRAIN_MS = 1_000
/** After a kill, how long to wait for the exit before the run is called over anyway. */
export const GATE_KILL_GRACE_MS = 2_000

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?|[@-Z\\-_])/gu
// C0 and C1 controls (a terminal in UTF-8 mode reads U+009B as a control sequence introducer);
// newline and tab stay.
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is removed.
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu
// The marks that reverse or isolate the direction of text, which can make a line read as something it is not.
const DIRECTION = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu

/** Output as text the model and the screen may carry: no terminal escapes or control characters. */
export function cleanGateOutput(text: string): string {
	return text
		.replace(ESCAPES, '')
		.replace(CONTROLS, '')
		.replace(DIRECTION, '')
		.replace(/\r\n?/gu, '\n')
}

/** Keeps the last `limit` bytes of a stream without holding the rest. */
class TailBuffer {
	private chunks: Buffer[] = []
	private size = 0
	total = 0
	constructor(private readonly limit: number) {}
	push(chunk: Buffer): void {
		this.total += chunk.length
		this.chunks.push(chunk)
		this.size += chunk.length
		while (this.size - (this.chunks[0]?.length ?? 0) >= this.limit && this.chunks.length > 1) {
			this.size -= (this.chunks.shift() as Buffer).length
		}
		if (this.size > this.limit * 2) {
			const all = Buffer.concat(this.chunks)
			const kept = all.subarray(all.length - this.limit)
			this.chunks = [kept]
			this.size = kept.length
		}
	}
	text(): string {
		const all = Buffer.concat(this.chunks)
		const kept = all.length > this.limit ? all.subarray(all.length - this.limit) : all
		return kept.toString('utf8')
	}
}

function killTree(child: ChildProcess, platform: NodeJS.Platform): void {
	const pid = child.pid
	if (pid === undefined) return
	try {
		if (platform === 'win32') {
			// The tree, by the system's own tool; no shell is involved.
			spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
				.on('error', () => child.kill('SIGKILL'))
				.unref()
			return
		}
		// The command was started as the leader of its own group; the group goes with it.
		process.kill(-pid, 'SIGKILL')
	} catch {
		try {
			child.kill('SIGKILL')
		} catch {
			// Already gone.
		}
	}
}

/** The environment a gate starts with: the host's, minus credential-shaped names. */
export function gateEnvironment(
	argv: readonly string[],
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const env: Record<string, string> = {}
	for (const [key, value] of Object.entries(source)) {
		if (value === undefined || isCredentialEnvKey(key)) continue
		env[key] = value
	}
	env.NAMZU_GOAL_GATE = '1'
	// A gate runs on a session's behalf, so a person-only command it starts says so (the kernel's marker).
	env[SESSION_CHILD_ENV] = '1'
	return isGitProgram(argv[0] ?? '') ? withSafeGitConfig(env) : env
}

export interface HostGateExecDeps {
	readonly platform?: NodeJS.Platform
	readonly env?: NodeJS.ProcessEnv
	/** Starts the process; the platform's `spawn` unless a test supplies its own. */
	readonly spawn?: typeof spawn
	/** Stops a process and the group it leads; the platform's kill unless a test supplies its own. */
	readonly kill?: (child: ChildProcess) => void
}

/**
 * Runs a gate on this machine. The command is started as a list (`shell` is
 * never set), as the leader of its own process group, with no input.
 */
export function hostGateExec(deps: HostGateExecDeps = {}): GateExec {
	const platform = deps.platform ?? process.platform
	const start = deps.spawn ?? spawn
	const kill = deps.kill ?? ((child: ChildProcess) => killTree(child, platform))
	return (request) =>
		new Promise<GateRunOutcome>((resolveRun) => {
			const began = Date.now()
			const [program, ...args] = request.argv
			const out = new TailBuffer(GATE_OUTPUT_KEEP_BYTES)
			let settled = false
			let timedOut = false
			let aborted = false
			let exitCode: number | null = null
			let exited = false
			let killTimer: ReturnType<typeof setTimeout> | undefined
			let drainTimer: ReturnType<typeof setTimeout> | undefined
			const held: { child?: ChildProcess; timeout?: ReturnType<typeof setTimeout> } = {}

			const finish = (startError?: string): void => {
				if (settled) return
				settled = true
				if (held.timeout) clearTimeout(held.timeout)
				if (killTimer) clearTimeout(killTimer)
				if (drainTimer) clearTimeout(drainTimer)
				request.signal?.removeEventListener('abort', onAbort)
				held.child?.stdout?.destroy()
				held.child?.stderr?.destroy()
				resolveRun({
					exitCode,
					timedOut,
					aborted,
					output: goalGateTail(cleanGateOutput(out.text()), GOAL_GATE_MAX_TAIL_CHARS),
					...(startError !== undefined ? { startError } : {}),
					durationMs: Math.max(0, Date.now() - began),
				})
			}
			const stop = (): void => {
				if (held.child) kill(held.child)
				// A command that ignores the kill, or whose children keep the pipes, does not hold the round.
				killTimer ??= setTimeout(() => finish(), GATE_KILL_GRACE_MS)
			}
			function onAbort(): void {
				aborted = true
				stop()
			}

			if (program === undefined) {
				finish('the command is empty')
				return
			}
			if (request.signal?.aborted) {
				aborted = true
				finish()
				return
			}
			try {
				held.child = start(program, args, {
					cwd: request.cwd,
					env: gateEnvironment(request.argv, deps.env),
					stdio: ['ignore', 'pipe', 'pipe'],
					shell: false,
					detached: platform !== 'win32',
					windowsHide: true,
				})
			} catch (error) {
				finish(error instanceof Error ? error.message : 'the command could not be started')
				return
			}
			const child = held.child
			child.stdout?.on('data', (chunk: Buffer) => out.push(chunk))
			child.stderr?.on('data', (chunk: Buffer) => out.push(chunk))
			child.once('error', (error) => finish(error.message))
			child.once('exit', (code) => {
				exited = true
				exitCode = code
				// The pipes may stay open behind a child that outlived it; give them a moment, then go on.
				drainTimer = setTimeout(() => finish(), GATE_DRAIN_MS)
			})
			child.once('close', (code) => {
				if (!exited) exitCode = code
				finish()
			})
			request.signal?.addEventListener('abort', onAbort, { once: true })
			held.timeout = setTimeout(() => {
				timedOut = true
				stop()
			}, request.timeoutMs)
		})
}

/**
 * Runs a gate in a sandbox, through the sandbox's own exec. A folder inside the
 * project cannot be named there (the sandbox decides where a command starts),
 * so a gate with one is refused before it gets here.
 */
export function sandboxGateExec(
	provider: SandboxProvider,
	workspace: () => string | undefined,
): GateExec {
	return async (request) => {
		const began = Date.now()
		let sandbox: Sandbox | undefined
		try {
			const root = workspace()
			sandbox = await provider.create({
				...(request.signal ? { signal: request.signal } : {}),
				...(root !== undefined ? { workingDirectory: root } : {}),
			})
			const [program, ...args] = request.argv
			const result = await sandbox.exec(program as string, args, {
				timeout: request.timeoutMs,
				...(request.signal ? { signal: request.signal } : {}),
			})
			return {
				exitCode: result.timedOut ? null : result.exitCode,
				timedOut: result.timedOut,
				aborted: request.signal?.aborted === true,
				output: goalGateTail(
					cleanGateOutput(`${result.stdout}${result.stderr ? `\n${result.stderr}` : ''}`),
					GOAL_GATE_MAX_TAIL_CHARS,
				),
				durationMs: result.durationMs,
			}
		} catch (error) {
			return {
				exitCode: null,
				timedOut: false,
				aborted: request.signal?.aborted === true,
				output: '',
				startError:
					error instanceof Error ? error.message : 'the sandbox could not run the command',
				durationMs: Math.max(0, Date.now() - began),
			}
		} finally {
			await sandbox?.destroy().catch(() => undefined)
		}
	}
}

/** A folder a gate may run in, or why not. */
export type GateFolder =
	| { readonly ok: true; readonly path: string }
	| { readonly ok: false; readonly reason: string }

/**
 * The folder a gate runs in: the project folder, or a folder inside it. Both
 * sides are resolved through symbolic links first, so a link that points out of
 * the project is outside it, and the answer is the resolved path the command is
 * started in.
 */
export function resolveGateFolder(root: string, relativeFolder: string | undefined): GateFolder {
	let realRoot: string
	try {
		realRoot = realpathSync(root)
	} catch {
		return { ok: false, reason: 'the project folder cannot be read' }
	}
	if (relativeFolder === undefined) return { ok: true, path: realRoot }
	if (isAbsolute(relativeFolder) || /^[A-Za-z]:|^[\\/]|^~/u.test(relativeFolder)) {
		return { ok: false, reason: `cwd ${relativeFolder} is not inside the project` }
	}
	let real: string
	try {
		real = realpathSync(resolve(realRoot, relativeFolder))
	} catch {
		return { ok: false, reason: `cwd ${relativeFolder} does not exist` }
	}
	const inside = relative(realRoot, real)
	if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
		return { ok: false, reason: `cwd ${relativeFolder} is not inside the project` }
	}
	try {
		if (!statSync(real).isDirectory()) {
			return { ok: false, reason: `cwd ${relativeFolder} is not a folder` }
		}
	} catch {
		return { ok: false, reason: `cwd ${relativeFolder} cannot be read` }
	}
	return { ok: true, path: real }
}

export interface GoalGateHostDeps {
	/** The project folder: the working directory of the session. */
	readonly cwd: () => string
	/** Whether the project folder is trusted, read at each look. */
	readonly trusted: () => boolean
	readonly exec: GateExec
	/** The kernel's fingerprint of the working tree; `null` when it cannot be told. */
	readonly fingerprint: () => Promise<string | null>
	/** Whether gates run in a sandbox, where a folder inside the project cannot be named. */
	readonly sandboxed?: () => boolean
	/** A reason the operator's rules refuse this command, or `undefined`. Asked as for a model's own call. */
	readonly refusal?: (command: string) => string | undefined
	/** The signal of the turn, so a stop reaches a running gate. */
	readonly signal?: (input: GoalGateRunInput) => AbortSignal | undefined
	readonly now?: () => number
}

function refused(entry: GoalGateEntry, reason: string, at: number): GoalGateResult {
	return { name: entry.name, status: 'refused', at, reason }
}

/** The host that runs a goal's gates; see the file's note. */
export function createGoalGateHost(deps: GoalGateHostDeps): GoalGateHost {
	const now = deps.now ?? Date.now
	return {
		async run(input) {
			const { gates } = input
			const at = now()
			if (!deps.trusted()) {
				return gates.entries.map((entry) =>
					refused(
						entry,
						'this folder is not trusted, so Namzu does not run commands in it by itself',
						at,
					),
				)
			}
			const before = await deps.fingerprint().catch(() => null)
			const began = now()
			const results: GoalGateResult[] = []
			const ran: number[] = []
			for (const entry of gates.entries) {
				const prior = gates.results.find((result) => result.name === entry.name)
				// What was found on these very files stands: a pass is not re-earned and a failure
				// is not repeated. A fingerprint that cannot be taken matches nothing.
				if (
					prior !== undefined &&
					prior.status !== 'refused' &&
					prior.fingerprint !== undefined &&
					before !== null &&
					prior.fingerprint === before
				) {
					results.push({ ...prior, notRerun: true })
					continue
				}
				// The goal is read back from disk, where anything that can write the file could have
				// changed a gate since it was checked: a gate is read again before it is run.
				const reread = parseGoalGateEntry(entry)
				if (!reread.ok) {
					results.push(refused(entry, `the stored gate is not valid: ${reread.problem}`, at))
					continue
				}
				const text = goalGateCommandText(entry.command)
				if (deps.sandboxed?.() === true && entry.cwd !== undefined) {
					results.push(
						refused(entry, 'a folder cannot be named for a gate that runs in the sandbox', at),
					)
					continue
				}
				const folder = resolveGateFolder(deps.cwd(), entry.cwd)
				if (!folder.ok) {
					results.push(refused(entry, folder.reason, at))
					continue
				}
				const denial = deps.refusal?.(text)
				if (denial !== undefined) {
					results.push(refused(entry, `the permission rules refuse it: ${denial}`, at))
					continue
				}
				// Gates share one budget, so eight slow ones cannot hold a round for eight hours.
				const remaining = GATE_TOTAL_TIMEOUT_MS - (now() - began)
				if (remaining <= 0) {
					results.push(refused(entry, 'the gates used up the time allowed for one round', now()))
					continue
				}
				const outcome = await deps.exec({
					argv: entry.command,
					...(deps.sandboxed?.() === true ? {} : { cwd: folder.path }),
					timeoutMs: Math.min(entry.timeoutMs ?? GOAL_GATE_DEFAULT_TIMEOUT_MS, remaining),
					...(deps.signal?.(input) ? { signal: deps.signal(input) as AbortSignal } : {}),
				})
				ran.push(results.length)
				if (outcome.startError !== undefined) {
					results.push(refused(entry, `it could not be started: ${outcome.startError}`, now()))
				} else if (outcome.aborted) {
					results.push(refused(entry, 'the round was stopped while it ran', now()))
				} else {
					const status = outcome.timedOut
						? 'timed-out'
						: outcome.exitCode === 0
							? 'passed'
							: 'failed'
					results.push({
						name: entry.name,
						status,
						...(outcome.exitCode !== null ? { exitCode: outcome.exitCode } : {}),
						at: now(),
						durationMs: outcome.durationMs,
						...(status !== 'passed' && outcome.output !== '' ? { tail: outcome.output } : {}),
					})
				}
			}
			if (ran.length > 0) {
				// The files as the gates left them: a build that writes into the tree must not look like
				// a change the next round made.
				const after = await deps.fingerprint().catch(() => null)
				if (after !== null) {
					for (const index of ran) {
						const result = results[index] as GoalGateResult
						if (result.status !== 'refused') results[index] = { ...result, fingerprint: after }
					}
				}
			}
			return results
		},
	}
}
