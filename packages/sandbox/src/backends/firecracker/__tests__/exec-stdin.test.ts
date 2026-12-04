/**
 * `SandboxExecOptions.stdin` over the framed agent: the bytes reach the real
 * guest-agent's process, stdin is closed after them, input over the bound is
 * refused before anything is dialled, and the abort and output rules of the
 * ordinary exec still hold.
 */

import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { type Server, type Socket, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SANDBOX_EXEC_STDIN_MAX_BYTES, SandboxExecStdinError } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { VsockAgentTransport } from '../transport.js'
import { localIpcPath } from './fixtures/ipc-path.js'

const IS_WINDOWS = process.platform === 'win32'
const require_ = createRequire(import.meta.url)

interface AgentModule {
	handleConnection(socket: Socket): void
}

let workDir: string
let sockPath: string
let server: Server | undefined
let agent: AgentModule
let connections = 0
const live = new Set<Socket>()

beforeEach(async () => {
	workDir = mkdtempSync(join(tmpdir(), 'fc-stdin-test-'))
	sockPath = localIpcPath(workDir)
	process.env.NAMZU_SANDBOX_WORKSPACE = workDir
	process.env.NAMZU_AGENT_CANCEL_GRACE_MS = '50'
	process.env.NAMZU_AGENT_CANCEL_CONFIRM_TIMEOUT_MS = '1000'
	// biome-ignore lint/performance/noDelete: must remove the var, not set "undefined".
	delete process.env.NAMZU_SANDBOX_READ_ROOTS
	// biome-ignore lint/performance/noDelete: must remove the var, not set "undefined".
	delete process.env.NAMZU_SANDBOX_WRITE_ROOTS
	delete require_.cache[require_.resolve('../../../../agent/agent.cjs')]
	agent = require_('../../../../agent/agent.cjs') as AgentModule
	connections = 0
	server = createServer((socket) => {
		connections += 1
		live.add(socket)
		socket.once('close', () => live.delete(socket))
		agent.handleConnection(socket)
	})
	await new Promise<void>((resolve, reject) => {
		server?.on('error', reject)
		server?.listen(sockPath, () => resolve())
	})
})

afterEach(async () => {
	for (const socket of live) socket.destroy()
	live.clear()
	const closing = server
	server = undefined
	if (closing) await new Promise<void>((resolve) => closing.close(() => resolve()))
	rmSync(workDir, { recursive: true, force: true })
	// biome-ignore lint/performance/noDelete: restore module-level test configuration.
	delete process.env.NAMZU_AGENT_CANCEL_GRACE_MS
	// biome-ignore lint/performance/noDelete: restore module-level test configuration.
	delete process.env.NAMZU_AGENT_CANCEL_CONFIRM_TIMEOUT_MS
})

describe.skipIf(IS_WINDOWS)('exec with stdin over the framed agent', () => {
	it('delivers the bytes to the process and closes stdin after them', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		// `cat` only exits when its stdin reaches end-of-file, so finishing at all
		// shows the stream was closed; the echo shows every byte arrived.
		const text = 'first line\nsecond line, with ünïcode and a snowman ☃\n'
		const result = await transport.exec('/bin/cat', [], { stdin: text })
		expect(result.exitCode).toBe(0)
		expect(result.stdout).toBe(text)
	})

	it('gives a command with no stdin option an empty, closed stdin as before', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		const result = await transport.exec('/bin/cat', [])
		expect(result.exitCode).toBe(0)
		expect(result.stdout).toBe('')
	})

	it('accepts input of exactly the bound', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		const text = 'a'.repeat(SANDBOX_EXEC_STDIN_MAX_BYTES)
		const result = await transport.exec('/usr/bin/wc', ['-c'], { stdin: text })
		expect(result.stdout.trim()).toBe(String(SANDBOX_EXEC_STDIN_MAX_BYTES))
	})

	it('refuses input over the bound before anything is dialled', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		const text = 'a'.repeat(SANDBOX_EXEC_STDIN_MAX_BYTES + 1)
		await expect(transport.exec('/bin/cat', [], { stdin: text })).rejects.toMatchObject({
			name: 'SandboxExecStdinError',
			reason: 'too-large',
		})
		expect(connections).toBe(0)
	})

	it('counts the bound in UTF-8 bytes, not characters', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		// Half the bound in characters, but two bytes each plus one.
		const text = 'é'.repeat(SANDBOX_EXEC_STDIN_MAX_BYTES / 2 + 1)
		await expect(transport.exec('/bin/cat', [], { stdin: text })).rejects.toBeInstanceOf(
			SandboxExecStdinError,
		)
		expect(connections).toBe(0)
	})

	it('does not dial when the signal is already aborted', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		const controller = new AbortController()
		controller.abort(new Error('stopped'))
		const result = await transport.exec('/bin/cat', [], { stdin: 'x', signal: controller.signal })
		expect(result.exitCode).not.toBe(0)
		expect(connections).toBe(0)
	})

	it('still stops a running command on abort and streams its output', async () => {
		const transport = new VsockAgentTransport({ kind: 'unix', path: sockPath })
		const controller = new AbortController()
		let seen = ''
		let ready: (() => void) | undefined
		const readyPromise = new Promise<void>((resolve) => {
			ready = resolve
		})
		const running = transport.exec(
			'/bin/sh',
			['-c', 'cat; echo ready; while :; do sleep 1; done'],
			{
				stdin: 'hello\n',
				signal: controller.signal,
				onOutput: (chunk) => {
					seen += chunk.data
					if (seen.includes('ready')) ready?.()
				},
			},
		)
		await readyPromise
		expect(seen).toContain('hello')
		controller.abort(new Error('operator cancelled'))
		await expect(running).resolves.toMatchObject({ timedOut: false })
	})
})
