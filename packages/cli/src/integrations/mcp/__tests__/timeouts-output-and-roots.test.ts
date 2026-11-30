/**
 * Global MCP limits and the roots a session offers. Environment values are
 * passed in as a plain record, never read from the real environment; the
 * client is the real SDK one, subclassed only to record what it was built with.
 */

import { pathToFileURL } from 'node:url'
import type { MCPClientConfig } from '@namzu/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

const built: MCPClientConfig[] = []

vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	class RecordingClient extends actual.MCPClient {
		constructor(config: MCPClientConfig) {
			built.push(config)
			super(config)
		}
	}
	return { ...actual, MCPClient: RecordingClient }
})

import { MCP_OUTPUT_CHARS, boundedMcpText, mcpOutputChars } from '../output.js'
import {
	CONNECT_TIMEOUT_MS,
	DEFAULT_MCP_TOOL_TIMEOUT_MS,
	DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS,
	connectDeadlineFor,
	connectMcpServers,
	toolCallTimeoutFor,
} from '../servers.js'

const spec = { command: '/nonexistent/namzu-test-server' }

afterEach(() => {
	built.length = 0
	vi.unstubAllEnvs()
})

describe('how long a tool call may run', () => {
	it('defaults to about 28 hours, well past the executor 120 s default', () => {
		expect(toolCallTimeoutFor(undefined, {})).toBe(DEFAULT_MCP_TOOL_TIMEOUT_MS)
		expect(DEFAULT_MCP_TOOL_TIMEOUT_MS).toBeGreaterThan(120_000)
		expect(DEFAULT_MCP_TOOL_TIMEOUT_MS).toBeLessThanOrEqual(2_147_483_647)
	})

	it('gives a run with nobody at it one hour, and still honours the knobs', () => {
		expect(toolCallTimeoutFor(undefined, {}, true)).toBe(DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS)
		expect(DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS).toBe(3_600_000)
		expect(toolCallTimeoutFor(undefined, { NAMZU_MCP_TOOL_TIMEOUT: '600000' }, true)).toBe(600_000)
		expect(toolCallTimeoutFor(45_000, {}, true)).toBe(45_000)
	})

	it('reaches the client as one hour when the host is unattended', async () => {
		const mcp = await connectMcpServers(
			{ a: { ...spec } },
			{ cwd: process.cwd(), unattended: true },
		)
		await mcp.close()
		expect(built.map((c) => c.toolCallTimeoutMs)).toEqual([DEFAULT_UNATTENDED_MCP_TOOL_TIMEOUT_MS])
	})

	it('follows NAMZU_MCP_TOOL_TIMEOUT, and a bad value is ignored', () => {
		expect(toolCallTimeoutFor(undefined, { NAMZU_MCP_TOOL_TIMEOUT: '600000' })).toBe(600_000)
		for (const bad of ['0', '-5', '1.5', 'soon', '', '99999999999']) {
			expect(toolCallTimeoutFor(undefined, { NAMZU_MCP_TOOL_TIMEOUT: bad })).toBe(
				DEFAULT_MCP_TOOL_TIMEOUT_MS,
			)
		}
	})

	it("a server's own requestTimeoutMs wins over the environment", () => {
		expect(toolCallTimeoutFor(45_000, { NAMZU_MCP_TOOL_TIMEOUT: '600000' })).toBe(45_000)
	})

	it('reaches the client, so the executor window follows it', async () => {
		const mcp = await connectMcpServers(
			{ a: { ...spec }, b: { ...spec, requestTimeoutMs: 300_000 } },
			{ cwd: process.cwd() },
		)
		await mcp.close()
		expect(built.map((c) => c.toolCallTimeoutMs)).toEqual([DEFAULT_MCP_TOOL_TIMEOUT_MS, 300_000])
	})
})

describe('how long a server has to connect', () => {
	it('keeps 10 s unless NAMZU_MCP_TIMEOUT says otherwise', () => {
		expect(connectDeadlineFor({ command: 'x' }, {})).toBe(CONNECT_TIMEOUT_MS)
		expect(connectDeadlineFor({ command: 'x' }, { NAMZU_MCP_TIMEOUT: '30000' })).toBe(30_000)
		expect(connectDeadlineFor({ command: 'x' }, { NAMZU_MCP_TIMEOUT: 'many' })).toBe(
			CONNECT_TIMEOUT_MS,
		)
	})

	it("a server's own connectTimeoutMs wins", () => {
		expect(
			connectDeadlineFor({ command: 'x', connectTimeoutMs: 5_000 }, { NAMZU_MCP_TIMEOUT: '30000' }),
		).toBe(5_000)
	})
})

describe('the size of one result', () => {
	it('defaults to the fixed budget', () => {
		expect(mcpOutputChars({})).toBe(MCP_OUTPUT_CHARS)
	})

	it('follows NAMZU_MAX_MCP_OUTPUT_CHARS within its bounds, and a bad value is ignored', () => {
		expect(mcpOutputChars({ NAMZU_MAX_MCP_OUTPUT_CHARS: '200000' })).toBe(200_000)
		for (const bad of ['999', '0', 'big', '1e5', '50000001', '']) {
			expect(mcpOutputChars({ NAMZU_MAX_MCP_OUTPUT_CHARS: bad })).toBe(MCP_OUTPUT_CHARS)
		}
	})

	it('applies to text bounded in this process', () => {
		const text = 'x'.repeat(50_000)
		expect(boundedMcpText(text)).toHaveLength(MCP_OUTPUT_CHARS)
		vi.stubEnv('NAMZU_MAX_MCP_OUTPUT_CHARS', '100000')
		expect(boundedMcpText(text)).toBe(text)
	})
})

describe('roots', () => {
	it('every server is offered the session folders as file addresses, read live', async () => {
		const folders = ['/work/app']
		const mcp = await connectMcpServers(
			{ a: { ...spec } },
			{ cwd: process.cwd(), roots: () => folders },
		)
		expect(built[0]?.roots?.()).toEqual([{ uri: pathToFileURL('/work/app').href, name: 'app' }])
		folders.push('/work/lib')
		expect(built[0]?.roots?.().map((r) => r.name)).toEqual(['app', 'lib'])
		expect(() => mcp.rootsChanged?.()).not.toThrow()
		await mcp.close()
		expect(() => mcp.rootsChanged?.()).not.toThrow()
	})

	it('without a provider no server declares roots', async () => {
		const mcp = await connectMcpServers({ a: { ...spec } }, { cwd: process.cwd() })
		await mcp.close()
		expect(built[0]).not.toHaveProperty('roots')
	})
})
