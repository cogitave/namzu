import { afterEach, describe, expect, it, vi } from 'vitest'

import { MCP_TOOL_DEADLINE_SLACK_MS } from '../../../constants/mcp/index.js'
import type {
	MCPClientConfig,
	MCPJsonRpcMessage,
	MCPToolDefinition,
	MCPTransport,
	MCPTransportUnion,
} from '../../../types/connector/index.js'
import { mcpToolToToolDefinition } from '../adapter.js'
import { MCPClient } from '../client.js'
import { createMcpEraCache } from '../era.js'

const REQUEST_TIMEOUT = 1000
const TOOL_TIMEOUT = 200_000

interface Harness {
	readonly client: MCPClient
	readonly sent: MCPJsonRpcMessage[]
	/** Deliver a frame from the server. */
	serve(message: MCPJsonRpcMessage): void
}

function harness(config: Partial<MCPClientConfig> = {}): Harness {
	const sent: MCPJsonRpcMessage[] = []
	let receive: ((message: MCPJsonRpcMessage) => void) | undefined
	const transport: MCPTransport = {
		connect: async () => {},
		close: async () => {},
		isConnected: () => true,
		send: (message) => {
			sent.push(message)
			if (message.method === 'server/discover') {
				receive?.({ jsonrpc: '2.0', id: message.id, result: {} })
			} else if (message.method === 'initialize') {
				receive?.({
					jsonrpc: '2.0',
					id: message.id,
					result: {
						protocolVersion: '2024-11-05',
						serverInfo: { name: 'fixture' },
						capabilities: { tools: {} },
					},
				})
			} else if (message.method === 'tools/call' || message.method === 'tools/list') {
				// A request the server never answers on its own.
				return new Promise<void>(() => {})
			}
			return Promise.resolve()
		},
		onMessage: (handler) => {
			receive = handler
		},
		onClose: () => {},
		onError: () => {},
	}
	const client = new MCPClient({
		serverName: 'fixture',
		transport: { type: 'stdio', command: 'unused' } as MCPTransportUnion,
		eraCache: createMcpEraCache(),
		requestTimeoutMs: REQUEST_TIMEOUT,
		...config,
	})
	;(client as unknown as { transport: MCPTransport }).transport = transport
	return { client, sent, serve: (message) => receive?.(message) }
}

/** connect() settles on real timers; the deadline under test runs on the fake clock. */
async function connect(h: Harness): Promise<void> {
	vi.useRealTimers()
	await h.client.connect()
	vi.useFakeTimers()
	h.sent.length = 0
}

function settle<T>(promise: Promise<T>) {
	return promise.then(
		(value) => ({ value }),
		(error: Error) => ({ error }),
	)
}

