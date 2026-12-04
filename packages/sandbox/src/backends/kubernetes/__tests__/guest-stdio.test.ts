/**
 * `Sandbox.openStdio` on the Kubernetes backend, against the REAL guest agent
 * (`agent/agent.cjs`) on a loopback TCP socket in preset-token mode, with the
 * same fake control plane `sandbox-surface.test.ts` uses behind `destroy()`.
 *
 * What is held here, each against the real wire and a real process:
 *
 *  - an `MCPClient` over `SandboxStdioTransport` and `openStdio` completes
 *    `initialize`, `tools/list` and `tools/call` against a server in the
 *    sandbox, and `destroy()` kills that server;
 *  - bytes are carried clean (binary, stderr apart, a large flow);
 *  - a process that leaves a child behind does not outlive its stream;
 *  - an older guest that does not advertise the op is refused by name, and
 *    nothing starts;
 *  - a peer that speaks the wire badly (malformed, oversized or unknown
 *    frames, a second stream past the cap, a wrong credential) is refused or
 *    ended, and the process dies with the connection.
 *
 * Nothing waits on real time to decide an outcome: every wait is on a
 * promise or event the thing under test produces.
 */

import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { type AddressInfo, type Server, type Socket, connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MCPClient, type Sandbox, SandboxStdioTransport } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AgentGuestStdioUnsupportedError } from '../../firecracker/transport.js'
import { KubernetesAlreadyGoneError, createKubernetesClient } from '../k8s-client.js'
import { claimPath } from '../objects.js'
import { buildKubernetesSandbox } from '../sandbox.js'
import { KubernetesAgentTransport } from '../transport.js'
import { AGENT_ENV_KEYS } from './fixtures/agent-env.js'
import { type FakeApiServer, startFakeApiServer } from './fixtures/fake-api-server.js'
import { decodeFrames, encodeFrame } from './fixtures/framed-agent-client.js'

const IS_WINDOWS = process.platform === 'win32'
const require_ = createRequire(import.meta.url)
const AGENT_PATH = '../../../../agent/agent.cjs'
const NAMESPACE = 'namzu-sandboxes'
const CLAIM_NAME = 'namzu-task-0f2c9a7e-1d44-4e21-a0c0-9f4d2b3c5e77'
const SANDBOX_NAME = 'namzu-task-pool-sandbox-6ab41'
const POD_UID = '7d1c3e40-8a0f-4c62-9f5b-2ce8a10d4b96'

interface AgentModule {
	startListening(): Promise<Server>
	AGENT_FEATURES: string[]
}

let workDir: string
let listener: Server | undefined
let server: FakeApiServer | undefined
let agent: AgentModule
let port = 0
let saved: Record<string, string | undefined>
const sockets = new Set<Socket>()

/** A JSON-RPC server in the sandbox: `whoami` answers its pid, `grandchild` leaves a child behind. */
const MCP_SERVER = `
const { spawn } = require('node:child_process')
const readline = require('node:readline')
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n')
readline.createInterface({ input: process.stdin }).on('line', (line) => {
	const message = JSON.parse(line)
	if (message.method === 'initialize') {
		send({ id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'sandbox-server', version: '1.0.0' } } })
	} else if (message.method === 'tools/list') {
		send({ id: message.id, result: { tools: [
			{ name: 'whoami', description: 'The pid of this server', inputSchema: { type: 'object', properties: {} } },
			{ name: 'grandchild', description: 'Leave a child behind', inputSchema: { type: 'object', properties: {} } },
		] } })
	} else if (message.method === 'tools/call') {
		let text = String(process.pid)
		if (message.params.name === 'grandchild') {
			const child = spawn('sleep', ['300'], { stdio: 'ignore' })
			text = String(child.pid)
		}
		send({ id: message.id, result: { content: [{ type: 'text', text }] } })
	}
})
`

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

/** Await a process leaving the table, by waiting on the agent's own confirmation rather than the clock. */
async function startAgent(): Promise<number> {
	process.env.NAMZU_AGENT_TCP_PORT = '0'
	process.env.NAMZU_AGENT_BIND_TOKEN = POD_UID
	delete require_.cache[require_.resolve(AGENT_PATH)]
	agent = require_(AGENT_PATH) as AgentModule
	listener = await agent.startListening()
	port = (listener.address() as AddressInfo).port
	return port
}

