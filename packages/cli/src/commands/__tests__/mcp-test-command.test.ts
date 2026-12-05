import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ToolManager } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import { approveProjectMcpServers } from '../../integrations/mcp/project-approval.js'
import { connectMcpServers } from '../../integrations/mcp/servers.js'
import * as mcp from '../../integrations/mcp/servers.js'
import { safeTestReason } from '../mcp.js'

const initialCwd = process.cwd()
const origins: Server[] = []
let root: string
let home: string
let project: string
let stdout: string
let stderr: string

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-mcp-test-'))
	home = join(root, 'home')
	project = join(root, 'project')
	mkdirSync(home)
	mkdirSync(project)
	process.chdir(project)
	vi.stubEnv('NAMZU_HOME', home)
	stdout = ''
	stderr = ''
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		stdout += String(chunk)
		return true
	})
	vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
		stderr += String(chunk)
		return true
	})
})

afterEach(async () => {
	process.chdir(initialCwd)
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	await Promise.all(
		origins.splice(0).map(
			(server) =>
				new Promise<void>((resolve) => {
					server.closeAllConnections()
					server.close(() => resolve())
				}),
		),
	)
	removeTempDir(root)
})

async function testServer(
	name: string,
	profile?: string,
	trust = true,
): Promise<{
	readonly code: number
	readonly output: Record<string, unknown>
	readonly stderr: string
}> {
	stdout = ''
	stderr = ''
	const code = await runCli({
		argv: [
			'node',
			'namzu',
			'--format',
			'json',
			...(profile ? ['--profile', profile] : []),
			'mcp',
			'test',
			name,
			...(trust ? ['--trust'] : []),
		],
	})
	return { code, output: JSON.parse(stdout) as Record<string, unknown>, stderr }
}

it('refuses an untrusted project before starting its configured command', async () => {
	const marker = join(root, 'server-started')
	const executable = join(root, 'executable.cjs')
	writeFileSync(
		executable,
		`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'started')`,
	)
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({ mcpServers: { local: { command: process.execPath, args: [executable] } } }),
	)

	const result = await testServer('local', undefined, false)
	expect(result.code).toBe(77)
	expect(result.output).toMatchObject({
		name: 'local',
		status: 'unavailable',
		transport: 'invalid',
		toolCount: 0,
		reason: 'project is not trusted; open namzu here or pass --trust for this test',
	})
	expect(existsSync(marker)).toBe(false)
})

it('reports a known project server waiting for a person without starting it', async () => {
	writeFileSync(
		join(project, '.mcp.json'),
		JSON.stringify({
			mcpServers: { files: { command: 'this-server-must-not-start' } },
		}),
	)
	const { code, output } = await testServer('files')
	expect(code).toBe(64)
	expect(output).toMatchObject({ status: 'unavailable', toolCount: 0 })
	expect(output.reason).toContain('this project’s .mcp.json')
	expect(output.reason).toContain('waiting for your approval')
	expect(output.reason).toContain('namzu mcp approve files')
	expect(existsSync(join(home, 'mcp-approvals.json'))).toBe(false)
})

function stdioServer(names: string[]): string {
	return `
let buffer = ''
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let end
  while ((end = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        protocolVersion: msg.params.protocolVersion,
        serverInfo: { name: 'fixture', version: '1' },
        capabilities: { tools: {} },
      }})
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools: ${JSON.stringify(
				names.map((name) => ({
					name,
					inputSchema: { type: 'object', properties: {} },
				})),
			)}}})
    } else if (msg.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: msg.id, result: {
        content: [{ type: 'text', text: msg.params.name }],
      }})
    } else if (msg.id !== undefined) {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
    }
  }
})
function send(value) { process.stdout.write(JSON.stringify(value) + '\\n') }
`
}

