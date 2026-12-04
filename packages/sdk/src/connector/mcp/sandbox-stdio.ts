import { StringDecoder } from 'node:string_decoder'
import type {
	MCPJsonRpcMessage,
	MCPTransport,
	MCPTransportSendOptions,
} from '../../types/connector/index.js'
import type { SandboxStdioChannel, SandboxStdioOperation } from '../../types/sandbox/index.js'

type Channel = SandboxStdioChannel
type Operation = SandboxStdioOperation
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024
// The allocation-owned channel admits each stdin write up to 1 MiB. Refuse a
// larger serialized request before reserving an effect barrier or delivering bytes.
const MAX_WRITE_BYTES = 1024 * 1024

/** What a host decided about one reply to an issued request. */
export interface SandboxStdioReplyVerdict {
	/**
	 * True when the reply proves the request finished, so its effect barrier
	 * is released. False leaves the sandbox fenced: the outcome is unknown and
	 * the request must never be replayed.
	 */
	readonly confirmed: boolean
	/** Deliver this in place of the reply, e.g. to mark an unconfirmed outcome. */
	readonly reply?: MCPJsonRpcMessage
}

export interface SandboxStdioTransportOptions {
	/** Opens the guest process: typically `() => sandbox.openStdio(command, args, options)`. */
	readonly open: () => Promise<SandboxStdioChannel>
	/**
	 * Judge a reply that answers an issued request (`request` is undefined for
	 * an id this transport did not issue). The default treats every well-formed
	 * reply as exact, which is right for a server that reports no effects the
	 * channel cannot see.
	 */
	readonly settleReply?: (
		reply: MCPJsonRpcMessage,
		request: { readonly method: string } | undefined,
	) => SandboxStdioReplyVerdict
	/** Largest accepted JSON-RPC line from the server, in bytes. Defaults to 16 MiB. */
	readonly maxMessageBytes?: number
}

/**
 * MCP over a guest process's stdin and stdout, for a sandbox that implements
 * `openStdio`. The server runs in the sandbox and never on the host: pass it
 * to an `MCPClient` as `transportFactory: () => new SandboxStdioTransport({
 * open })`. Closing the transport, or destroying the sandbox, stops the
 * server.
 *
 * An idle server owns no sandbox input; each issued request holds the
 * channel's effect barrier until its reply is seen, and a request whose
 * outcome cannot be known (a failed write, a lost stream, a reply the
 * `settleReply` hook refuses to confirm) is reported unknown and fences the
 * sandbox rather than being replayed.
 */
export class SandboxStdioTransport implements MCPTransport {
	private channel?: Channel
	private closing?: Promise<void>
	private ended = false
	private messageHandler?: (message: MCPJsonRpcMessage) => void
	private closeHandler?: () => void
	private errorHandler?: (error: Error) => void
	private readonly pending = new Map<
		string | number,
		{ operation: Operation; removeAbort(): void; method: string }
	>()

	private readonly open: () => Promise<Channel>
	private readonly settleReply: NonNullable<SandboxStdioTransportOptions['settleReply']>
	private readonly maxMessageBytes: number

	constructor(options: SandboxStdioTransportOptions | (() => Promise<SandboxStdioChannel>)) {
		const resolved = typeof options === 'function' ? { open: options } : options
		this.open = resolved.open
		this.settleReply = resolved.settleReply ?? (() => ({ confirmed: true }))
		this.maxMessageBytes = resolved.maxMessageBytes ?? MAX_MESSAGE_BYTES
	}

	async connect(): Promise<void> {
		if (this.channel || this.ended) throw new Error('This sandbox MCP transport cannot reconnect.')
		this.channel = await this.open()
		void this.read(this.channel).catch((error: unknown) => {
			this.fail(error instanceof Error ? error : new Error(String(error)))
		})
		// EOF follows buffered stdout. Group exit can be observed before the reader
		// drains its last positive reply, so only a failed close skips that drain.
		void this.channel.closed.catch((error: unknown) =>
			this.fail(error instanceof Error ? error : new Error(String(error))),
		)
	}

	isConnected(): boolean {
		return this.channel !== undefined && !this.ended && !this.closing
	}
	onMessage(handler: (message: MCPJsonRpcMessage) => void): void {
		this.messageHandler = handler
	}
	onClose(handler: () => void): void {
		this.closeHandler = handler
	}
	onError(handler: (error: Error) => void): void {
		this.errorHandler = handler
	}