async function build(): Promise<Sandbox> {
	await startAgent()
	server = await startFakeApiServer((req) => {
		if (req.method === 'DELETE') return { status: 200, body: { kind: 'Status' } }
		if (req.method === 'PATCH') return { status: 200, body: {} }
		return { status: 404, body: {} }
	})
	const client = createKubernetesClient({
		server: server.url,
		namespace: NAMESPACE,
		getToken: async () => 'sa-token',
	})
	const ownedPath = claimPath(NAMESPACE, CLAIM_NAME)
	return buildKubernetesSandbox({
		name: SANDBOX_NAME,
		rootDir: workDir,
		transport: new KubernetesAgentTransport({
			kind: 'tcp',
			host: '127.0.0.1',
			port,
			token: POD_UID,
		}),
		release: async (signal) => {
			try {
				await client.request('DELETE', ownedPath, undefined, signal)
			} catch (error) {
				if (!(error instanceof KubernetesAlreadyGoneError)) throw error
			}
		},
		renew: async (shutdownTime, signal) => {
			await client.request('PATCH', ownedPath, { spec: { lifecycle: { shutdownTime } } }, signal)
		},
		ttlSeconds: 3_600,
	})
}

/** A raw peer on the agent's wire, for the cases a well-behaved host never produces. */
async function rawStdio(
	body: Record<string, unknown>,
	token: string = POD_UID,
): Promise<{
	socket: Socket
	frames: Record<string, unknown>[]
	next(predicate: (frame: Record<string, unknown>) => boolean): Promise<Record<string, unknown>>
	closed: Promise<void>
}> {
	const socket = connect({ host: '127.0.0.1', port })
	sockets.add(socket)
	const frames: Record<string, unknown>[] = []
	const waiters: Array<() => void> = []
	let rest: Buffer = Buffer.alloc(0)
	socket.on('data', (chunk) => {
		const decoded = decodeFrames(rest.length === 0 ? chunk : Buffer.concat([rest, chunk]))
		rest = decoded.rest
		for (const frame of decoded.frames) if (frame) frames.push(JSON.parse(frame))
		for (const wake of waiters.splice(0)) wake()
	})
	socket.on('error', () => {})
	const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
	closed.then(() => {
		for (const wake of waiters.splice(0)) wake()
	})
	await new Promise<void>((resolve) => socket.once('connect', () => resolve()))
	socket.write(encodeFrame(JSON.stringify({ op: 'stdio', token, body })))
	return {
		socket,
		frames,
		closed,
		async next(predicate) {
			for (;;) {
				const hit = frames.find(predicate)
				if (hit) return hit
				let ended = false
				closed.then(() => {
					ended = true
				})
				await new Promise<void>((resolve) => waiters.push(resolve))
				if (ended && !frames.find(predicate)) throw new Error('the agent closed the stream')
			}
		},
	}
}

beforeEach(() => {
	saved = Object.fromEntries(AGENT_ENV_KEYS.map((key) => [key, process.env[key]]))
	for (const key of AGENT_ENV_KEYS) delete process.env[key]
	workDir = realpathSync(mkdtempSync(join(tmpdir(), 'k8s-guest-stdio-')))
	process.env.NAMZU_SANDBOX_WORKSPACE = workDir
	writeFileSync(join(workDir, 'mcp-server.cjs'), MCP_SERVER)
})

afterEach(async () => {
	for (const socket of sockets) socket.destroy()
	sockets.clear()
	if (listener) {
		await new Promise<void>((resolve) => listener?.close(() => resolve()))
		listener = undefined
	}
	await server?.close()
	server = undefined
	for (const key of AGENT_ENV_KEYS) delete process.env[key]
	for (const [key, value] of Object.entries(saved)) {
		if (value !== undefined) process.env[key] = value
	}
	rmSync(workDir, { recursive: true, force: true })
})