it('probes only the selected effective profile server and reports its usable tools', async () => {
	const serverPath = join(root, 'working-server.cjs')
	const siblingPath = join(root, 'sibling.cjs')
	const siblingMarker = join(root, 'sibling-started')
	writeFileSync(serverPath, stdioServer(['first', 'second']))
	writeFileSync(
		siblingPath,
		`require('node:fs').writeFileSync(${JSON.stringify(siblingMarker)}, 'started')`,
	)
	writeFileSync(
		join(home, 'config.yaml'),
		'mcpServers:\n  tickets:\n    command: missing-user-command\n',
	)
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({
			mcpServers: { tickets: { command: 'missing-project-command' } },
			profiles: {
				probe: {
					mcpServers: {
						tickets: { command: process.execPath, args: [serverPath] },
						sibling: { command: process.execPath, args: [siblingPath] },
					},
				},
			},
		}),
	)

	const result = await testServer('tickets', 'probe')
	expect(result.code).toBe(0)
	expect(result.output).toMatchObject({
		name: 'tickets',
		status: 'connected',
		transport: 'stdio',
		toolCount: 2,
		toolNames: ['mcp__tickets__first', 'mcp__tickets__second'],
	})
	expect(result.output).not.toHaveProperty('reason')
	expect(existsSync(siblingMarker)).toBe(false)
})

const TOOL_NAMES = ['echo', 'a.b', 'a_b', 'bad name/slash']

it.each([
	['stdio', 'w_dot'],
	['http', 'w_dot'],
	['http', 'araç界🙂'],
] as const)('admits provider-safe aliases over %s for %s', async (transport, name) => {
	const serverPath = join(root, 'names.cjs')
	writeFileSync(serverPath, stdioServer(TOOL_NAMES))
	if (transport === 'http') {
		vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
			const message = JSON.parse(String(init.body))
			switch (message.method) {
				case 'server/discover':
					return Response.json({
						jsonrpc: '2.0',
						id: message.id,
						error: { code: -32601, message: 'method not found' },
					})
				case 'initialize':
					return respond({
						protocolVersion: message.params.protocolVersion,
						serverInfo: { name: 'fixture', version: '1' },
						capabilities: { tools: {} },
					})
				case 'tools/list':
					return respond({
						tools: TOOL_NAMES.map((name) => ({ name, inputSchema: { type: 'object' } })),
					})
				case 'tools/call':
					return respond({ content: [{ type: 'text', text: message.params.name }] })
			}
			return new Response(null, { status: 202 })

			function respond(result: unknown): Response {
				return Response.json({ jsonrpc: '2.0', id: message.id, result })
			}
		})
	}
	const servers = {
		[name]:
			transport === 'stdio'
				? { command: process.execPath, args: [serverPath] }
				: { url: 'https://fixture.invalid/mcp' },
	}
	writeFileSync(join(project, 'namzu.config.json'), JSON.stringify({ mcpServers: servers }))

	const connection = await connectMcpServers(servers, { cwd: project })
	try {
		const manager = new ToolManager({ toolsets: connection.toolsets, messages: () => [] })
		const prefix = `mcp__${name.replace(/[^a-zA-Z0-9_-]/gu, '_')}__`
		expect(manager.get(`${prefix}echo`)).toBeDefined()
		for (const [alias, original] of [
			['a_b_2', 'a.b'],
			['a_b', 'a_b'],
			['bad_name_slash', 'bad name/slash'],
		]) {
			const tool = manager.get(`${prefix}${alias}`)
			expect(tool).toBeDefined()
			expect(await tool?.execute({}, {} as never)).toMatchObject({
				success: true,
				output: expect.stringContaining(`\n${original}\n`),
			})
		}
		expect(await connection.callTool(name, 'a.b', {})).toMatchObject({ ok: true, output: 'a.b' })
	} finally {
		await connection.close()
	}
	const result = await testServer(name)
	expect(result.code).toBe(0)
	expect(result.output).toMatchObject({ status: 'connected', toolCount: 4 })
	expect(result.output.warning).toEqual(expect.stringContaining(name))
	expect(result.output.warning).toEqual(expect.stringContaining('"a.b"'))
	expect(result.output.warning).toEqual(expect.stringContaining('"bad name/slash"'))
})

