import { describe, expect, it, vi } from 'vitest'

import { MCP_MODERN_VERSIONS } from '../../../constants/mcp/index.js'
import { BackgroundJobRegistry, bindOwner } from '../../../runtime/jobs/registry.js'
import type {
	MCPJsonRpcMessage,
	MCPTransport,
	MCPTransportUnion,
} from '../../../types/connector/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { mcpToolToToolDefinition } from '../adapter.js'
import { MCPClient } from '../client.js'
import { createMcpEraCache } from '../era.js'
import { MCP_TASKS_EXTENSION } from '../tasks.js'

type Answer = (message: MCPJsonRpcMessage) => unknown

/** A complete 1x1 PNG, so an image block passes admission. */
const PNG_1X1 =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** Take this owner's only job slot with work that never ends. */
function startHeldJob(jobs: ReturnType<typeof bindOwner>): void {
	const start = jobs.startExternal
	if (!start) throw new Error('the test registry cannot hold external work')
	start({ command: 'held' })
}

interface ServerOptions {
	readonly tasks?: boolean | 'inline'
	readonly answers?: Readonly<Record<string, Answer>>
}

/**
 * A server that speaks the 2026-07-28 era and awards the tasks extension, so
 * a `tools/call` can be answered with a handle. Each method's answer is the
 * test's to shape; the default is one completed task carrying `the answer`.
 */
function server(options: ServerOptions = {}) {
	const sent: MCPJsonRpcMessage[] = []
	let onMessage: ((m: MCPJsonRpcMessage) => void) | undefined
	const answers: Record<string, Answer> = {
		'server/discover': () => ({
			supportedVersions: [...MCP_MODERN_VERSIONS],
			capabilities: { extensions: { [MCP_TASKS_EXTENSION]: {} } },
		}),
		'tools/call': () => ({
			resultType: 'task',
			taskId: 'T-1',
			status: 'working',
			statusMessage: 'indexing',
			pollIntervalMs: 100,
		}),
		'tasks/get': () => ({
			taskId: 'T-1',
			status: 'completed',
			result: { content: [{ type: 'text', text: 'the answer' }] },
		}),
		...options.answers,
	}
	const transport: MCPTransport = {
		connect: async () => {},
		close: async () => {},
		isConnected: () => true,
		send: async (message) => {
			sent.push(message)
			const answer = message.method === undefined ? undefined : answers[message.method]
			if (!answer) return
			queueMicrotask(() =>
				onMessage?.({
					jsonrpc: '2.0',
					id: message.id,
					result: answer(message),
				} as MCPJsonRpcMessage),
			)
		},
		onMessage: (handler) => {
			onMessage = handler
		},
		onClose: () => {},
		onError: () => {},
	}
	const client = new MCPClient({
		serverName: 'svc',
		transport: { type: 'stdio', command: 'noop' } as MCPTransportUnion,
		eraCache: createMcpEraCache(),
		...(options.tasks !== undefined ? { tasks: options.tasks } : {}),
	})
	;(client as unknown as { transport: MCPTransport }).transport = transport
	return { client, sent }
}

async function connected(options: ServerOptions = {}) {
	const built = server(options)
	await built.client.connect()
	built.sent.length = 0
	return built
}

function toolFor(client: MCPClient) {
	return mcpToolToToolDefinition({ name: 'long', inputSchema: { type: 'object' } }, client, 'svc')
}