	async send(message: MCPJsonRpcMessage, options?: MCPTransportSendOptions): Promise<void> {
		options?.signal?.throwIfAborted()
		const channel = this.channel
		if (!channel || !this.isConnected()) throw new Error('This sandbox MCP channel is closed.')
		const data = `${JSON.stringify(message)}\n`
		if (Buffer.byteLength(data) > MAX_WRITE_BYTES)
			throw new Error('This sandbox MCP request exceeds the 1 MiB write limit; nothing was sent.')
		const request = message.method !== undefined && message.id !== undefined
		if (!request) {
			await channel.write(data, options?.signal)
			return
		}
		const id = message.id as string | number
		if (this.pending.has(id)) throw new Error('This sandbox MCP request ID is already active.')
		const operation = await channel.beginOperation(options?.signal)
		// No bytes were handed to the channel on either of these paths.
		if (options?.signal?.aborted || !this.isConnected()) {
			operation.complete()
			options?.signal?.throwIfAborted()
			throw new Error('This sandbox MCP channel closed before dispatch.')
		}
		const onAbort = () => this.settle(id, false)
		const entry = {
			operation,
			method: message.method as string,
			removeAbort: () => options?.signal?.removeEventListener('abort', onAbort),
		}
		this.pending.set(id, entry)
		options?.signal?.addEventListener('abort', onAbort, { once: true })
		try {
			await channel.write(data, options?.signal)
		} catch (error) {
			// A failed stdin acknowledgement cannot prove the editor did not receive it.
			this.settle(id, false)
			throw error
		}
	}

	private settle(id: string | number, confirmed: boolean): void {
		const entry = this.pending.get(id)
		if (!entry) return
		this.pending.delete(id)
		entry.removeAbort()
		if (confirmed) entry.operation.complete()
		else entry.operation.outcomeUnknown()
	}

	private accept(line: string): void {
		if (Buffer.byteLength(line) > this.maxMessageBytes)
			throw new Error('This sandbox MCP reply exceeds the message limit.')
		const message: unknown = JSON.parse(line)
		if (!message || typeof message !== 'object' || Array.isArray(message))
			throw new Error('This sandbox MCP server returned an invalid JSON-RPC message.')
		let rpc = message as MCPJsonRpcMessage
		if (rpc.jsonrpc !== '2.0') throw new Error('This sandbox MCP server returned invalid JSON-RPC.')
		if (rpc.method === undefined && rpc.id !== undefined) {
			if (Object.hasOwn(rpc, 'result') === Object.hasOwn(rpc, 'error'))
				throw new Error('This sandbox MCP server returned an invalid reply.')
			const entry = this.pending.get(rpc.id)
			const verdict = this.settleReply(rpc, entry ? { method: entry.method } : undefined)
			this.settle(rpc.id, verdict.confirmed)
			if (verdict.reply) rpc = verdict.reply
		}
		this.messageHandler?.(rpc)
	}

	private async read(channel: Channel): Promise<void> {
		const decoder = new StringDecoder('utf8')
		let buffered = ''
		for await (const event of channel.events) {
			if (event.stream !== 'stdout') continue
			buffered += decoder.write(Buffer.from(event.data))
			for (;;) {
				const end = buffered.indexOf('\n')
				if (end < 0) break
				const line = buffered.slice(0, end).replace(/\r$/, '')
				buffered = buffered.slice(end + 1)
				if (line.trim()) this.accept(line)
			}
			if (Buffer.byteLength(buffered) > this.maxMessageBytes)
				throw new Error('This sandbox MCP reply exceeds the message limit.')
		}
		if (!this.closing) {
			if (buffered.length || decoder.end())
				throw new Error('This sandbox MCP server closed with an incomplete reply.')
			this.end()
		}
	}

	private end(): void {
		if (this.ended) return
		this.ended = true
		for (const id of this.pending.keys()) this.settle(id, false)
		this.closeHandler?.()
	}
	private fail(error: Error): void {
		if (this.ended) return
		this.errorHandler?.(error)
		this.end()
		void this.close().catch(() => undefined)
	}
	close(): Promise<void> {
		if (this.closing) return this.closing
		this.end()
		this.closing = this.channel?.close() ?? Promise.resolve()
		return this.closing
	}
}
