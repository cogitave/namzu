import { describe, expect, it, vi } from 'vitest'

import type {
	SandboxStdioChannel,
	SandboxStdioEvent,
	SandboxStdioOperation,
} from '../../../types/sandbox/index.js'
import { SandboxStdioTransport } from '../sandbox-stdio.js'

/** A channel whose output the test pushes, with every effect barrier recorded. */
function channelDouble() {
	const queue: SandboxStdioEvent[] = []
	let wake: (() => void) | undefined
	let ended = false
	let resolveClosed!: () => void
	const operations: Array<{
		complete: ReturnType<typeof vi.fn>
		outcomeUnknown: ReturnType<typeof vi.fn>
	}> = []
	const writes: string[] = []
	const channel: SandboxStdioChannel = {
		events: {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					const event = queue.shift()
					if (event) yield event
					else if (ended) return
					else
						await new Promise<void>((resolve) => {
							wake = resolve
						})
				}
			},
		},
		closed: new Promise<void>((resolve) => {
			resolveClosed = resolve
		}),
		beginOperation: async (): Promise<SandboxStdioOperation> => {
			const operation = { complete: vi.fn(), outcomeUnknown: vi.fn() }
			operations.push(operation)
			return operation
		},
		write: async (data) => {
			writes.push(typeof data === 'string' ? data : Buffer.from(data).toString('utf8'))
		},
		close: async () => {
			ended = true
			resolveClosed()
			wake?.()
		},
	}
	return {
		channel,
		operations,
		writes,
		push: (text: string) => {
			queue.push({ stream: 'stdout', data: Buffer.from(text) })
			wake?.()
		},
	}
}

const request = { jsonrpc: '2.0' as const, id: 1, method: 'tools/list' }

describe('SandboxStdioTransport', () => {
	it('carries a request out as one line and releases its barrier on the exact reply', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({ open: async () => f.channel })
		const got = new Promise((resolve) => transport.onMessage(resolve))
		await transport.connect()
		await transport.send(request)
		expect(f.writes).toEqual([`${JSON.stringify(request)}\n`])
		expect(f.operations[0]?.complete).not.toHaveBeenCalled()
		f.push('{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n')
		expect(await got).toMatchObject({ id: 1 })
		expect(f.operations[0]?.complete).toHaveBeenCalledOnce()
		await transport.close()
	})

	it('accepts the bare open function a caller may pass', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport(async () => f.channel)
		await transport.connect()
		expect(transport.isConnected()).toBe(true)
		await transport.close()
	})

	it('refuses a request above 1 MiB before reserving a barrier or writing', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({ open: async () => f.channel })
		await transport.connect()
		await expect(
			transport.send({ ...request, params: { text: 'é'.repeat(600 * 1024) } }),
		).rejects.toThrow(/1 MiB write limit; nothing was sent/)
		expect(f.operations).toHaveLength(0)
		expect(f.writes).toHaveLength(0)
		await transport.close()
	})

	it('fails the transport on a reply over its message limit, without a newline to wait for', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({
			open: async () => f.channel,
			maxMessageBytes: 64,
		})
		const failed = new Promise<Error>((resolve) => transport.onError(resolve))
		await transport.connect()
		await transport.send(request)
		f.push('x'.repeat(200))
		expect((await failed).message).toMatch(/exceeds the message limit/)
		expect(f.operations[0]?.outcomeUnknown).toHaveBeenCalledOnce()
	})

	it('fails on a reply that is not JSON-RPC, and on one that is neither result nor error', async () => {
		for (const line of ['not json', '[]', '{"id":1}', '{"jsonrpc":"2.0","id":1}']) {
			const f = channelDouble()
			const transport = new SandboxStdioTransport({ open: async () => f.channel })
			const failed = new Promise<Error>((resolve) => transport.onError(resolve))
			await transport.connect()
			f.push(`${line}\n`)
			await failed
			expect(transport.isConnected()).toBe(false)
		}
	})

	it('treats a close with a half-written reply as a failure', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({ open: async () => f.channel })
		const failed = new Promise<Error>((resolve) => transport.onError(resolve))
		await transport.connect()
		f.push('{"jsonrpc":"2.0","id":')
		await f.channel.close()
		expect((await failed).message).toMatch(/incomplete reply/)
	})

	it('leaves the barrier unknown when settleReply does not confirm, and delivers its replacement', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({
			open: async () => f.channel,
			settleReply: (reply) => ({
				confirmed: false,
				reply: { ...reply, result: { replaced: true } },
			}),
		})
		const got = new Promise((resolve) => transport.onMessage(resolve))
		await transport.connect()
		await transport.send(request)
		f.push('{"jsonrpc":"2.0","id":1,"result":{}}\n')
		expect(await got).toMatchObject({ result: { replaced: true } })
		expect(f.operations[0]?.outcomeUnknown).toHaveBeenCalledOnce()
		expect(f.operations[0]?.complete).not.toHaveBeenCalled()
	})

	it('cannot reconnect once ended', async () => {
		const f = channelDouble()
		const transport = new SandboxStdioTransport({ open: async () => f.channel })
		await transport.connect()
		await transport.close()
		await expect(transport.connect()).rejects.toThrow(/cannot reconnect/)
	})
	it('lets the next request succeed after one was cancelled while its stdin write was unanswered', async () => {
		// The write for the first request is held until the abort; the
		// abort lands while it is held, by construction rather than by timing.
		const f = channelDouble()
		let held1 = false
		let entered!: () => void
		const writeEntered = new Promise<void>((resolve) => {
			entered = resolve
		})
		const held = f.channel.write
		f.channel.write = async (data, signal) => {
			if (!held1) {
				held1 = true
				await new Promise<void>((_resolve, reject) => {
					entered()
					signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
				})
			}
			await held(data, signal)
		}
		const transport = new SandboxStdioTransport({ open: async () => f.channel })
		const reply = new Promise((resolve) => transport.onMessage(resolve))
		await transport.connect()
		const controller = new AbortController()
		const first = transport.send(request, { signal: controller.signal })
		await writeEntered
		controller.abort(new Error('request cancelled'))
		await expect(first).rejects.toThrow(/request cancelled/)
		expect(f.operations[0]?.outcomeUnknown).toHaveBeenCalledOnce()
		const second = { jsonrpc: '2.0' as const, id: 2, method: 'tools/list' }
		await transport.send(second)
		f.push('{"jsonrpc":"2.0","id":2,"result":{"tools":[]}}\n')
		expect(await reply).toMatchObject({ id: 2 })
		expect(f.operations[1]?.complete).toHaveBeenCalledOnce()
		await transport.close()
	})
})