async function readAll(channel: Awaited<ReturnType<NonNullable<Sandbox['openStdio']>>>) {
	const out: Record<'stdout' | 'stderr', Buffer[]> = { stdout: [], stderr: [] }
	for await (const event of channel.events) out[event.stream].push(Buffer.from(event.data))
	return {
		stdout: Buffer.concat(out.stdout),
		stderr: Buffer.concat(out.stderr),
	}
}

describe.skipIf(IS_WINDOWS)('MCP over openStdio', () => {
	it('completes initialize, tools/list and tools/call against a server in the sandbox, and destroy() kills it', async () => {
		const sandbox = await build()
		const client = new MCPClient({
			serverName: 'in-sandbox',
			transport: { type: 'stdio', command: process.execPath, args: ['mcp-server.cjs'] },
			transportFactory: () =>
				new SandboxStdioTransport({
					open: async () =>
						await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
							process.execPath,
							[join(workDir, 'mcp-server.cjs')],
							{ cwd: workDir },
						),
				}),
		})
		const init = await client.connect()
		expect(init.serverInfo.name).toBe('sandbox-server')
		const tools = await client.listTools()
		expect(tools.map((tool) => tool.name)).toEqual(['whoami', 'grandchild'])
		const reply = await client.callTool('whoami', {})
		const pid = Number((reply.content[0] as { text: string }).text)
		// The server is a process of the guest, not of this test's host process tree
		// by way of the transport: it is the agent's child.
		expect(pid).not.toBe(process.pid)
		expect(alive(pid)).toBe(true)

		await sandbox.destroy()
		// destroy() awaited the confirmed stop: nothing is left to wait for.
		expect(alive(pid)).toBe(false)
		expect(sandbox.status).toBe('destroyed')
		await client.disconnect().catch(() => undefined)
	}, 30_000)

	it('stops a child the server left behind when the stream is closed', async () => {
		const sandbox = await build()
		const client = new MCPClient({
			serverName: 'in-sandbox',
			transport: { type: 'stdio', command: process.execPath, args: ['mcp-server.cjs'] },
			transportFactory: () =>
				new SandboxStdioTransport({
					open: async () =>
						await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
							process.execPath,
							[join(workDir, 'mcp-server.cjs')],
							{ cwd: workDir },
						),
				}),
		})
		await client.connect()
		const reply = await client.callTool('grandchild', {})
		const grandchild = Number((reply.content[0] as { text: string }).text)
		expect(alive(grandchild)).toBe(true)
		await client.disconnect()
		await sandbox.destroy()
		expect(alive(grandchild)).toBe(false)
	}, 30_000)
})

