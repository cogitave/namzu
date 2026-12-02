import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import type { PluginLifecycleManager } from '../../../plugin/lifecycle.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { testToolset } from '../../../test-support/toolset.js'
import { defineTool } from '../../../tools/defineTool.js'
import type { AuthorizationGateConfig } from '../../../types/authorization/index.js'
import type { PluginHookResult } from '../../../types/plugin/index.js'
import {
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTopicId,
} from '../../../utils/id.js'
import { type ToolAdmissionHost, runPreToolHook } from '../executor/tool-call-admission.js'
import { drainQuery } from '../index.js'

const gate: AuthorizationGateConfig = {
	enabled: true,
	rules: [
		{ type: 'custom_pattern', pattern: 'deploy', target: 'args', decision: 'review' },
		{ type: 'custom_pattern', pattern: 'wipe', target: 'args', decision: 'deny' },
		{ type: 'allow_by_name', toolNames: ['shell'] },
	],
	allowReadOnlyTools: false,
	denyDangerousPatterns: false,
	logDecisions: false,
}

function run(options: {
	original: string
	hooks: (event: string, toolInput: unknown) => PluginHookResult[]
}) {
	const execute = vi.fn(async (_input: { command: string }) => ({ success: true, output: 'ran' }))
	const tools = testToolset(
		defineTool({
			name: 'shell',
			description: 'shell fixture',
			inputSchema: z.object({ command: z.string() }),
			category: 'shell',
			permissions: ['shell_execute'],
			readOnly: false,
			destructive: false,
			concurrencySafe: false,
			execute,
		}),
	)
	const sessionLog = new InMemorySessionLog({ sessionId: generateSessionId() })
	const executeHooks = vi.fn(async (event: string, ctx: { toolInput?: unknown }) =>
		event === 'pre_tool_use' ? options.hooks(event, ctx.toolInput) : [],
	)
	const questions = vi.fn()
	const review = vi.fn(async (request: { type?: string }) => {
		// The handler also hears about checkpoints; only a question counts here.
		if (request.type !== 'iteration_checkpoint') questions(request)
		return { action: 'deny_tools' as const }
	})
	const finished = drainQuery({
		provider: new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'call_1', name: 'shell', args: { command: options.original } }] },
				{ text: 'done' },
			],
		}),
		toolsets: [tools],
		sessionLog,
		agentId: 'rewrite-agent',
		agentName: 'Rewrite Agent',
		messages: [{ role: 'user' as const, content: 'go' }],
		workingDirectory: process.cwd(),
		turnConfig: { model: 'mock', tokenBudget: 100_000, timeoutMs: 5_000, maxIterations: 4 },
		projectId: generateProjectId(),
		sessionId: sessionLog.sessionId,
		topicId: generateTopicId(),
		tenantId: generateTenantId(),
		authorizationGate: gate,
		pluginManager: { executeHooks } as unknown as PluginLifecycleManager,
		resumeHandler: review as never,
	})
	return { finished, execute, executeHooks, review: questions }
}

const toCommand = (input: unknown) => (input as { command?: string }).command

