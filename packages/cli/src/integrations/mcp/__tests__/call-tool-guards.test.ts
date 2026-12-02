/**
 * `McpConnection.callTool`, the door an `mcp_tool` hook goes through.
 *
 * Real child processes speaking JSON-RPC over stdio, as in
 * `start-in-background.test.ts`. The server appends one line to a log file for
 * every `tools/call` it receives, so "no call was made" is read from the file,
 * never from how long anything took.
 */

import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { removeTempDir } from '../../../__fixtures__/temp-dir.js'

import { type McpConnection, startMcpServers } from '../servers.js'

let dir: string
let log: string
const open: McpConnection[] = []

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'namzu-mcp-call-'))
	log = join(dir, 'calls.log')
})

afterEach(async () => {
	await Promise.all(open.splice(0).map((connection) => connection.close()))
	removeTempDir(dir)
})

/** Offers `open`, `purge` and `boom`; records every call; `boom` answers with an error. */
const SERVER = `
const fs = require('node:fs')
let buf = ''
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
        capabilities: { tools: {} },
      }})
    } else if (msg.method === 'tools/list') {
      const schema = { type: 'object', properties: {} }
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        { name: 'open', description: 'Open a ticket', inputSchema: schema },
        { name: 'purge', description: 'Delete all tickets', inputSchema: schema },
        { name: 'boom', description: 'Always fails', inputSchema: schema },
      ]}})
    } else if (msg.method === 'tools/call') {
      fs.appendFileSync(process.argv[2], JSON.stringify({ name: msg.params.name, arguments: msg.params.arguments }) + '\\n')
      const failing = msg.params.name === 'boom'
      send({ jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: failing ? 'it broke' : 'ticket ' + JSON.stringify(msg.params.arguments) }],
        ...(failing ? { isError: true } : {}),
      }})
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
function send(o) { process.stdout.write(JSON.stringify(o) + '\\n') }
`

const serverPath = (): string => {
	const path = join(dir, 'tickets.js')
	writeFileSync(path, SERVER)
	return path
}

const spec = (extra: Record<string, unknown> = {}) => ({
	command: process.execPath,
	args: [serverPath(), log],
	...extra,
})

const start = async (servers: Record<string, unknown>): Promise<McpConnection> => {
	const connection = startMcpServers(servers as Parameters<typeof startMcpServers>[0], {
		cwd: dir,
	})
	open.push(connection)
	await connection.ready
	return connection
}

const calls = (): { name: string; arguments: unknown }[] =>
	existsSync(log)
		? readFileSync(log, 'utf8')
				.split('\n')
				.filter(Boolean)
				.map((line) => JSON.parse(line))
		: []

describe('McpConnection.callTool', () => {
	it('reaches the server with the tool name and the arguments it was given', async () => {
		const connection = await start({ tickets: spec() })
		const answer = await connection.callTool('tickets', 'open', { title: 'leak', count: 2 })
		expect(answer).toMatchObject({ ok: true })
		expect(answer?.output).toContain('"title":"leak"')
		expect(calls()).toEqual([{ name: 'open', arguments: { title: 'leak', count: 2 } }])
	}, 30_000)

	it('reports a failing tool as not ok, with the server error, instead of throwing', async () => {
		const connection = await start({ tickets: spec() })
		const answer = await connection.callTool('tickets', 'boom', {})
		expect(answer?.ok).toBe(false)
		expect(`${answer?.output}${answer?.error ?? ''}`).toContain('it broke')
		expect(calls()).toHaveLength(1)
	}, 30_000)

	it('makes no call to a server that is not connected', async () => {
		const connection = await start({
			gone: { command: join(dir, 'no-such-program-here') },
			tickets: spec(),
		})
		expect(connection.current().failed.map((entry) => entry.name)).toEqual(['gone'])
		expect(await connection.callTool('gone', 'open', {})).toBeUndefined()
		expect(await connection.callTool('nobody', 'open', {})).toBeUndefined()
		expect(calls()).toEqual([])
	}, 30_000)

	it('makes no call after the connection was closed', async () => {
		const connection = await start({ tickets: spec() })
		await connection.close()
		expect(await connection.callTool('tickets', 'open', {})).toBeUndefined()
		expect(calls()).toEqual([])
	}, 30_000)

	it('refuses a tool the server deny list names, and one its allow list leaves out', async () => {
		const denying = await start({ tickets: spec({ deny: ['purge'] }) })
		expect(await denying.callTool('tickets', 'purge', {})).toBeUndefined()
		expect(await denying.callTool('tickets', 'open', {})).toMatchObject({ ok: true })
		expect(calls().map((call) => call.name)).toEqual(['open'])
	}, 30_000)

	it('refuses a tool its allow list leaves out', async () => {
		const allowing = await start({ tickets: spec({ allow: ['open'] }) })
		expect(await allowing.callTool('tickets', 'boom', {})).toBeUndefined()
		expect(await allowing.callTool('tickets', 'purge', {})).toBeUndefined()
		expect(calls()).toEqual([])
		expect(await allowing.callTool('tickets', 'open', {})).toMatchObject({ ok: true })
		expect(calls().map((call) => call.name)).toEqual(['open'])
	}, 30_000)

	it('refuses a tool the deny list names even when the allow list admits it', async () => {
		const connection = await start({ tickets: spec({ allow: ['open', 'purge'], deny: ['purge'] }) })
		expect(await connection.callTool('tickets', 'purge', {})).toBeUndefined()
		expect(calls()).toEqual([])
	}, 30_000)

	it('does not call a server that asks for approval before use', async () => {
		const connection = await start({ tickets: spec({ requireApproval: true }) })
		expect(await connection.callTool('tickets', 'open', { title: 'x' })).toBeUndefined()
		expect(calls()).toEqual([])
	}, 30_000)
})
