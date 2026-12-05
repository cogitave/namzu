import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PluginLifecycleManager } from '../../../plugin/lifecycle.js'
import { ActivityStore } from '../../../store/activity/memory.js'
import type { ToolManager } from '../../../toolsets/manager.js'
import type { TurnId } from '../../../types/ids/index.js'
import type { PluginHookResult } from '../../../types/plugin/index.js'
import type { ChatCompletionResponse } from '../../../types/provider/index.js'
import type { SessionEvent } from '../../../types/session/index.js'
import type { ToolDefinition } from '../../../types/tool/index.js'
import { generateSessionId } from '../../../utils/id.js'
import type { Logger } from '../../../utils/logger.js'
import type { SessionEventDraft } from '../events.js'
import { ToolExecutor } from '../executor.js'

const SESSION_ID = generateSessionId()

const mockTurnId = '4adf3fdd-2823-4640-be0a-5d21fe28b6d2' as TurnId

function makeLogger(): Logger {
	const stub = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
	}
	return {
		...stub,
		child: vi.fn(() => ({ ...stub, child: vi.fn() })),
	} as unknown as Logger
}

function makeToolRegistry(execute: ToolManager['execute']): ToolManager {
	return {
		execute,
		get: vi.fn(() => undefined),
		has: vi.fn(() => true),
		listNames: vi.fn(() => []),
		availability: vi.fn(() => 'active'),
	} as unknown as ToolManager
}

function makePluginManager(
	executeHooks: PluginLifecycleManager['executeHooks'],
): PluginLifecycleManager {
	return { executeHooks } as unknown as PluginLifecycleManager
}

function buildResponse(toolName: string, args: object): ChatCompletionResponse {
	return {
		message: {
			role: 'assistant',
			content: null,
			toolCalls: [
				{
					id: 'call_1',
					type: 'function',
					function: { name: toolName, arguments: JSON.stringify(args) },
				},
			],
		},
		finishReason: 'tool_calls',
		usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
	} as ChatCompletionResponse
}