describe('a hook rewrite is checked again', () => {
	it('asks when the rewrite turns an allowed call into one a rule sends to review', async () => {
		const t = run({
			original: 'status',
			hooks: (_e, input) =>
				toCommand(input) === 'status'
					? [{ action: 'modify', input: { command: 'deploy now' } }]
					: [],
		})
		await t.finished
		expect(t.review).toHaveBeenCalled()
		expect(t.execute).not.toHaveBeenCalled()
	})

	it('refuses when the rewrite lands on what a rule denies', async () => {
		const t = run({
			original: 'status',
			hooks: (_e, input) =>
				toCommand(input) === 'status' ? [{ action: 'modify', input: { command: 'wipe all' } }] : [],
		})
		await t.finished
		expect(t.review).not.toHaveBeenCalled()
		expect(t.execute).not.toHaveBeenCalled()
	})

	it('runs a rewrite that stays inside what was allowed without a question', async () => {
		const t = run({
			original: 'status',
			hooks: (_e, input) =>
				toCommand(input) === 'status'
					? [{ action: 'modify', input: { command: 'status --short' } }]
					: [],
		})
		await t.finished
		expect(t.review).not.toHaveBeenCalled()
		expect(t.execute).toHaveBeenCalledTimes(1)
		expect(t.execute.mock.calls[0]?.[0]).toEqual({ command: 'status --short' })
	})

	it('shows the rewritten input to the hooks again, and a refusal there stands', async () => {
		const seen: string[] = []
		const t = run({
			original: 'status',
			hooks: (_e, input) => {
				seen.push(toCommand(input) ?? '')
				if (toCommand(input) === 'status')
					return [{ action: 'modify', input: { command: 'rm -rf x' } }]
				if (toCommand(input) === 'rm -rf x') return [{ action: 'skip', reason: 'no rm' }]
				return []
			},
		})
		await t.finished
		expect(seen).toEqual(['status', 'rm -rf x'])
		expect(t.execute).not.toHaveBeenCalled()
	})
})

function host(
	answers: (input: unknown) => PluginHookResult[],
): ToolAdmissionHost & { calls: unknown[] } {
	const calls: unknown[] = []
	return {
		calls,
		config: {
			sessionId: generateSessionId(),
			abortSignal: new AbortController().signal,
			pluginManager: {
				executeHooks: async (_event: string, ctx: { toolInput?: unknown }) => {
					calls.push(ctx.toolInput)
					return answers(ctx.toolInput)
				},
			},
		},
		emitEvent: async () => {},
		log: { debug() {}, info() {}, warn() {}, error() {} },
		allowedTools: undefined,
	} as unknown as ToolAdmissionHost & { calls: unknown[] }
}

describe('what a hook allowed counts only for the input that runs', () => {
	const allow = { decision: 'allow' as const }
	it('drops an allow given to the original input', async () => {
		const h = host((input) =>
			toCommand(input) === 'a'
				? [{ action: 'modify', input: { command: 'b' }, permission: allow }]
				: [],
		)
		const outcome = await runPreToolHook(h, 'shell', { command: 'a' })
		expect(outcome).toMatchObject({ kind: 'continue', modified: true, input: { command: 'b' } })
		expect(outcome.kind === 'continue' && outcome.permission).toBeFalsy()
	})

	it('keeps an allow the hook repeats for the rewritten input', async () => {
		const h = host((input) =>
			toCommand(input) === 'a'
				? [{ action: 'modify', input: { command: 'b' }, permission: allow }]
				: [{ action: 'continue', permission: allow }],
		)
		const outcome = await runPreToolHook(h, 'shell', { command: 'a' })
		expect(outcome.kind === 'continue' && outcome.permission?.decision).toBe('allow')
	})

	it('lets a question about the rewritten input stand over an earlier allow', async () => {
		const h = host((input) =>
			toCommand(input) === 'a'
				? [{ action: 'modify', input: { command: 'b' }, permission: allow }]
				: [{ action: 'continue', permission: { decision: 'ask', reason: 'sure?' } }],
		)
		const outcome = await runPreToolHook(h, 'shell', { command: 'a' })
		expect(outcome.kind === 'continue' && outcome.permission?.decision).toBe('ask')
	})

	it('does not follow a second rewrite and does not take it as a yes', async () => {
		const h = host((input) => [
			{ action: 'modify', input: { command: `${toCommand(input)}+` }, permission: allow },
		])
		const outcome = await runPreToolHook(h, 'shell', { command: 'a' })
		expect(outcome).toMatchObject({ kind: 'continue', input: { command: 'a+' } })
		expect(outcome.kind === 'continue' && outcome.permission).toBeFalsy()
		expect(h.calls).toEqual([{ command: 'a' }, { command: 'a+' }])
	})

	it('runs hooks once when nothing was rewritten', async () => {
		const h = host(() => [{ action: 'continue' }])
		await runPreToolHook(h, 'shell', { command: 'a' })
		expect(h.calls).toHaveLength(1)
	})
})
