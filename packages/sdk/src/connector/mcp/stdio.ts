import { type ChildProcess, spawn } from 'node:child_process'
import {
	MCP_STDIO_MAX_PENDING_LINE_CHARS,
	MCP_STDIO_STDERR_LOG_CHARS,
} from '../../constants/mcp/index.js'
import { SESSION_CHILD_ENV } from '../../process/session-child.js'
import type {
	MCPJsonRpcMessage,
	MCPStdioTransportConfig,
	MCPTransport,
	MCPTransportSendOptions,
} from '../../types/connector/index.js'
import { SCOPE_ATTRIBUTE } from '../../utils/log/types.js'
import { type Logger, resolveLogger } from '../../utils/logger.js'
import {
	WINDOWS_CORE_ENV_KEYS,
	applyEnvironmentOverrides,
	pickEnvironmentEntries,
	readEnvironmentEntry,
	setEnvironmentEntry,
} from '../../utils/process-environment.js'
import { resolveStdioProgram } from './stdio-program.js'

/**
 * How long a child gets to honour SIGTERM before SIGKILL. Two seconds is
 * long enough for a server flushing a response and short enough that a
 * shutdown does not read as a hang.
 */
const TERMINATE_GRACE_MS = 2_000

/**
 * The variables a child needs in order to be a working process at all.
 *
 * This spawn used to pass `{ ...process.env, ...config.env }`, so a connected
 * server received every credential the host happened to hold — measured at 119
 * variables on a developer machine, including a planted secret the server had
 * no reason to see. A server that needs one token was handed all of them, and
 * nothing in the config said so.
 *
 * The list below is process plumbing, not secrets: where to find executables,
 * where the home and temp directories are, what the locale is. Dropping any of
 * it does not harden anything and does break servers — a child with no `PATH`
 * cannot resolve its own interpreter.
 *
 * Anything else a server needs is now named: `env` gives it a literal value,
 * and `inheritEnv` names a parent variable to pass through. Naming is the
 * point — a grant that has to be written down is a grant somebody can review.
 *
 * Windows spellings are matched case-insensitively, because its environment is
 * case-insensitive and a lookup for `Path` against a key stored as `PATH` would
 * silently drop it — which would present as "the server does not start on
 * Windows" rather than as anything to do with this list.
 */
const BASE_ENV_KEYS: readonly string[] = [
	// Everywhere.
	'PATH',
	'LANG',
	'LC_ALL',
	'LC_CTYPE',
	'TZ',
	// POSIX.
	'HOME',
	'SHELL',
	'TMPDIR',
	'USER',
	'LOGNAME',
	// Windows. `SystemRoot`, `ComSpec` and `WINDIR` are load-bearing: without
	// them a child cannot resolve system DLLs or the command interpreter.
	...WINDOWS_CORE_ENV_KEYS,
]

/**
 * What the child is handed: plumbing, then the named inheritances, then the
 * literal values.
 *
 * Later wins, and the order is the precedence an operator would guess: a
 * literal `env` entry overrides an inherited one, and both override the base.
 * Exported for the tests, which assert on the ENV rather than on the spawn —
 * a test that only checked the config was accepted would have passed against
 * the version this replaces.
 */
export function buildChildEnv(
	config: Pick<MCPStdioTransportConfig, 'env' | 'inheritEnv'>,
	source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
	const env = pickEnvironmentEntries(BASE_ENV_KEYS, source)
	for (const name of config.inheritEnv ?? []) {
		const found = readEnvironmentEntry(source, name)
		// A named variable the parent does not hold is simply absent. Refusing
		// the spawn would turn an optional credential into a startup failure,
		// and inventing an empty string would tell the server it has one.
		if (found) setEnvironmentEntry(env, found[0], found[1])
	}
	applyEnvironmentOverrides(env, config.env)
	// Last, so a configured value cannot take it back: a tool server is started by the session.
	setEnvironmentEntry(env, SESSION_CHILD_ENV, '1')
	return env
}

export class StdioTransport implements MCPTransport {
	private process: ChildProcess | null = null
	private messageHandlers: Array<(message: MCPJsonRpcMessage) => void> = []
	private closeHandlers: Array<() => void> = []
	private errorHandlers: Array<(error: Error) => void> = []
	private connected = false
	/** The response channel ended for this process generation. */
	private retired = false
	/** Prevents a late event from an old child retiring its replacement. */
	private generation = 0
	/** True between kill and the process's own `close` event. */
	private exitPending = false
	private buffer = ''
	/**
	 * True once the pending line has been refused for length. Everything up
	 * to the next newline is then dropped, so one over-long line costs one
	 * report and no memory rather than one report per read.
	 */
	private discardingOverlongLine = false
	private log: Logger