describe('ToolExecutor plugin hooks', () => {
	let activityStore: ActivityStore
	let emitted: SessionEvent[]
	let emitEvent: (e: SessionEventDraft) => Promise<void>

	beforeEach(() => {
		activityStore = new ActivityStore(mockTurnId, {
			enabled: true,
			trackToolCalls: true,
			trackLlmTurns: true,
		})
		emitted = []
		emitEvent = async (e) => {
			emitted.push(e as SessionEvent)
		}
	})

	it('continues normally when no pluginManager is configured', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'ok' })))
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		const batch = await exec.executeBatch(buildResponse('echo', { msg: 'hi' }))
		expect(batch.results[0]?.output).toBe('ok')
	})

	it('journals a label-only view for a call with no diff, beside the live result', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'big output' })))
		vi.mocked(tools.get).mockReturnValue({
			presentCall: () => ({ kind: 'generic', label: 'Add task · x', presentation: 'activity' }),
		} as unknown as ToolDefinition)
		const executor = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await executor.executeBatch(buildResponse('echo', {}))
		const completed = emitted.find((event) => event.type === 'tool_completed')
		if (completed?.type !== 'tool_completed') throw new Error('no completion')
		expect(completed.presentation).toBeUndefined()
		expect(completed.savedPresentation).toEqual({
			kind: 'generic',
			label: 'Add task · x',
			presentation: 'activity',
		})
	})

	it('keeps the saved label when the output was truncated', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'x'.repeat(5000) })))
		vi.mocked(tools.get).mockReturnValue({
			presentCall: () => ({ kind: 'generic', label: 'Read big.log' }),
		} as unknown as ToolDefinition)
		const executor = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				maxToolOutputChars: 100,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await executor.executeBatch(buildResponse('echo', {}))
		const completed = emitted.find((event) => event.type === 'tool_completed')
		if (completed?.type !== 'tool_completed') throw new Error('no completion')
		expect(completed.outputTruncated).toBe(true)
		expect(completed.presentation).toBeUndefined()
		expect(completed.savedPresentation).toEqual({ kind: 'generic', label: 'Read big.log' })
	})

	it.each(['visible', 'redacted', 'oversized', 'throws'] as const)(
		'bounds completed diff presentation: %s',
		async (mode) => {
			const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'ok' })))
			const view = {
				kind: 'diff' as const,
				path: 'x',
				before: '',
				after: mode === 'oversized' ? 'x'.repeat(2000) : 'new\n',
			}
			vi.mocked(tools.get).mockReturnValue({
				presentResult: () => {
					if (mode === 'throws') throw new Error('presentation failed')
					return view
				},
			} as unknown as ToolDefinition)
			const pluginManager = makePluginManager(async (event) =>
				event === 'post_tool_use' && mode === 'redacted'
					? ([{ action: 'replace', output: '[redacted]' }] as PluginHookResult[])
					: [],
			)
			const executor = new ToolExecutor(
				{
					sessionId: SESSION_ID,
					tools,
					turnId: mockTurnId,
					workingDirectory: '/tmp',
					permissionMode: 'auto',
					env: {},
					abortSignal: new AbortController().signal,
					maxToolOutputChars: 1000,
					pluginManager,
				},
				activityStore,
				emitEvent,
				makeLogger(),
			)
			const batch = await executor.executeBatch(buildResponse('echo', {}))
			expect(batch.results[0]?.isError).not.toBe(true)
			const completed = emitted.find((event) => event.type === 'tool_completed')
			expect(completed?.type).toBe('tool_completed')
			if (completed?.type !== 'tool_completed') return
			expect(completed.presentation).toEqual(mode === 'visible' ? view : undefined)
		},
	)

	it.each([
		[
			'a terminal view carrying a pane fallback',
			{ kind: 'terminal', output: 'ok', paneFallback: { reason: 'no-window' } },
			true,
		],
		['a plain terminal view', { kind: 'terminal', output: 'ok' }, false],
	] as const)('carries %s live only when it names a pane fallback', async (_name, view, live) => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'ok' })))
		vi.mocked(tools.get).mockReturnValue({
			presentResult: () => view,
		} as unknown as ToolDefinition)
		const executor = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await executor.executeBatch(buildResponse('echo', {}))
		const completed = emitted.find((event) => event.type === 'tool_completed')
		if (completed?.type !== 'tool_completed') throw new Error('no completion')
		expect(completed.presentation).toEqual(live ? view : undefined)
	})

	it.each([
		[
			'a cancellation',
			{ kind: 'generic', label: 'Cancelled — nothing was saved', outcome: 'cancelled' },
			true,
		],
		['any other view of a failure', { kind: 'generic', label: 'boom' }, false],
	] as const)(
		'carries %s of a failed call only when it is the person’s No',
		async (_name, view, carried) => {
			const tools = makeToolRegistry(
				vi.fn(async () => ({ success: false, output: '', error: 'The operator cancelled' })),
			)
			vi.mocked(tools.get).mockReturnValue({
				presentResult: () => view,
			} as unknown as ToolDefinition)
			const executor = new ToolExecutor(
				{
					sessionId: SESSION_ID,
					tools,
					turnId: mockTurnId,
					workingDirectory: '/tmp',
					permissionMode: 'auto',
					env: {},
					abortSignal: new AbortController().signal,
				},
				activityStore,
				emitEvent,
				makeLogger(),
			)
			await executor.executeBatch(buildResponse('echo', {}))
			const completed = emitted.find((event) => event.type === 'tool_completed')
			if (completed?.type !== 'tool_completed') throw new Error('no tool_completed')
			expect(completed.isError).toBe(true)
			expect(completed.presentation).toEqual(carried ? view : undefined)
		},
	)

	it('preserves tool stdout/stderr when a tool exits unsuccessfully', async () => {
		const tools = makeToolRegistry(
			vi.fn(async () => ({
				success: false,
				output: 'STDOUT:\npartial result\n\nSTDERR:\nboom',
				error: 'Command exited with code 1',
			})),
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)

		const batch = await exec.executeBatch(buildResponse('bash', { command: 'false' }))
		expect(batch.results[0]?.output).toContain('STDOUT:\npartial result')
		expect(batch.results[0]?.output).toContain('STDERR:\nboom')
		expect(batch.results[0]?.output).toContain('Error: Command exited with code 1')

		const completed = emitted.find((e) => e.type === 'tool_completed')
		expect(completed).toMatchObject({
			type: 'tool_completed',
			toolName: 'bash',
			result: expect.stringContaining('STDOUT:\npartial result'),
			isError: true,
		})
	})

	it('replaces input on pre_tool_use modify', async () => {
		const executeMock = vi.fn(async () => ({ success: true, output: 'ok' }))
		const tools = makeToolRegistry(executeMock)
		const pluginManager = makePluginManager(async (event) =>
			event === 'pre_tool_use'
				? ([{ action: 'modify', input: { replaced: true } }] as PluginHookResult[])
				: [],
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await exec.executeBatch(buildResponse('echo', { original: true }))
		expect(executeMock).toHaveBeenCalledWith('echo', { replaced: true }, expect.any(Object))
	})

	it('skips registry execution and synthesizes output on pre_tool_use skip', async () => {
		const executeMock = vi.fn(async () => ({
			success: true,
			output: 'should-not-run',
		}))
		const tools = makeToolRegistry(executeMock)
		const pluginManager = makePluginManager(async (event) =>
			event === 'pre_tool_use'
				? ([{ action: 'skip', reason: 'policy' }] as PluginHookResult[])
				: [],
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		const batch = await exec.executeBatch(buildResponse('echo', {}))
		expect(executeMock).not.toHaveBeenCalled()
		expect(batch.results[0]?.output).toBe('Tool echo skipped by plugin: policy')
	})

	it('overrides post_tool_use output on error action', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'raw' })))
		const pluginManager = makePluginManager(async (event) =>
			event === 'post_tool_use'
				? ([{ action: 'error', message: 'rejected' }] as PluginHookResult[])
				: [],
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		const batch = await exec.executeBatch(buildResponse('echo', {}))
		expect(batch.results[0]?.output).toBe('Error: rejected')
	})

	it('applies the model-visible budget after a post_tool_use override', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'raw' })))
		const pluginManager = makePluginManager(async (event) =>
			event === 'post_tool_use'
				? ([{ action: 'replace', output: 'x'.repeat(10_000) }] as PluginHookResult[])
				: [],
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager,
				maxToolOutputChars: 128,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)

		const batch = await exec.executeBatch(buildResponse('echo', {}))
		expect(batch.results[0]?.output.length).toBeLessThanOrEqual(128)
		expect(batch.results[0]?.output).not.toBe('x'.repeat(10_000))
	})

	it('does not spill raw output that a post_tool_use hook replaced', async () => {
		const root = await mkdtemp(join(tmpdir(), 'namzu-post-hook-budget-'))
		const spillDir = join(root, 'tool-output')
		try {
			const secret = 'secret-before-redaction-'.repeat(1_000)
			const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: secret })))
			const pluginManager = makePluginManager(async (event) =>
				event === 'post_tool_use'
					? ([{ action: 'replace', output: '[redacted]' }] as PluginHookResult[])
					: [],
			)
			const exec = new ToolExecutor(
				{
					sessionId: SESSION_ID,
					tools,
					turnId: mockTurnId,
					workingDirectory: root,
					permissionMode: 'auto',
					env: {},
					abortSignal: new AbortController().signal,
					pluginManager,
					maxToolOutputChars: 128,
					toolOutputDir: spillDir,
				},
				activityStore,
				emitEvent,
				makeLogger(),
			)

			const batch = await exec.executeBatch(buildResponse('echo', {}))

			expect(batch.results[0]?.output).toBe('[redacted]')
			await expect(access(spillDir)).rejects.toMatchObject({ code: 'ENOENT' })
		} finally {
			await rm(root, { recursive: true, force: true })
		}
	})

	it('takes the last of several pre_tool_use rewrites, each hook seeing the original and then the rewrite', async () => {
		const seenInputs: unknown[] = []
		const executeMock = vi.fn(async (_name, input) => {
			seenInputs.push(input)
			return { success: true, output: 'ok' }
		})
		const tools = makeToolRegistry(executeMock)
		const handlers = [
			async (ctx: any) => {
				seenInputs.push(['hook1-saw', ctx.toolInput])
				return { action: 'modify', input: { step: 1 } } as PluginHookResult
			},
			async (ctx: any) => {
				seenInputs.push(['hook2-saw', ctx.toolInput])
				return { action: 'modify', input: { step: 2 } } as PluginHookResult
			},
		]
		// Real PluginLifecycleManager so the modify-threading path is exercised end-to-end.
		const { PluginLifecycleManager } = await import('../../../plugin/lifecycle.js')
		const realManager = new PluginLifecycleManager({
			pluginRegistry: {} as any,
			scopeRoots: { project: process.cwd(), user: process.cwd() },
			log: makeLogger(),
		})
		// Through the real registration path, so the entries are the ones
		// dispatch actually receives.
		realManager.registerHook('p1' as any, {
			event: 'pre_tool_use',
			handler: handlers[0] as any,
		})
		realManager.registerHook('p2' as any, {
			event: 'pre_tool_use',
			handler: handlers[1] as any,
		})

		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager: realManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await exec.executeBatch(buildResponse('echo', { original: true }))
		expect(seenInputs).toEqual([
			['hook1-saw', { original: true }],
			['hook2-saw', { original: true }],
			['hook1-saw', { step: 2 }],
			['hook2-saw', { step: 2 }],
			{ step: 2 },
		])
	})

	it('carries the rewritten input into a synthetic skip outcome (modify beside skip)', async () => {
		const executeMock = vi.fn(async () => ({
			success: true,
			output: 'should-not-run',
		}))
		const tools = makeToolRegistry(executeMock)
		const { PluginLifecycleManager } = await import('../../../plugin/lifecycle.js')
		const realManager = new PluginLifecycleManager({
			pluginRegistry: {} as any,
			scopeRoots: { project: process.cwd(), user: process.cwd() },
			log: makeLogger(),
		})
		const seenInputs: unknown[] = []
		realManager.registerHook('p1' as any, {
			event: 'pre_tool_use',
			handler: (async (ctx: any) => {
				seenInputs.push(['hook1', ctx.toolInput])
				return { action: 'modify', input: { patched: true } }
			}) as any,
		})
		realManager.registerHook('p2' as any, {
			event: 'pre_tool_use',
			handler: (async (ctx: any) => {
				seenInputs.push(['hook2', ctx.toolInput])
				return { action: 'skip', reason: 'after patch' }
			}) as any,
		})

		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager: realManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		const batch = await exec.executeBatch(buildResponse('echo', { original: true }))
		expect(executeMock).not.toHaveBeenCalled()
		expect(batch.results[0]?.output).toBe('Tool echo skipped by plugin: after patch')
		expect(seenInputs).toEqual([
			['hook1', { original: true }],
			['hook2', { original: true }],
		])
		// Synthetic tool_executing event should carry the modified input, not the original.
		const executingEvent = emitted.find((e) => e.type === 'tool_executing')
		expect(executingEvent).toMatchObject({
			type: 'tool_executing',
			toolName: 'echo',
			input: { patched: true },
		})
	})

	it('throws on pre_tool_use retry misuse', async () => {
		const tools = makeToolRegistry(vi.fn(async () => ({ success: true, output: 'ok' })))
		const pluginManager = makePluginManager(async (event) =>
			event === 'pre_tool_use' ? ([{ action: 'retry' }] as PluginHookResult[]) : [],
		)
		const exec = new ToolExecutor(
			{
				sessionId: SESSION_ID,
				tools,
				turnId: mockTurnId,
				workingDirectory: '/tmp',
				permissionMode: 'auto',
				env: {},
				abortSignal: new AbortController().signal,
				pluginManager,
			},
			activityStore,
			emitEvent,
			makeLogger(),
		)
		await expect(exec.executeBatch(buildResponse('echo', {}))).rejects.toThrow(
			/unsupported action 'retry'/,
		)
	})
})