it('lists tool and prompt names in text and JSON, apart from resource helpers', async () => {
	writeFileSync(join(home, 'config.yaml'), 'mcpServers:\n  tickets:\n    command: fixture\n')
	const names = ['mcp__tickets__first', 'mcp__tickets__prompt__review']
	const toolset = (names: string[]) => ({ tools: () => names.map((name) => ({ name })) })
	const close = vi.fn(async () => {})
	vi.spyOn(mcp, 'connectMcpServers').mockResolvedValue({
		current: () => ({ connected: [{ name: 'tickets' }], failed: [], pending: [] }),
		toolsets: [toolset(names), toolset(['mcp__tickets__list_resources'])],
		close,
	} as unknown as mcp.McpConnection)

	const json = await testServer('tickets')
	expect(json.code).toBe(0)
	expect(json.output).toMatchObject({ toolNames: names, toolCount: 2, resourceHelperCount: 1 })

	stdout = ''
	const code = await runCli({ argv: ['node', 'namzu', 'mcp', 'test', 'tickets', '--trust'] })
	expect(code).toBe(0)
	expect(stdout.trimEnd().split('\n').slice(1)).toEqual(names.map((name) => `  ${name}`))
	expect(close).toHaveBeenCalledTimes(2)
})

it('keeps usable tools when the server publishes a duplicate or a tool without a schema', async () => {
	const serverPath = join(root, 'mixed-tools.cjs')
	writeFileSync(
		serverPath,
		stdioServer(['first', 'second']).replace(
			'{"name":"second"',
			'{"name":"first","inputSchema":{"type":"object"}},{"name":"no-schema"},{"name":"second"',
		),
	)
	writeFileSync(
		join(home, 'config.yaml'),
		JSON.stringify({
			mcpServers: { mixed: { command: process.execPath, args: [serverPath] } },
		}),
	)
	const result = await testServer('mixed')
	expect(result.code).toBe(0)
	expect(result.output).toMatchObject({ toolCount: 3 })
})

it('distinguishes pending and hidden project server entries', async () => {
	const declared = { shared: { command: 'never-start' } }
	writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: declared }))
	writeFileSync(join(home, 'config.yaml'), 'mcpServers:\n  own:\n    command: never-start\n')
	const pending = await testServer('shared')
	expect(pending.code).toBe(64)
	expect(pending.output.reason).toContain('waiting for your approval')

	approveProjectMcpServers(home, project, declared, ['shared'])
	const hidden = await testServer('own')
	expect(hidden.code).toBe(64)
	expect(hidden.output.reason).toContain('hidden by')
	expect(hidden.output.reason).toContain('.mcp.json')
	const unknown = await testServer('unknown')
	expect(unknown.output.reason).toContain('no server with this name')
})

it('returns a safe, named reason when a local command cannot start', async () => {
	const secret = 'private-command-argument-949'
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({ mcpServers: { broken: { command: join(root, secret) } } }),
	)

	const result = await testServer('broken')
	expect(result.code).not.toBe(0)
	expect(result.output).toMatchObject({
		name: 'broken',
		status: 'unavailable',
		transport: 'stdio',
		toolCount: 0,
		reason:
			'stdio server did not start or closed before the handshake; check command, cwd and server logs',
	})
	expect(`${stdout}${stderr}`).not.toContain(secret)
})

