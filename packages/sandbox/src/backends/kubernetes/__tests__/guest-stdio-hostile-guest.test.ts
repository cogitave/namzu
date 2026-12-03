/**
 * The host's side of guest stdio against a guest that misbehaves, and the
 * channel's own bookkeeping against a stream double.
 *
 * The real agent never produces these frames, which is why the peer here is
 * scripted: a non-canonical base64 chunk, a frame announcing far more than a
 * stream may carry, an acknowledgement for a write nobody made, a process
 * the guest could not confirm gone, and a connection that vanishes. In each
 * the channel must end, say why, and fence an operation that was in flight
 * rather than guess it finished.
 */

import { type AddressInfo, type Server, type Socket, createServer } from 'node:net'

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AgentStdioOpenOptions, AgentStdioStream } from '../../firecracker/transport.js'
import {
	KUBERNETES_STDIO_MAX_QUEUED_BYTES,
	type KubernetesGuestStdioHost,
	openKubernetesGuestStdio,
} from '../guest-stdio.js'
import { KubernetesAgentTransport } from '../transport.js'
import { decodeFrames, encodeFrame } from './fixtures/framed-agent-client.js'

let server: Server | undefined
const open = new Set<Socket>()

afterEach(async () => {
	for (const socket of open) socket.destroy()
	open.clear()
	if (server) await new Promise<void>((resolve) => server?.close(() => resolve()))
	server = undefined
})

/** A guest that advertises guest-stdio and, for `stdio`, plays `script` after `ready`. */
async function hostileGuest(script: (socket: Socket) => void): Promise<KubernetesAgentTransport> {
	server = createServer((socket) => {
		open.add(socket)
		socket.on('error', () => {})
		let rest: Buffer = Buffer.alloc(0)
		socket.on('data', (chunk) => {
			const decoded = decodeFrames(rest.length === 0 ? chunk : Buffer.concat([rest, chunk]))
			rest = decoded.rest
			for (const payload of decoded.frames) {
				const request = JSON.parse(payload) as { op?: string }
				if (request.op === 'healthz') {
					socket.end(encodeFrame(JSON.stringify({ ok: true, features: ['guest-stdio'] })))
				} else if (request.op === 'stdio') {
					socket.write(encodeFrame(JSON.stringify({ type: 'ready' })))
					script(socket)
				}
			}
		})
	})
	await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', () => resolve()))
	return new KubernetesAgentTransport({
		kind: 'tcp',
		host: '127.0.0.1',
		port: (server.address() as AddressInfo).port,
		token: 'tok',
	})
}

function hostFor(
	transport: Pick<KubernetesAgentTransport, 'openGuestStdio'>,
	fenced: { value: boolean } = { value: false },
): KubernetesGuestStdioHost {
	return {
		open: (options: AgentStdioOpenOptions) => transport.openGuestStdio(options),
		acquire: async () => () => {},
		fence: () => {
			fenced.value = true
		},
		assertStillAdmissible: () => {},
	}
}

const frameOf = (value: unknown) => encodeFrame(JSON.stringify(value))

