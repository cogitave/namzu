import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { MCPClient } from '../client.js'
import { createMcpEraCache } from '../era.js'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

it('rejects the handshake when stdout closes before stdin stops accepting writes', async () => {
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		stderr: new PassThrough(),
	})
	vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
	const client = new MCPClient({
		serverName: 'startup-exit',
		transport: { type: 'stdio', command: process.execPath },
		requestTimeoutMs: 30_000,
		eraCache: createMcpEraCache(),
	})

	vi.useFakeTimers()
	try {
		const connecting = client.connect()
		// The discovery probe is pending. EOF rejects it, but the legacy
		// handshake can still run before stdin closes.
		await Promise.resolve()
		child.stdout.emit('end')
		expect(child.stdin.writable).toBe(true)

		const failure = connecting.catch((error: unknown) => error)
		await vi.advanceTimersByTimeAsync(0)
		expect(vi.getTimerCount()).toBe(0)
		expect(await failure).toEqual(
			expect.objectContaining({ message: expect.stringContaining('stdin not writable') }),
		)
	} finally {
		child.emit('close', 1)
		await client.disconnect()
		vi.useRealTimers()
	}
})