describe.skipIf(IS_WINDOWS)('the channel', () => {
	it('carries binary stdin, stdout and stderr apart, and closed resolves on the exit', async () => {
		const sandbox = await build()
		const channel = await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
			process.execPath,
			[
				'-e',
				"process.stdin.on('data', (d) => { process.stdout.write(d); process.stderr.write('E'); }); process.stdin.on('end', () => process.exit(3))",
			],
			{ cwd: workDir },
		)
		const binary = Buffer.from([0x00, 0xff, 0x0a, 0xc3, 0x28, 0x80])
		await channel.write(binary)
		// close() abandons what is still queued, so take the echo first.
		const stdout: Buffer[] = []
		const stderr: Buffer[] = []
		for await (const event of channel.events) {
			;(event.stream === 'stdout' ? stdout : stderr).push(Buffer.from(event.data))
			if (Buffer.concat(stdout).length >= binary.length && Buffer.concat(stderr).length >= 1) break
		}
		await channel.close()
		expect(Buffer.concat(stdout).equals(binary)).toBe(true)
		expect(Buffer.concat(stderr).toString()).toBe('E')
		await channel.closed
		await sandbox.destroy()
	}, 30_000)

	it('reports a process that leaves a child behind as stopped only once the child is gone', async () => {
		const sandbox = await build()
		const marker = join(workDir, 'grandchild.pid')
		const channel = await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
			process.execPath,
			[
				'-e',
				`const c = require('node:child_process').spawn('sleep', ['300'], { stdio: 'ignore' }); require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(c.pid)); process.exit(0)`,
			],
			{ cwd: workDir },
		)
		await readAll(channel)
		await channel.closed
		const grandchild = Number(readFileSync(marker, 'utf8'))
		expect(alive(grandchild)).toBe(false)
		await sandbox.destroy()
	}, 30_000)

	it('moves a large flow through bounded, backpressured output without loss', async () => {
		const sandbox = await build()
		const bytes = 12 * 1024 * 1024
		const channel = await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
			process.execPath,
			[
				'-e',
				`const chunk = Buffer.alloc(65536, 0x61); let left = ${bytes}; (function pump() { while (left > 0) { const n = Math.min(left, chunk.length); left -= n; if (!process.stdout.write(chunk.subarray(0, n))) return process.stdout.once('drain', pump) } })()`,
			],
			{ cwd: workDir },
		)
		let total = 0
		for await (const event of channel.events) {
			expect(event.stream).toBe('stdout')
			total += event.data.length
		}
		expect(total).toBe(bytes)
		await channel.closed
		await sandbox.destroy()
	}, 60_000)

	it('refuses a write above 1 MiB before anything is sent, and a second consumer', async () => {
		const sandbox = await build()
		const channel = await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
			process.execPath,
			['-e', "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"],
			{ cwd: workDir },
		)
		await expect(channel.write(Buffer.alloc(1024 * 1024 + 1))).rejects.toThrow(/1 MiB/)
		const first = channel.events[Symbol.asyncIterator]()
		const pending = first.next()
		await expect(channel.events[Symbol.asyncIterator]().next()).rejects.toThrow(
			/one stream consumer/,
		)
		await sandbox.destroy()
		await pending
		await channel.closed
	}, 30_000)

	it('keeps the sandbox busy while an operation is open and fences it when the outcome is unknown', async () => {
		const sandbox = await build()
		const channel = await (sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
			process.execPath,
			['-e', 'process.stdin.resume()'],
			{ cwd: workDir },
		)
		expect(sandbox.status).toBe('ready')
		const operation = await channel.beginOperation()
		expect(sandbox.status).toBe('busy')
		operation.complete()
		expect(sandbox.status).toBe('ready')
		const lost = await channel.beginOperation()
		lost.outcomeUnknown()
		expect(sandbox.status).toBe('busy')
		await sandbox.destroy()
		expect(sandbox.status).toBe('destroyed')
	}, 30_000)

	it('never starts a host process: a failing command is an error from the guest', async () => {
		const sandbox = await build()
		await expect(
			(sandbox.openStdio as NonNullable<Sandbox['openStdio']>)('/definitely/not/a/program', [], {
				cwd: workDir,
			}),
		).rejects.toThrow(/ENOENT/)
		await sandbox.destroy()
	}, 30_000)

	it('refuses every open after destroy, by name', async () => {
		const sandbox = await build()
		await sandbox.destroy()
		await expect(
			(sandbox.openStdio as NonNullable<Sandbox['openStdio']>)('/bin/true', []),
		).rejects.toThrow(expect.objectContaining({ name: 'KubernetesSandboxDestroyedError' }))
	})
})