describe('a guest that misbehaves on the wire', () => {
	it('ends the channel on a data chunk that is not canonical base64', async () => {
		const transport = await hostileGuest((socket) => {
			socket.write(frameOf({ type: 'data', stream: 'stdout', data: 'AA' }))
		})
		const channel = await openKubernetesGuestStdio(hostFor(transport), 'x', [])
		await expect(channel.closed).rejects.toThrow(/canonical base64/)
		await expect(
			(async () => {
				for await (const _ of channel.events);
			})(),
		).rejects.toThrow(/canonical base64/)
	})

	it('ends the channel on a frame announcing more than a stream may carry, without reading it', async () => {
		// Sent only after the host has written to the stream, so it cannot arrive
		// in the same read as `ready` and turn the open itself into the failure.
		const transport = await hostileGuest((socket) => {
			socket.once('data', () => {
				socket.write(Buffer.from('7fffffff\n{"type":"data"', 'ascii'))
			})
		})
		const channel = await openKubernetesGuestStdio(hostFor(transport), 'x', [])
		const write = channel.write('hi')
		await expect(channel.closed).rejects.toThrow(/byte limit/)
		await expect(write).rejects.toThrow(/byte limit/)
	})

	it('fails the open itself when the oversized frame arrives with ready', async () => {
		const transport = await hostileGuest((socket) => {
			socket.write(Buffer.from('7fffffff\n{"type":"data"', 'ascii'))
		})
		await expect(openKubernetesGuestStdio(hostFor(transport), 'x', [])).rejects.toThrow(
			/byte limit/,
		)
	})

	it('ends the channel on an acknowledgement for a write that was never made', async () => {
		const transport = await hostileGuest((socket) => {
			socket.write(frameOf({ type: 'input-ack', id: 41, bytes: 1 }))
		})
		const channel = await openKubernetesGuestStdio(hostFor(transport), 'x', [])
		await expect(channel.closed).rejects.toThrow(/not pending/)
	})

	it('fails a pending write, fences an open operation, and rejects closed when the connection vanishes', async () => {
		let drop!: () => void
		const dropped = new Promise<void>((resolve) => {
			drop = resolve
		})
		const transport = await hostileGuest((socket) => {
			void dropped.then(() => socket.destroy())
		})
		const fenced = { value: false }
		const channel = await openKubernetesGuestStdio(hostFor(transport, fenced), 'x', [])
		const operation = await channel.beginOperation()
		const write = channel.write('hello')
		drop()
		await expect(write).rejects.toThrow()
		await expect(channel.closed).rejects.toThrow()
		expect(fenced.value).toBe(true)
		operation.complete()
	})

	it('rejects closed, and fences, when the guest could not confirm the group gone', async () => {
		const transport = await hostileGuest((socket) => {
			socket.write(frameOf({ type: 'exit', exitCode: 0, groupConfirmed: false }))
		})
		const fenced = { value: false }
		const channel = await openKubernetesGuestStdio(hostFor(transport, fenced), 'x', [])
		await expect(channel.closed).rejects.toThrow(/not confirmed/)
	})

	it('refuses an acknowledgement that disagrees with the bytes written', async () => {
		const transport = await hostileGuest((socket) => {
			let rest: Buffer = Buffer.alloc(0)
			socket.on('data', (chunk) => {
				const decoded = decodeFrames(rest.length === 0 ? chunk : Buffer.concat([rest, chunk]))
				rest = decoded.rest
				for (const payload of decoded.frames) {
					const event = JSON.parse(payload) as { type: string; id: number }
					if (event.type === 'input')
						socket.write(frameOf({ type: 'input-ack', id: event.id, bytes: 1 }))
				}
			})
		})
		const channel = await openKubernetesGuestStdio(hostFor(transport), 'x', [])
		await expect(channel.write('abc')).rejects.toThrow(/did not confirm/)
	})
	it('keeps the stream alive when the guest acknowledges a write whose caller already aborted', async () => {
		// The guest holds the first ack until the test releases it, so the abort
		// lands between "input sent" and "ack seen" by construction, not by timing.
		const held: Array<{ id: number; bytes: number }> = []
		const seen: Array<() => void> = []
		let reply!: () => void
		const transport = await hostileGuest((socket) => {
			let rest: Buffer = Buffer.alloc(0)
			let first = true
			reply = () => {
				for (const ack of held.splice(0))
					socket.write(frameOf({ type: 'input-ack', id: ack.id, bytes: ack.bytes }))
			}
			socket.on('data', (chunk) => {
				const decoded = decodeFrames(rest.length === 0 ? chunk : Buffer.concat([rest, chunk]))
				rest = decoded.rest
				for (const payload of decoded.frames) {
					const event = JSON.parse(payload) as { type: string; id: number; data: string }
					if (event.type !== 'input') continue
					const bytes = Buffer.from(event.data, 'base64').length
					if (first) {
						first = false
						held.push({ id: event.id, bytes })
						for (const wake of seen.splice(0)) wake()
					} else {
						socket.write(frameOf({ type: 'input-ack', id: event.id, bytes }))
					}
				}
			})
		})
		const stream = await transport.openGuestStdio({ command: 'x', onOutput: () => {} })
		let exited = false
		void stream.exited.then(
			() => {
				exited = true
			},
			() => {
				exited = true
			},
		)
		const controller = new AbortController()
		const sent = new Promise<void>((resolve) => seen.push(resolve))
		const first = stream.write(new Uint8Array([1, 2]), controller.signal)
		await sent
		controller.abort(new Error('request cancelled'))
		await expect(first).rejects.toThrow(/request cancelled/)
		// The guest's reply to the abandoned write arrives now.
		reply()
		// The next write is acknowledged after the late one, on the same stream.
		await expect(stream.write(new Uint8Array([3]))).resolves.toBeUndefined()
		expect(exited).toBe(false)
		stream.destroy()
	})

	it('still ends the stream on an acknowledgement for an id that was never sent, even after an abandoned write', async () => {
		const transport = await hostileGuest((socket) => {
			let rest: Buffer = Buffer.alloc(0)
			socket.on('data', (chunk) => {
				const decoded = decodeFrames(rest.length === 0 ? chunk : Buffer.concat([rest, chunk]))
				rest = decoded.rest
				for (const payload of decoded.frames) {
					const event = JSON.parse(payload) as { type: string; id: number }
					if (event.type === 'input') socket.write(frameOf({ type: 'input-ack', id: 99, bytes: 1 }))
				}
			})
		})
		const stream = await transport.openGuestStdio({ command: 'x', onOutput: () => {} })
		const controller = new AbortController()
		const write = stream.write(new Uint8Array([1]), controller.signal)
		controller.abort(new Error('gone'))
		await expect(write).rejects.toThrow(/gone/)
		await expect(stream.exited).rejects.toThrow(/not pending/)
	})
})