describe('a tool call deadline of its own', () => {
	afterEach(() => {
		vi.useRealTimers()
	})

	it('unset: a tool call is cut at the request deadline, as before', async () => {
		const h = harness()
		await connect(h)
		const outcome = settle(h.client.callTool('slow', {}))
		await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT)
		expect(((await outcome) as { error: Error }).error.message).toContain(
			`timed out after ${REQUEST_TIMEOUT}ms`,
		)
		expect(h.client.getToolCallWindowMs()).toBeUndefined()
	})

	it('set: a call outlives the request deadline and is cut at its own', async () => {
		const h = harness({ toolCallTimeoutMs: TOOL_TIMEOUT })
		await connect(h)
		const outcome = settle(h.client.callTool('slow', {}))
		await vi.advanceTimersByTimeAsync(TOOL_TIMEOUT - 1)
		expect(h.sent.some((m) => m.method === 'notifications/cancelled')).toBe(false)
		await vi.advanceTimersByTimeAsync(1)
		expect(((await outcome) as { error: Error }).error.message).toContain(
			`timed out after ${TOOL_TIMEOUT}ms`,
		)
		expect(h.client.getToolCallWindowMs()).toBe(TOOL_TIMEOUT)
	})

	it('set: other requests keep the request deadline', async () => {
		const h = harness({ toolCallTimeoutMs: TOOL_TIMEOUT })
		await connect(h)
		const outcome = settle(h.client.listTools())
		await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT)
		expect(((await outcome) as { error: Error }).error.message).toContain(
			`timed out after ${REQUEST_TIMEOUT}ms`,
		)
	})

	it('set: the person can still stop a call at once', async () => {
		const h = harness({ toolCallTimeoutMs: TOOL_TIMEOUT })
		await connect(h)
		const controller = new AbortController()
		const outcome = settle(h.client.callTool('slow', {}, { signal: controller.signal }))
		await vi.advanceTimersByTimeAsync(5_000)
		controller.abort(new Error('stopped'))
		expect(((await outcome) as { error: Error }).error.message).toBe('stopped')
		expect(h.sent.some((m) => m.method === 'notifications/cancelled')).toBe(true)
		expect(vi.getTimerCount()).toBe(0)
	})

	it('refuses a value that is not a usable timer delay', () => {
		expect(() => harness({ toolCallTimeoutMs: 0 })).toThrow(/toolCallTimeoutMs/)
		expect(() => harness({ toolCallTimeoutMs: 2 ** 31 })).toThrow(/toolCallTimeoutMs/)
	})

	it('the bridged tool carries the executor deadline that follows it', () => {
		const tool: MCPToolDefinition = {
			name: 'slow',
			inputSchema: { type: 'object', properties: {} },
		}
		const raised = mcpToolToToolDefinition(
			tool,
			harness({ toolCallTimeoutMs: TOOL_TIMEOUT }).client,
			'fixture',
		)
		expect(raised.timeoutMs).toBe(TOOL_TIMEOUT + MCP_TOOL_DEADLINE_SLACK_MS)
		const plain = mcpToolToToolDefinition(tool, harness().client, 'fixture')
		expect(plain.timeoutMs).toBeUndefined()
	})
})

describe('roots', () => {
	const roots = () => [{ uri: 'file:///work/app', name: 'app' }]

	it('declares the capability on the handshake only when roots are given', async () => {
		for (const [config, declared] of [
			[{ roots }, true],
			[{}, false],
		] as const) {
			const h = harness(config)
			await h.client.connect()
			const init = h.sent.find((m) => m.method === 'initialize')
			const caps = (init?.params as { capabilities: { roots?: unknown } }).capabilities
			expect(caps.roots).toEqual(declared ? { listChanged: true } : undefined)
		}
	})

	it('answers roots/list with the current folders', async () => {
		let current = [{ uri: 'file:///work/app', name: 'app' }]
		const h = harness({ roots: () => current })
		await h.client.connect()
		h.sent.length = 0
		h.serve({ jsonrpc: '2.0', id: 'r1', method: 'roots/list' })
		current = [...current, { uri: 'file:///work/lib', name: 'lib' }]
		h.serve({ jsonrpc: '2.0', id: 'r2', method: 'roots/list' })
		await Promise.resolve()
		const replies = h.sent.filter((m) => m.id === 'r1' || m.id === 'r2')
		expect(replies[0]?.result).toEqual({ roots: [{ uri: 'file:///work/app', name: 'app' }] })
		expect((replies[1]?.result as { roots: unknown[] }).roots).toHaveLength(2)
	})

	it('without roots the request is still refused as an unknown method', async () => {
		const h = harness()
		await h.client.connect()
		h.sent.length = 0
		h.serve({ jsonrpc: '2.0', id: 'r1', method: 'roots/list' })
		await Promise.resolve()
		expect(h.sent.find((m) => m.id === 'r1')?.error?.code).toBe(-32601)
		h.client.notifyRootsChanged()
		expect(h.sent.some((m) => m.method === 'notifications/roots/list_changed')).toBe(false)
	})

	it('tells the server when the folders change', async () => {
		const h = harness({ roots })
		await h.client.connect()
		h.sent.length = 0
		h.client.notifyRootsChanged()
		await Promise.resolve()
		expect(h.sent.some((m) => m.method === 'notifications/roots/list_changed')).toBe(true)
	})
})