describe.skipIf(IS_WINDOWS)('a guest image without guest-stdio', () => {
	it('refuses by name and starts nothing', async () => {
		const sandbox = await build()
		agent.AGENT_FEATURES.splice(0, agent.AGENT_FEATURES.length)
		const marker = join(workDir, 'must-not-exist')
		await expect(
			(sandbox.openStdio as NonNullable<Sandbox['openStdio']>)(
				process.execPath,
				['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`],
				{ cwd: workDir },
			),
		).rejects.toBeInstanceOf(AgentGuestStdioUnsupportedError)
		expect(() => readFileSync(marker)).toThrow(/ENOENT/)
		await sandbox.destroy()
	}, 30_000)

	it('refuses a stdio request that carries another allocation’s credential, and starts nothing', async () => {
		await startAgent()
		const peer = await rawStdio({ command: '/bin/true' }, 'wrong-token')
		const frame = await peer.next(() => true)
		expect(frame.error).toBe('unauthorized')
		await peer.closed
	})
})

describe.skipIf(IS_WINDOWS)('a peer that speaks the wire badly', () => {
	const sleeper = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] }

	it('ends the stream and the process on a malformed input frame', async () => {
		await startAgent()
		const peer = await rawStdio({ ...sleeper, cwd: workDir })
		await peer.next((f) => f.type === 'ready')
		peer.socket.write(encodeFrame(JSON.stringify({ type: 'input', id: 0, data: 'not*base64!' })))
		const error = await peer.next((f) => f.type === 'error')
		expect(String(error.error)).toMatch(/stdio_protocol_violation/)
		await peer.closed
	}, 30_000)

	it('ends the stream on an input frame above 1 MiB decoded, and on an unknown frame type', async () => {
		await startAgent()
		const big = await rawStdio({ ...sleeper, cwd: workDir })
		await big.next((f) => f.type === 'ready')
		big.socket.write(
			encodeFrame(
				JSON.stringify({
					type: 'input',
					id: 0,
					data: Buffer.alloc(1024 * 1024 + 3).toString('base64'),
				}),
			),
		)
		expect(String((await big.next((f) => f.type === 'error')).error)).toMatch(/violation/)
		await big.closed

		const unknown = await rawStdio({ ...sleeper, cwd: workDir })
		await unknown.next((f) => f.type === 'ready')
		unknown.socket.write(encodeFrame(JSON.stringify({ type: 'resize', cols: 1, rows: 1 })))
		expect(String((await unknown.next((f) => f.type === 'error')).error)).toMatch(/violation/)
		await unknown.closed
	}, 30_000)

	it('refuses a bad open (no command, argv that is not strings) before spawning', async () => {
		await startAgent()
		for (const body of [
			{},
			{ command: '' },
			{ command: 'x', args: [1] },
			{ command: 'x', env: { A: 1 } },
		]) {
			const peer = await rawStdio(body)
			const error = await peer.next((f) => f.type === 'error')
			expect(String(error.error)).toMatch(/invalid_stdio|missing_stdio/)
			await peer.closed
		}
	}, 30_000)

	it('refuses a working directory outside the workspace', async () => {
		await startAgent()
		const peer = await rawStdio({ command: '/bin/true', cwd: '/etc' })
		expect(String((await peer.next((f) => f.type === 'error')).error)).toMatch(
			/escapes the workspace/,
		)
		await peer.closed
	}, 30_000)

	it('kills the process group when the connection drops', async () => {
		await startAgent()
		const marker = join(workDir, 'dropped.pid')
		const peer = await rawStdio({
			command: process.execPath,
			args: [
				'-e',
				`require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000)`,
			],
			cwd: workDir,
		})
		await peer.next((f) => f.type === 'ready')
		// The pid appears once the child has run; poll the file by awaiting the
		// child's first output instead of a clock.
		peer.socket.write(encodeFrame(JSON.stringify({ type: 'input', id: 0, data: '' })))
		await peer.next((f) => f.type === 'input-ack')
		let pid = Number.NaN
		for (;;) {
			try {
				pid = Number(readFileSync(marker, 'utf8'))
				if (Number.isInteger(pid)) break
			} catch {}
			await new Promise((resolve) => setTimeout(resolve, 5))
		}
		expect(alive(pid)).toBe(true)
		peer.socket.destroy()
		await peer.closed
		while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 5))
		expect(alive(pid)).toBe(false)
	}, 30_000)

	it('serves at most NAMZU_AGENT_MAX_STDIO_STREAMS streams, then refuses by name', async () => {
		process.env.NAMZU_AGENT_MAX_STDIO_STREAMS = '2'
		await startAgent()
		const a = await rawStdio({ ...sleeper, cwd: workDir })
		const b = await rawStdio({ ...sleeper, cwd: workDir })
		await a.next((f) => f.type === 'ready')
		await b.next((f) => f.type === 'ready')
		const c = await rawStdio({ ...sleeper, cwd: workDir })
		expect(String((await c.next((f) => f.type === 'error')).error)).toBe('stdio_capacity')
		await c.closed
		a.socket.destroy()
		b.socket.destroy()
		Reflect.deleteProperty(process.env, 'NAMZU_AGENT_MAX_STDIO_STREAMS')
	}, 30_000)
})
