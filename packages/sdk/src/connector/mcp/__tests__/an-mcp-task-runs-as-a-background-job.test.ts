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
			const answered = answer(message)
			// An answer shaped as `{ error }` is the server refusing the
			// request; anything else is its result.
			const isError = typeof answered === 'object' && answered !== null && 'error' in answered
			queueMicrotask(() =>
				onMessage?.(
					(isError
						? {
								jsonrpc: '2.0',
								id: message.id,
								error: (answered as { error: MCPJsonRpcMessage['error'] }).error,
							}
						: { jsonrpc: '2.0', id: message.id, result: answered }) as MCPJsonRpcMessage,
				),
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
			expect(result.error).toContain('not confirmed')
			expect(result.error).toContain('may already have started work')
			expect(sent.filter((m) => m.method === 'tasks/cancel')).toHaveLength(1)
		} finally {
			vi.useRealTimers()
		}
	})

	it('still reports an unconfirmed cancellation when the cancel is rejected', async () => {
		vi.useFakeTimers()
		try {
			const { client, sent } = await connected({
				answers: {
					'tasks/cancel': () => ({
						error: { code: -32602, message: 'no such task' },
					}),
				},
			})
			const registry = new BackgroundJobRegistry({ maxJobsPerOwner: 1 })
			const jobs = bindOwner(registry, 'turn-1')
			startHeldJob(jobs)

			const result = await toolFor(client).execute({}, {
				backgroundJobs: jobs,
			} as unknown as ToolContext)
			await vi.advanceTimersByTimeAsync(0)

			// The cancel went out and nothing acknowledged it, so the call
			// must say the task may still be running rather than claim it
			// stopped.
			expect(sent.filter((m) => m.method === 'tasks/cancel')).toHaveLength(1)
			expect(result.success).toBe(false)
			expect(result.error).toContain('Cancellation was requested but is not confirmed')
			expect(result.error).toContain('may still be running')
		} finally {
			vi.useRealTimers()
		}
	})

	it('names an image the job cannot deliver instead of dumping its bytes', async () => {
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
			// Base64 in the job's text is not an image the model can see, and
			// the retained tail can cut it, so the job says what it could not
			// carry rather than shipping bytes as prose.
			expect(read.chunk).toContain('an image (image/png')
			expect(read.chunk).toContain('cannot deliver')
			expect(read.chunk).toContain('tasks: "inline"')
			// The model must not read this as "call it again to get the image":
			// a later call is still backgrounded, so a repeat runs the work
			// again instead of returning the finished task's receipt.
			expect(read.chunk).toContain('later calls on this server are still handed to the background')
			expect(read.chunk).toContain('Calling the tool again does not return it')
			expect(read.chunk).not.toContain(PNG_1X1)
		} finally {
			vi.useRealTimers()
		}
	})

	it('writes a link-only result as the link it is', async () => {
		vi.useFakeTimers()
		try {
			const { client } = await connected({
				answers: {
					'tasks/get': () => ({
						taskId: 'T-1',
						status: 'completed',
						result: {
							content: [
								{
									type: 'resource_link',
									name: 'report.pdf',
									uri: 'https://example.test/report.pdf',
								},
							],
						},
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
			expect(read.chunk).toContain(
				'MCP resource link: report.pdf (https://example.test/report.pdf)',
			)
		} finally {
			vi.useRealTimers()
		}
	})

	it('writes text plus a link once each', async () => {
		vi.useFakeTimers()
		try {
			const { client } = await connected({
				answers: {
					'tasks/get': () => ({
						taskId: 'T-1',
						status: 'completed',
						result: {
							content: [
								{ type: 'text', text: 'the answer' },
								{
									type: 'resource_link',
									name: 'report.pdf',
									uri: 'https://example.test/report.pdf',
								},
							],
						},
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
			// The aggregate output already carries the answer, and the link is
			// in `content` only: each is written once, not twice.
			expect(read.chunk.split('the answer').length - 1).toBe(1)
			expect(
				read.chunk.split('MCP resource link: report.pdf (https://example.test/report.pdf)').length -
					1,
			).toBe(1)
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
