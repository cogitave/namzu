import { describe, expect, it } from 'vitest'

import { ACP_CLIENT_REQUESTS, ACP_PERMISSION_CAPABILITY } from '../../../constants/acp/index.js'
import { HostCommandRegistry } from '../../../registry/command/index.js'
import { createToolPresenter } from '../../../registry/tool/presentation.js'
import { ToolManager } from '../../../toolsets/manager.js'
import type { MCPJsonRpcMessage, MCPTransport } from '../../../types/connector/mcp.js'
import { ACPServer } from '../server.js'

function pair() {
	const sent: MCPJsonRpcMessage[] = []
	let handler: ((m: MCPJsonRpcMessage) => void) | undefined
	const transport: MCPTransport = {
		connect: async () => {},
		close: async () => {},
		send: async (m) => {
			sent.push(m)
		},
		onMessage: (h) => {
			handler = h
		},
		onClose: () => {},
		onError: () => {},
		isConnected: () => true,
	}
	return { sent, transport, deliver: (m: MCPJsonRpcMessage) => handler?.(m) }
}

const settle = () => new Promise((resolve) => setImmediate(resolve))

/**
 * A question the agent takes back while the turn goes on (the person wrote a message instead of
 * answering) must come down on the client too: the server says so with `$/cancel_request`, naming
 * the request it sent, and an answer that arrives later is ignored. A turn that is stopped sends no
 * such notice: the stop settles the client's cards itself, and says which actions never ran.
 */

/** A server whose one prompt asks the person about a call and waits for what comes of it. */
async function asking() {
	const wire = pair()
	const closing = new AbortController()
	const box: { asked?: Promise<unknown> } = {}
	const server = new ACPServer({
		transport: wire.transport,
		gateway: {
			prompt: async ({ ask, sessionId }) => {
				box.asked = ask({
					sessionId,
					signal: closing.signal,
					toolCalls: [{ id: 'toolu_1', name: 'bash', input: {}, isDestructive: false }],
				}).catch((error: unknown) => error)
				await box.asked
				return { stopReason: 'end_turn' }
			},
		},
		commands: new HostCommandRegistry(),
		presenter: createToolPresenter(new ToolManager({ toolsets: [], messages: () => [] })),
		agentInfo: { name: 'namzu', version: '0.0.0-test' },
		newSessionId: () => '8940a870-873a-4868-ac8a-17f6cbfe540e',
	})
	await server.start()
	wire.deliver({
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: { capabilities: [ACP_PERMISSION_CAPABILITY] },
	})
	await settle()
	wire.deliver({ jsonrpc: '2.0', id: 2, method: 'session/new', params: {} })
	await settle()
	const sessionId = (wire.sent.find((m) => m.id === 2)?.result as { sessionId: string }).sessionId
	wire.deliver({
		jsonrpc: '2.0',
		id: 3,
		method: 'session/prompt',
		params: { sessionId, prompt: 'go' },
	})
	await settle()
	await settle()
	const request = wire.sent.find((m) => m.method === ACP_CLIENT_REQUESTS.REQUEST_PERMISSION)
	expect(request?.id).toBeDefined()
	return { wire, closing, box, request, sessionId }
}

describe('a permission request the agent withdraws', () => {
	it('is cancelled on the wire, and the asker gets the abort', async () => {
		const { wire, closing, box, request } = await asking()
		expect(wire.sent.some((m) => m.method === '$/cancel_request')).toBe(false)

		closing.abort(new Error('closed by a message'))
		await settle()
		await settle()

		const cancel = wire.sent.find((m) => m.method === '$/cancel_request')
		expect(cancel?.params).toEqual({ requestId: request?.id })
		expect(await box.asked).toBeInstanceOf(Error)
		// A late answer to the cancelled request is dropped, not applied.
		wire.deliver({ jsonrpc: '2.0', id: request?.id as string, result: { outcome: 'approve' } })
		await settle()
	})

	it('is not announced as withdrawn when the turn was stopped', async () => {
		const { wire, box, sessionId } = await asking()
		wire.deliver({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } })
		await settle()
		await settle()
		expect(await box.asked).toBeInstanceOf(Error)
		expect(wire.sent.some((m) => m.method === '$/cancel_request')).toBe(false)
	})
})
