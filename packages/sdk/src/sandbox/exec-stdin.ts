import type { SandboxExecOptions } from '../types/sandbox/index.js'

/** The most standard input, in UTF-8 bytes, one `exec` may carry. */
export const SANDBOX_EXEC_STDIN_MAX_BYTES = 1024 * 1024

/**
 * `SandboxExecOptions.stdin` was refused: it is not text, it is over
 * {@link SANDBOX_EXEC_STDIN_MAX_BYTES}, or the backend has no guest agent to
 * carry it. Thrown before anything is sent or started.
 */
export class SandboxExecStdinError extends Error {
	constructor(
		message: string,
		readonly reason: 'not-text' | 'too-large' | 'unsupported',
	) {
		super(message)
		this.name = 'SandboxExecStdinError'
	}
}

/**
 * The stdin an agent-backed backend sends, validated: `undefined` when the
 * caller gave none, the text when it is within the bound, a
 * {@link SandboxExecStdinError} otherwise.
 */
export function execStdinOf(
	opts: Pick<SandboxExecOptions, 'stdin'> | undefined,
): string | undefined {
	const stdin = opts?.stdin
	if (stdin === undefined) return undefined
	if (typeof stdin !== 'string') {
		throw new SandboxExecStdinError('exec stdin must be a string.', 'not-text')
	}
	const bytes = Buffer.byteLength(stdin, 'utf8')
	if (bytes > SANDBOX_EXEC_STDIN_MAX_BYTES) {
		throw new SandboxExecStdinError(
			`exec stdin is ${bytes} bytes, over the ${SANDBOX_EXEC_STDIN_MAX_BYTES}-byte limit. Nothing was sent. Stage a larger document with writeFile and redirect it.`,
			'too-large',
		)
	}
	return stdin
}

/** For a backend without a guest agent: refuse a call that carries stdin. */
export function refuseExecStdin(
	opts: Pick<SandboxExecOptions, 'stdin'> | undefined,
	backend: string,
): void {
	if (opts?.stdin === undefined) return
	throw new SandboxExecStdinError(
		`The ${backend} sandbox cannot give a command standard input, so nothing was run. Use an agent-backed sandbox (Firecracker or Kubernetes), or stage the text with writeFile and redirect it.`,
		'unsupported',
	)
}