	constructor(
		private readonly config: MCPStdioTransportConfig,
		log?: Logger,
	) {
		this.log = resolveLogger(log).child({ [SCOPE_ATTRIBUTE]: 'connector/mcp/stdio' })
	}

	async connect(): Promise<void> {
		if (this.connected) return
		// A protocol channel can end while its process stays alive. Reconnect
		// must reap that old owner before publishing a new generation; otherwise
		// both children remain live and teardown owns only the newest one.
		if (this.process) await this.close()
		const generation = ++this.generation
		this.retired = false
		this.resetLineBuffer()

		// `npx` and `node` run on the app's own tools when the app declares them (stdio-program.ts).
		const program = resolveStdioProgram(this.config.command, this.config.args ?? [])
		const child = spawn(program.command, program.args, {
			env: { ...buildChildEnv(this.config), ...program.env },
			cwd: this.config.cwd,
			stdio: ['pipe', 'pipe', 'pipe'],
		})
		this.process = child

		child.stdout?.on('data', (chunk: Buffer) => {
			if (generation !== this.generation || this.retired) return
			this.buffer += chunk.toString('utf-8')
			this.processBuffer()
		})
		child.stdout?.once('end', () => this.retire(generation, 'close'))
		child.stdout?.once('close', () => this.retire(generation, 'close'))
		child.stdout?.once('error', (err) => this.retire(generation, 'error', err))

		child.stderr?.on('data', (chunk: Buffer) => {
			// One record per read, so the read's text is bounded here: a server
			// that floods its error stream otherwise puts the whole of it on
			// the terminal, a read at a time. The length travels beside the
			// head so the record says how much it is not showing.
			const text = chunk.toString('utf-8').trim()
			this.log.warn('MCP server stderr', {
				'namzu.mcp.stderr': text.slice(0, MCP_STDIO_STDERR_LOG_CHARS),
				'namzu.mcp.stderr_chars': text.length,
			})
		})

		child.stdin?.once('close', () => this.retire(generation, 'close'))
		child.stdin?.once('error', (err) => this.retire(generation, 'error', err))

		child.on('close', (code) => {
			if (this.process === child) this.process = null
			this.exitPending = false
			this.log.info('MCP server process exited', { 'namzu.mcp.exit_code': code })
			this.retire(generation, 'close')
		})

		child.on('error', (err) => this.retire(generation, 'error', err))

		this.connected = true
		this.log.info('StdioTransport connected', {
			'namzu.mcp.command': this.config.command,
			'namzu.mcp.args': (this.config.args ?? []).join(' '),
		})
	}

