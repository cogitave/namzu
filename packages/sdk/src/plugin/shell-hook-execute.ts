/**
 * Running a hook command somewhere other than the host.
 *
 * A host that runs an agent's tools inside a sandbox cannot attach hooks that
 * start as children of its own process: the hook would run outside the
 * boundary the tools are held to. `ShellHookOptions.execute` is the seam. With
 * it set, a command hook is handed to the caller's executor as a request, the
 * executor runs it wherever the host keeps its tools, and what comes back
 * becomes the hook's outcome. Nothing on this path starts a process in the host.
 */

import type { ShellHookOutcome } from './shell-hook.js'

/** One command hook, as an executor receives it. */
export interface ShellHookExecRequest {
	/**
	 * The exec form (`args` present): the program. The shell form (`args`
	 * absent): shell text to run with `sh -c`, which is the executor's to run.
	 */
	readonly command: string
	readonly args?: readonly string[]
	/** The JSON object the hook reads on stdin. */
	readonly stdin: string
	/**
	 * The whole environment of the command. It is built from the hook's own
	 * variables and the host's `extraEnv`; the host process's environment is
	 * not in it.
	 */
	readonly env: Readonly<Record<string, string>>
	/** The folder the hook is run for, as the host names it; the executor maps it if its world differs. */
	readonly cwd: string
	/** The hook's deadline. */
	readonly timeoutMs: number
	/** Aborted at the deadline or when the turn is cancelled; the executor must end the command. */
	readonly signal: AbortSignal
}

/** What an executor answers with once the command has ended. */
export interface ShellHookExecResult {
	/** `null` when the command was ended by a signal. */
	readonly exitCode: number | null
	readonly stdout: string
	readonly stderr: string
	/** Set when the executor itself ended the command at the deadline. */
	readonly timedOut?: boolean
}

/**
 * Runs one command hook for a host. A rejection is the hook failing to start
 * (reported as such), never a reason to run it on the host instead.
 */
export type ShellHookExecutor = (request: ShellHookExecRequest) => Promise<ShellHookExecResult>

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error)

/**
 * Run `request` through `execute`, bounded by the request's deadline and the
 * capture cap. The deadline is enforced here too: an executor that ignores the
 * signal still does not hold the hook open past its time.
 */
export function runThroughExecutor(
	execute: ShellHookExecutor,
	request: Omit<ShellHookExecRequest, 'signal'>,
	cap: number,
	signal: AbortSignal | undefined,
	extra: Pick<ShellHookOutcome, 'unsetVariables'>,
): Promise<ShellHookOutcome> {
	return new Promise((resolve) => {
		const controller = new AbortController()
		let settled = false
		const finish = (outcome: ShellHookOutcome): void => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			signal?.removeEventListener('abort', onAbort)
			controller.abort()
			resolve({
				...outcome,
				...(extra.unsetVariables ? { unsetVariables: extra.unsetVariables } : {}),
			})
		}
		const timer = setTimeout(
			() => finish({ exitCode: null, timedOut: true, stdout: '', stderr: '' }),
			request.timeoutMs,
		)
		const onAbort = (): void => controller.abort()
		if (signal?.aborted) controller.abort()
		else signal?.addEventListener('abort', onAbort, { once: true })
		let running: Promise<ShellHookExecResult>
		try {
			running = execute({ ...request, signal: controller.signal })
		} catch (error) {
			finish({
				exitCode: null,
				timedOut: false,
				stdout: '',
				stderr: '',
				spawnError: messageOf(error),
			})
			return
		}
		running.then(
			(result) => {
				const out = typeof result?.stdout === 'string' ? result.stdout : ''
				const err = typeof result?.stderr === 'string' ? result.stderr : ''
				const code = result?.exitCode
				finish({
					exitCode: typeof code === 'number' && Number.isInteger(code) ? code : null,
					timedOut: result?.timedOut === true,
					stdout: out.slice(0, cap),
					stderr: err.slice(0, cap),
					...(out.length > cap ? { stdoutTruncated: true } : {}),
				})
			},
			(error) =>
				finish({
					exitCode: null,
					timedOut: false,
					stdout: '',
					stderr: '',
					spawnError: messageOf(error),
				}),
		)
	})
}
