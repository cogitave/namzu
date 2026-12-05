import { once } from 'node:events'
import { type Socket, createServer } from 'node:net'
import { SandboxLimitError } from '@namzu/sdk'
import { expect, it } from 'vitest'
import { __framing } from '../../firecracker/transport.js'
import { KubernetesAgentTransport, type KubernetesTransportOptions } from '../transport.js'

const frame = (value: object): Buffer => __framing.frame(JSON.stringify(value))

async function withAgent(
	reply: (op: string, socket: Socket) => void,
	options: KubernetesTransportOptions,
	test: (agent: KubernetesAgentTransport) => Promise<void>,
): Promise<void> {
	const sockets = new Set<Socket>()
	const server = createServer((socket) => {
		sockets.add(socket)
		socket.once('close', () => sockets.delete(socket))
		const reader = new __framing.FrameReader()
		socket.on('data', (chunk: Buffer) => {
			for (const payload of reader.push(chunk)) reply(JSON.parse(payload).op, socket)
		})
	})
	server.listen(0, '127.0.0.1')
	try {
		await once(server, 'listening')
		const address = server.address()
		if (address === null || typeof address === 'string') throw new Error('expected TCP address')
		await test(
			new KubernetesAgentTransport(
				{ kind: 'tcp', host: '127.0.0.1', port: address.port, token: 'test' },
				options,
			),
		)
	} finally {
		for (const socket of sockets) socket.destroy()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	}
}

it('checks a fragmented header before consuming its payload', () => {
	const reader = new __framing.FrameReader(4)
	expect(reader.push(Buffer.from('0000'))).toEqual([])
	const payload = Buffer.from('0005\nabcde')
	expect(() => reader.push(payload)).toThrow(SandboxLimitError)
	expect(reader.bufferedBytes).toBe(9)
})

it.each([
	[{ maxReceiveFrameBytes: 1024 }, 'receive-frame', 128 * 1024 * 1024],
	[{ maxReceiveBufferBytes: 1024 }, 'receive-buffer', 128 * 1024 * 1024 + 9],
])(
	'rejects a header above %j during negotiation and can dial again',
	async (options, kind, actual) => {
		let connections = 0
		let closed: Promise<unknown> | undefined
		await withAgent(
			(_op, socket) => {
				if (++connections === 1) {
					closed = once(socket, 'close')
					// Keep the connection open and never send the announced body.
					socket.write('08000000\n')
				} else {
					socket.end(frame({ ok: true }))
				}
			},
			options,
			async (agent) => {
				const error = agent.readFile('/any', { maxBytes: 8 })
				await expect(error).rejects.toBeInstanceOf(SandboxLimitError)
				await expect(error).rejects.toMatchObject({ kind, limit: 1024, actual })
				if (closed === undefined) throw new Error('expected one connection')
				await closed
				await expect(agent.agentHealth()).resolves.toMatchObject({ ok: true })
			},
		)
	},
)

it('bounds combined UTF-8 exec output before delivering the excess to the caller', async () => {
	const output: string[] = []
	await withAgent(
		(op, socket) => {
			if (op === 'reserve-execution') {
				socket.end(
					frame({
						ok: true,
						protocolVersion: 2,
						executionId: 'exec_00000000-0000-4000-8000-000000000001',
						leaseExpiresAt: Date.now() + 30_000,
					}),
				)
			} else {
				socket.write(
					Buffer.concat([
						frame({ type: 'stdout_delta', data: 'ş' }),
						frame({ type: 'stderr_delta', data: '🎉' }),
					]),
				)
			}
		},
		{},
		async (agent) => {
			await expect(
				agent.exec('command', [], {
					maxOutputBytes: 5,
					onOutput: ({ data }) => output.push(data),
				}),
			).rejects.toMatchObject({ kind: 'exec-output', limit: 5, actual: 6 })
			expect(output).toEqual(['ş'])
		},
	)
})

it.each([
	[50_000, 50_000, 50_000],
	[50_000, 2, 50_000],
	[2, 2, 4],
])(
	'bounds a file of %i bytes with a declared slice of %i bytes',
	async (sizeBytes, length, actual) => {
		await withAgent(
			(op, socket) => {
				if (op === 'healthz') {
					socket.end(frame({ features: ['read-file-stream'] }))
					return
				}
				socket.write(frame({ type: 'meta', sizeBytes, offset: 0, length }))
				if (sizeBytes === 2) socket.write(frame({ type: 'data', data: 'YWJjZA==' }))
			},
			{},
			async (agent) => {
				await expect(agent.readFile('/any', { maxBytes: 3 })).rejects.toMatchObject({
					kind: 'read-file',
					limit: 3,
					actual,
				})
			},
		)
	},
)