describe('an MCP task inside a tool call runs as a background job', () => {
	it('registers the job at once and puts the task result in its output', async () => {
		vi.useFakeTimers()
		try {
			const { client, sent } = await connected()
			const registry = new BackgroundJobRegistry()
			const jobs = bindOwner(registry, 'turn-1')

			const result = await toolFor(client).execute({ q: 1 }, {
				backgroundJobs: jobs,
			} as unknown as ToolContext)

			// The call returned with a job, not with the server's result.
			expect(result.success).toBe(true)
			expect(result.output).toContain('is running as background job')
			const started = jobs.list()
			expect(started).toHaveLength(1)
			expect(started[0]).toMatchObject({ command: 'mcp svc/long', status: 'running' })
			expect(sent.some((m) => m.method === 'tasks/get')).toBe(false)

			await vi.advanceTimersByTimeAsync(150)

			const job = registry.get(started[0]?.id ?? '')
			expect(job).toMatchObject({ status: 'exited', exitCode: 0 })
			expect(registry.read(job.id).chunk).toContain('the answer')
		} finally {
			vi.useRealTimers()
		}
	})

	it('cancels the server task when the job is killed', async () => {
		vi.useFakeTimers()
		try {
			const { client, sent } = await connected({
				answers: {
					'tasks/get': () => ({ taskId: 'T-1', status: 'working', pollIntervalMs: 100 }),
				},
			})
			const registry = new BackgroundJobRegistry()
			const jobs = bindOwner(registry, 'turn-1')

			await toolFor(client).execute({}, { backgroundJobs: jobs } as unknown as ToolContext)
			const job = jobs.list()[0]
			if (!job) throw new Error('no job was registered')
			await vi.advanceTimersByTimeAsync(150)

			const stopped = await registry.kill(job.id)
			await vi.advanceTimersByTimeAsync(0)

			expect(stopped.status).toBe('killed')
			// One cancellation, not two: the stop aborts the follow and the
			// follow's own loop is what tells the server.
			expect(sent.filter((m) => m.method === 'tasks/cancel')).toHaveLength(1)
		} finally {
			vi.useRealTimers()
		}
	})

	it('cancels the task and says so when the host has no room for a job', async () => {
		vi.useFakeTimers()
		try {
			const { client, sent } = await connected()
			// The owner's only job slot is taken, so registering the task fails
			// after the server has already started it.
			const registry = new BackgroundJobRegistry({ maxJobsPerOwner: 1 })
			const jobs = bindOwner(registry, 'turn-1')
			startHeldJob(jobs)

			const result = await toolFor(client).execute({}, {
				backgroundJobs: jobs,
			} as unknown as ToolContext)
			await vi.advanceTimersByTimeAsync(0)

			expect(result.success).toBe(false)
			expect(result.error).toContain('could not keep it as a background job')
			expect(result.error).toContain('may already have started work')
			expect(sent.filter((m) => m.method === 'tasks/cancel')).toHaveLength(1)
		} finally {
			vi.useRealTimers()
		}
	})

	it('puts a result made only of an image into the job output', async () => {
		vi.useFakeTimers()
		try {
			const { client } = await connected({
				answers: {
					'tasks/get': () => ({
						taskId: 'T-1',
						status: 'completed',
						result: { content: [{ type: 'image', data: PNG_1X1, mimeType: 'image/png' }] },
					}),
				},
			})
			const registry = new BackgroundJobRegistry()
			const jobs = bindOwner(registry, 'turn-1')

			await toolFor(client).execute({}, { backgroundJobs: jobs } as unknown as ToolContext)
			const job = jobs.list()[0]
			if (!job) throw new Error('no job was registered')
			await vi.advanceTimersByTimeAsync(150)

			const read = registry.read(job.id)
			expect(registry.get(job.id)).toMatchObject({ status: 'exited', exitCode: 0 })
			// The block text cannot carry is in the output in a form the model
			// can read back, not silently dropped for an empty success.
			expect(read.chunk).toContain('image/png')
			expect(read.chunk).toContain(PNG_1X1)
		} finally {
			vi.useRealTimers()
		}
	})

	it('settles the job when the completed result is not a tool result', async () => {
		vi.useFakeTimers()
		try {
			const { client } = await connected({
				answers: {
					'tasks/get': () => ({
						taskId: 'T-1',
						status: 'completed',
						result: { content: 'not a block list' },
					}),
				},
			})
			const registry = new BackgroundJobRegistry()
			const jobs = bindOwner(registry, 'turn-1')

			await toolFor(client).execute({}, { backgroundJobs: jobs } as unknown as ToolContext)
			const job = jobs.list()[0]
			if (!job) throw new Error('no job was registered')
			await vi.advanceTimersByTimeAsync(150)

			expect(registry.get(job.id)).toMatchObject({ status: 'exited', exitCode: 1 })
			expect(registry.read(job.id).chunk).toContain('is not a tool result')
		} finally {
			vi.useRealTimers()
		}
	})

	it('waits inside the call when the server asks for the inline handling', async () => {
		vi.useFakeTimers()
		try {
			const { client } = await connected({ tasks: 'inline' })
			const registry = new BackgroundJobRegistry()
			const jobs = bindOwner(registry, 'turn-1')

			const started = toolFor(client).execute({}, {
				backgroundJobs: jobs,
			} as unknown as ToolContext)
			await vi.advanceTimersByTimeAsync(150)
			const result = await started

			expect(result.success).toBe(true)
			expect(result.output).toContain('the answer')
			expect(jobs.list()).toHaveLength(0)
		} finally {
			vi.useRealTimers()
		}
	})
})