it('reports HTTP 401 without exposing the endpoint query or server body', async () => {
	const secret = 'private-endpoint-token-618'
	const serverName = 'private; echo INJECTED'
	const origin = createServer(async (request, response) => {
		for await (const _chunk of request) {
			// Consume the request before responding, as a real MCP origin does.
		}
		response.writeHead(401, { 'content-type': 'text/plain' }).end(`unauthorized ${secret}`)
	})
	await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve))
	origins.push(origin)
	const endpoint = `http://127.0.0.1:${(origin.address() as AddressInfo).port}/mcp?token=${secret}`
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({ mcpServers: { [serverName]: { url: endpoint } } }),
	)

	const result = await testServer(serverName)
	expect(result.code).not.toBe(0)
	expect(result.output).toMatchObject({
		name: serverName,
		status: 'unavailable',
		transport: 'http',
		toolCount: 0,
		reason: 'HTTP 401: sign in to this server with namzu mcp login <name>',
	})
	expect(`${stdout}${stderr}`).not.toContain(secret)
	expect(result.output.reason).not.toContain('echo INJECTED')
})

it('does not suggest OAuth login for an HTTP endpoint that the login command refuses', () => {
	expect(
		safeTestReason('HTTP 401: authentication required', { url: 'http://remote.example/mcp' }),
	).toBe('HTTP 401: OAuth sign-in requires HTTPS or a loopback endpoint')
	expect(
		safeTestReason('HTTP 401: authentication required', { url: 'https://remote.example/mcp' }),
	).toBe('HTTP 401: sign in to this server with namzu mcp login <name>')
})

it('accepts a connected server with no exposed tools and marks that limit', async () => {
	const origin = createServer(async (request, response) => {
		let body = ''
		for await (const chunk of request) body += String(chunk)
		const message = JSON.parse(body) as { id: number; method: string }
		const result =
			message.method === 'server/discover'
				? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
				: { tools: [] }
		response
			.writeHead(200, { 'content-type': 'application/json' })
			.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
	})
	await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve))
	origins.push(origin)
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({
			mcpServers: {
				empty: { url: `http://127.0.0.1:${(origin.address() as AddressInfo).port}/mcp` },
			},
		}),
	)

	const result = await testServer('empty')
	expect(result.code).toBe(0)
	expect(result.output).toMatchObject({
		name: 'empty',
		status: 'connected',
		transport: 'http',
		toolCount: 0,
		warning: 'No server tools or prompts were exposed.',
	})
})

it('does not count deferred resource helpers as published server tools', async () => {
	const origin = createServer(async (request, response) => {
		let body = ''
		for await (const chunk of request) body += String(chunk)
		const message = JSON.parse(body) as { id: number; method: string }
		const result =
			message.method === 'server/discover'
				? { supportedVersions: ['2026-07-28'], capabilities: { tools: {}, resources: {} } }
				: message.method === 'resources/list'
					? { resources: [] }
					: { tools: [] }
		response
			.writeHead(200, { 'content-type': 'application/json' })
			.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
	})
	await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve))
	origins.push(origin)
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({
			mcpServers: {
				empty: { url: `http://127.0.0.1:${(origin.address() as AddressInfo).port}/mcp` },
			},
		}),
	)

	const result = await testServer('empty')
	expect(result.code).toBe(0)
	expect(result.output).toMatchObject({
		name: 'empty',
		status: 'connected',
		toolCount: 0,
		resourceHelperCount: 2,
		warning: 'No server tools or prompts were exposed.',
	})
	expect(result.output.text).toContain('0 server tools or prompts')
})

it('reports a malformed effective entry instead of dereferencing it', async () => {
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({ mcpServers: { broken: null } }),
	)
	const result = await testServer('broken')
	expect(result.code).not.toBe(0)
	expect(result.output).toMatchObject({
		name: 'broken',
		status: 'unavailable',
		transport: 'invalid',
		toolCount: 0,
		reason: 'server specification must be a mapping',
	})
})

it('names an invalid nested server setting in the test report', async () => {
	writeFileSync(
		join(project, 'namzu.config.json'),
		JSON.stringify({ mcpServers: { broken: { command: process.execPath, args: { bad: true } } } }),
	)
	const result = await testServer('broken')
	expect(result.code).not.toBe(0)
	expect(result.output).toMatchObject({
		name: 'broken',
		status: 'unavailable',
		transport: 'stdio',
		toolCount: 0,
		reason: 'invalid args setting',
	})
})
