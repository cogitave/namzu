/**
 * The real way a watch listens: the shipped MCP client against a REAL child
 * process speaking JSON-RPC over stdio. The server counts its reads, answers
 * each with `read-<n>`, and after each tells the client about its resource
 * (and about another one the client never asked for). Nothing waits on a
 * clock: a test awaits the notification itself.
 */

import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	type McpServerSpec,
	type McpServersConfig,
	connectMcpServers,
} from '../../integrations/mcp/servers.js'
import { mcpWatchConnector } from '../watch/connector.js'
import { serverSpecDigest } from '../watch/server.js'
import { type Sandbox, confirmedJob, sandbox } from './fixtures.js'

const URI = 'tickets://open'

const SERVER = `
let buf = ''
let reads = 0
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i)
    buf = buf.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: msg.params.protocolVersion,
        serverInfo: { name: 'tickets', version: '1' },
        capabilities: { tools: {}, resources: { subscribe: true } },
      }})
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } })
    } else if (msg.method === 'resources/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { resources: [{ uri: '${URI}', name: 'open' }] } })
    } else if (msg.method === 'resources/read') {
      reads++
      send({ jsonrpc: '2.0', id: msg.id, result: { contents: [{ uri: msg.params.uri, text: 'read-' + reads }] } })
      send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: 'other://x' } })
      send({ jsonrpc: '2.0', method: 'notifications/resources/updated', params: { uri: '${URI}' } })
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n') }
`

let sb: Sandbox
let dir: string
let spec: McpServerSpec

beforeEach(() => {
	sb = sandbox()
	dir = mkdtempSync(join(tmpdir(), 'namzu-watch-'))
	const script = join(dir, 'server.cjs')
	writeFileSync(script, SERVER)
	spec = { command: process.execPath, args: [script] }
})
afterEach(() => {
	sb.cleanup()
	removeTempDir(dir)
})

function jobFor(watched: McpServerSpec, server = 'tickets') {
	return confirmedJob(sb, {
		watch: {
			server,
			uri: URI,
			serverDigest: serverSpecDigest(watched),
			serverSummary: 'runs the test server',
		},
		when: '',
	})
}

const hooks = () => ({ onUpdate: vi.fn(), onLost: vi.fn() })

describe('watching through the MCP client', () => {
	it('hears an update of the resource it asked for, and only that one, and reads what changed', async () => {
		const job = jobFor(spec)
		let heard = (): void => {}
		const updated = new Promise<void>((resolve) => {
			heard = resolve
		})
		const h = { onUpdate: () => heard(), onLost: vi.fn() }
		const connector = mcpWatchConnector({ servers: () => ({ tickets: spec }) as McpServersConfig })
		const opened = await connector.open(job, h)
		expect(opened.ok).toBe(true)
		if (!opened.ok) return
		expect(await opened.handle.read()).toBe('read-1')
		await updated
		expect(await opened.handle.read()).toBe('read-2')
		await opened.handle.stop()
		expect(h.onLost).not.toHaveBeenCalled()
	})

	it('refuses a resource the server does not list, before subscribing', async () => {
		const connection = await connectMcpServers({ tickets: spec }, { cwd: dir })
		const h = hooks()
		const result = await connection.watchResource('tickets', 'tickets://not-listed', h)
		expect(result).toMatchObject({ ok: false, reason: expect.stringContaining('does not list') })
		await connection.close()
	})

	it('refuses a server that asks for approval before use: nobody can answer for a watch', async () => {
		const connection = await connectMcpServers(
			{ tickets: { ...spec, requireApproval: true } },
			{ cwd: dir },
		)
		const result = await connection.watchResource('tickets', URI, hooks())
		expect(result).toMatchObject({
			ok: false,
			reason: expect.stringContaining('asks for approval'),
		})
		await connection.close()
	})

	it('refuses a server that is not connected', async () => {
		const connection = await connectMcpServers({ tickets: spec }, { cwd: dir })
		await connection.close()
		expect(await connection.watchResource('tickets', URI, hooks())).toMatchObject({
			ok: false,
			reason: expect.stringContaining('not connected'),
		})
		expect(await connection.watchResource('nope', URI, hooks())).toMatchObject({ ok: false })
	})
})

describe('a read', () => {
	it('carries a deadline, so a server that never answers cannot hold the watch', async () => {
		const job = jobFor(spec)
		const signals: (AbortSignal | undefined)[] = []
		const fake = {
			failed: [],
			watchResource: async () => ({ ok: true as const, stop: async () => {} }),
			readResource: async (_s: string, _u: string, signal?: AbortSignal) => {
				signals.push(signal)
				return 'text'
			},
			close: async () => {},
		}
		const connector = mcpWatchConnector({
			servers: () => ({ tickets: spec }) as McpServersConfig,
			connect: (async () => fake) as never,
		})
		const opened = await connector.open(job, hooks())
		if (!opened.ok) throw new Error(opened.reason)
		expect(await opened.handle.read()).toBe('text')
		expect(signals[0]).toBeInstanceOf(AbortSignal)
		expect(signals[0]?.aborted).toBe(false)
	})
})

describe('the server that was confirmed', () => {
	it('is not connected at all when its definition changed since the confirmation', async () => {
		const job = jobFor(spec)
		const connect = vi.fn(connectMcpServers)
		const changed: McpServerSpec = { ...spec, args: [...(spec.args ?? []), '--other'] }
		const connector = mcpWatchConnector({
			servers: () => ({ tickets: changed }) as McpServersConfig,
			connect,
		})
		const opened = await connector.open(job, hooks())
		expect(opened).toMatchObject({
			ok: false,
			reason: expect.stringContaining('not the one that was confirmed'),
		})
		expect(connect).not.toHaveBeenCalled()
	})

	it('is not connected when the folder no longer configures it', async () => {
		const job = jobFor(spec)
		const connect = vi.fn(connectMcpServers)
		const connector = mcpWatchConnector({ servers: () => ({}), connect })
		expect(await connector.open(job, hooks())).toMatchObject({
			ok: false,
			reason: expect.stringContaining('no longer configured'),
		})
		expect(connect).not.toHaveBeenCalled()
	})

	it('says why when the configuration cannot be read', async () => {
		const job = jobFor(spec)
		const connector = mcpWatchConnector({
			servers: () => {
				throw new Error('bad json')
			},
		})
		expect(await connector.open(job, hooks())).toMatchObject({
			ok: false,
			reason: expect.stringContaining('bad json'),
		})
	})
})