	async close(): Promise<void> {
		if (!this.process) {
			// Nothing was spawned, or the exit already ran. No `close` event is
			// coming, so this is the only chance to drop what `connect()`
			// registered — and without it a retry after a failed spawn stacks a
			// second set of handlers on the first.
			if (!this.exitPending) this.clearHandlers()
			return
		}
		this.connected = false
		this.exitPending = true
		const child = this.process
		this.process = null
		this.resetLineBuffer()

		// Resolve when the child is actually gone, not when the signal was
		// sent. `kill()` returns as soon as the signal is delivered, so an
		// awaited `close()` meant only "SIGTERM is on its way" — a caller that
		// closed and then deleted the child's working directory raced the exit
		// and saw EBUSY. A close that does not mean closed makes every
		// teardown after it a guess.
		//
		// A spawn that never produced a process emits `error` and no `exit`,
		// so both settle this, and two timers make a hang impossible: the
		// first escalates to SIGKILL for a child ignoring SIGTERM, the second
		// gives up waiting. Neither holds the event loop open.
		if (child.pid === undefined) {
			this.exitPending = false
			return
		}
		await new Promise<void>((resolve) => {
			let settled = false
			const finish = (): void => {
				if (settled) return
				settled = true
				clearTimeout(escalate)
				clearTimeout(giveUp)
				resolve()
			}
			child.once('close', finish)
			child.once('error', finish)
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGTERM')
			}
			const escalate = setTimeout(() => child.kill('SIGKILL'), TERMINATE_GRACE_MS)
			const giveUp = setTimeout(finish, TERMINATE_GRACE_MS * 2)
			escalate.unref?.()
			giveUp.unref?.()
		})
		this.exitPending = false
		// The active generation's terminal stream/process event owns handler
		// retirement. A reconnect can register its handlers before `connect()`
		// reaps an already-retired child, so `close()` must not clear them here.
	}

	/**
	 * Drop every registered handler.
	 *
	 * `onMessage`/`onClose`/`onError` append, and `MCPClient.connect()` calls
	 * all three every time — and is reachable again after `disconnect()`. So
	 * without this each reconnect duplicated the set, and after n cycles one
	 * inbound message dispatched to n handlers, n-1 of them closures over dead
	 * sessions that kept their old client state alive.
	 */
	private clearHandlers(): void {
		this.messageHandlers = []
		this.closeHandlers = []
		this.errorHandlers = []
	}

	/**
	 * Drop the framing state of a protocol session that ended or is being
	 * replaced. Keeping either half across generations would let a refused
	 * line swallow the first bytes of the next one.
	 */
	private resetLineBuffer(): void {
		this.buffer = ''
		this.discardingOverlongLine = false
	}

	/**
	 * Publish one terminal result for the current response channel.
	 *
	 * A child may close stdout and keep running. That is just as terminal for
	 * JSON-RPC as process exit: no pending or future request can receive a
	 * response. Keeping the child handle is intentional; `close()` still owns
	 * and reaps that process after the protocol session has been retired.
	 */
	private retire(generation: number, kind: 'close' | 'error', error?: Error): void {
		if (generation !== this.generation || this.retired) return
		this.retired = true
		this.connected = false
		this.resetLineBuffer()
		const closeHandlers = this.closeHandlers
		const errorHandlers = this.errorHandlers
		this.clearHandlers()
		if (kind === 'error') {
			const reason = error ?? new Error('MCP stdio transport failed')
			for (const handler of errorHandlers) handler(reason)
			return
		}
		for (const handler of closeHandlers) handler()
	}

	async send(message: MCPJsonRpcMessage, options?: MCPTransportSendOptions): Promise<void> {
		options?.signal?.throwIfAborted()
		// The response channel can retire before stdin stops accepting writes.
		if (!this.connected || !this.process?.stdin?.writable) {
			throw new Error('StdioTransport: not connected or stdin not writable')
		}
		// No await lies between the checks and write, so a standard AbortSignal
		// cannot change in this interval. Once written, MCP protocol
		// `notifications/cancelled` is the cooperative cancellation mechanism.
		options?.signal?.throwIfAborted()
		const data = `${JSON.stringify(message)}\n`
		this.process.stdin.write(data)
	}

	onMessage(handler: (message: MCPJsonRpcMessage) => void): void {
		this.messageHandlers.push(handler)
	}

	onClose(handler: () => void): void {
		this.closeHandlers.push(handler)
	}

	onError(handler: (error: Error) => void): void {
		this.errorHandlers.push(handler)
	}

	isConnected(): boolean {
		return this.connected
	}

	private processBuffer(): void {
		// An already-refused line is skipped to its terminator before anything
		// else is read from the buffer. Without this the rest of that line
		// would be re-buffered, re-measured and re-reported once per read,
		// turning one bad line into an output flood of the transport's own.
		if (this.discardingOverlongLine) {
			const terminator = this.buffer.indexOf('\n')
			if (terminator === -1) {
				this.buffer = ''
				return
			}
			this.buffer = this.buffer.slice(terminator + 1)
			this.discardingOverlongLine = false
		}

		const lines = this.buffer.split('\n')
		let pending = lines.pop() ?? ''

		for (const line of lines) {
			const trimmed = line.trim()
			if (!trimmed) continue
			try {
				const message = JSON.parse(trimmed) as MCPJsonRpcMessage
				for (const handler of this.messageHandlers) handler(message)
			} catch {
				this.log.warn('StdioTransport: invalid JSON-RPC message', {
					'namzu.mcp.message_head': trimmed.slice(0, 100),
				})
			}
		}

		if (pending.length > MCP_STDIO_MAX_PENDING_LINE_CHARS) {
			this.discardingOverlongLine = true
			this.log.warn('StdioTransport: dropping MCP server output past the pending-line ceiling', {
				'namzu.mcp.line_chars': pending.length,
				'namzu.mcp.line_ceiling': MCP_STDIO_MAX_PENDING_LINE_CHARS,
			})
			pending = ''
		}

		this.buffer = pending
	}
}