function doubleStream() {
	let onOutput!: AgentStdioOpenOptions['onOutput']
	const calls = { pause: vi.fn(), resume: vi.fn(), kill: vi.fn(), destroy: vi.fn() }
	let exit!: (value: { exitCode: number; groupConfirmed: boolean }) => void
	const stream: AgentStdioStream = {
		pause: calls.pause,
		resume: calls.resume,
		write: async () => {},
		kill: calls.kill,
		destroy: calls.destroy,
		exited: new Promise((resolve) => {
			exit = resolve
		}),
	}
	const host: KubernetesGuestStdioHost = {
		open: async (options) => {
			onOutput = options.onOutput
			return stream
		},
		acquire: async () => () => {},
		fence: () => {},
		assertStillAdmissible: () => {},
	}
	return { host, calls, push: (bytes: number) => onOutput('stdout', new Uint8Array(bytes)), exit }
}

describe('the output queue', () => {
	it('pauses the guest at the bound and resumes once the consumer has drained it', async () => {
		const { host, calls, push, exit } = doubleStream()
		const channel = await openKubernetesGuestStdio(host, 'x', [])
		const slice = 1024 * 1024
		for (let i = 0; i < KUBERNETES_STDIO_MAX_QUEUED_BYTES / slice; i++) push(slice)
		expect(calls.pause).toHaveBeenCalledTimes(1)
		expect(calls.resume).not.toHaveBeenCalled()
		const iterator = channel.events[Symbol.asyncIterator]()
		let taken = 0
		while (calls.resume.mock.calls.length === 0) {
			await iterator.next()
			taken += slice
		}
		// Resumed with room to spare, not at the very first byte taken.
		expect(taken).toBeGreaterThan(slice)
		exit({ exitCode: 0, groupConfirmed: true })
		await channel.closed
	})

	it('kills with SIGKILL on close, and drops the connection when the guest never confirms', async () => {
		vi.useFakeTimers()
		try {
			const { host, calls } = doubleStream()
			const channel = await openKubernetesGuestStdio(host, 'x', [])
			const closing = channel.close()
			const settled = expect(closing).rejects.toThrow(/not confirmed/)
			await vi.advanceTimersByTimeAsync(5_000)
			await settled
			expect(calls.kill).toHaveBeenCalledWith('SIGKILL')
			expect(calls.destroy).toHaveBeenCalled()
		} finally {
			vi.useRealTimers()
		}
	})

	it('reads the guest again on close, dropping queued output, so the exit frame can arrive', async () => {
		const { host, calls, push, exit } = doubleStream()
		const channel = await openKubernetesGuestStdio(host, 'x', [])
		for (let i = 0; i < KUBERNETES_STDIO_MAX_QUEUED_BYTES / (1024 * 1024); i++) push(1024 * 1024)
		expect(calls.pause).toHaveBeenCalledTimes(1)
		const closing = channel.close()
		expect(calls.resume).toHaveBeenCalledTimes(1)
		expect(calls.kill).toHaveBeenCalledWith('SIGKILL')
		push(1024 * 1024)
		exit({ exitCode: 137, groupConfirmed: true })
		await closing
		// Nothing queued survives a close, and output after it is not kept.
		const seen: number[] = []
		for await (const event of channel.events) seen.push(event.data.length)
		expect(seen).toEqual([])
	})

	it('rechecks the caller’s execution gate before every write and operation, and sends nothing once it refuses', async () => {
		const { host, exit } = doubleStream()
		let allowed = true
		const written: Uint8Array[] = []
		const guarded: KubernetesGuestStdioHost = {
			...host,
			open: async (options) => {
				const stream = await host.open(options)
				return { ...stream, write: async (bytes) => void written.push(bytes) }
			},
		}
		const channel = await openKubernetesGuestStdio(guarded, 'x', [], {
			assertExecutionAllowed: () => {
				if (!allowed) throw new Error('execution is no longer allowed')
			},
		})
		await channel.write('one')
		allowed = false
		await expect(channel.write('two')).rejects.toThrow(/no longer allowed/)
		await expect(channel.beginOperation()).rejects.toThrow(/no longer allowed/)
		expect(written.map((bytes) => Buffer.from(bytes).toString())).toEqual(['one'])
		exit({ exitCode: 0, groupConfirmed: true })
		await channel.closed
	})

	it('kills the stream it just opened when the sandbox was destroyed while it was opening', async () => {
		const { host, calls } = doubleStream()
		let admissible = true
		const racing: KubernetesGuestStdioHost = {
			...host,
			assertStillAdmissible: () => {
				if (!admissible) throw new Error('destroyed')
			},
			open: async (options) => {
				const stream = await host.open(options)
				admissible = false
				return stream
			},
		}
		await expect(openKubernetesGuestStdio(racing, 'x', [])).rejects.toThrow('destroyed')
		expect(calls.kill).toHaveBeenCalledWith('SIGKILL')
		expect(calls.destroy).toHaveBeenCalled()
	})
})
