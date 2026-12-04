import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import type { PluginLifecycleManager } from '../../plugin/lifecycle.js'
import { MockLLMProvider } from '../../provider/mock.js'
import { testToolset } from '../../test-support/toolset.js'
import type { AgentTaskContext } from '../../types/agent/task.js'
import type { PluginHookEvent } from '../../types/plugin/index.js'
import type { MockTurn } from '../../types/provider/index.js'
import { SupervisorAgent } from '../SupervisorAgent.js'

/**
 * A supervisor is the one agent whose job is delegation, and it built its
 * query parameters from a hand-listed literal that named neither the hook
 * manager nor the cap on end-of-turn refusals. So registered hooks never ran
 * on its turns and a `turn_end` hook that always refused was bounded only by
 * `maxIterations`.
 */

type Answer = { action: 'skip'; reason: string } | { action: 'continue' }

function hookManager(answer: (event: PluginHookEvent, nth: number) => Answer): {
	manager: PluginLifecycleManager
	asked: { event: PluginHookEvent; toolName?: string }[]
} {
	const asked: { event: PluginHookEvent; toolName?: string }[] = []
	const manager = {
		toolsets: [],
		promptContributions: [],
		executeHooks: async (
			event: PluginHookEvent,
			ctx: { toolName?: string },
			emit?: (e: unknown) => Promise<void>,
		) => {
			if (event !== 'pre_tool_use' && event !== 'turn_end') return []
			asked.push({ event, ...(ctx.toolName ? { toolName: ctx.toolName } : {}) })
			const result = answer(event, asked.length)
			await emit?.({
				type: 'plugin_hook_completed',
				sessionId: 'x',
				pluginId: 'gate',
				hookEvent: event,
				result,
			})
			return [result]
		},
	} as unknown as PluginLifecycleManager
	return { manager, asked }
}

function spawnSpy() {
	const contexts: AgentTaskContext[] = []
	const manager = {
		sendMessage: vi.fn(async (_o: unknown, context: AgentTaskContext) => {
			contexts.push(context)
			return {
				taskId: '5f5d0823-8327-45fd-a288-bf8fd5f45f91',
				status: 'completed',
				result: {
					sessionId: '4721e070-5ba2-425a-bf5a-8cc927907e9a',
					turnId: '0199a3c2-7c1e-7b4a-9d2f-5e6a7b8c9d0e',
					status: 'completed',
					usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
					cost: { totalCost: 0 },
					iterations: 1,
					durationMs: 1,
					messages: [],
					result: 'worker done',
				},
			}
		}),
		await: vi.fn(async () => undefined),
		getInstance: vi.fn(() => undefined),
		cancel: vi.fn(),
		dispose: vi.fn(),
		on: vi.fn(),
		off: vi.fn(),
	}
	return { contexts, manager }
}

async function runSupervisor(opts: {
	turns: MockTurn[]
	pluginManager?: PluginLifecycleManager
	maxHookRefusals?: number
}) {
	const ran = vi.fn()
	const { contexts, manager } = spawnSpy()
	const agent = new SupervisorAgent({
		id: 'supervisor',
		name: 'Supervisor',
		version: '1',
		category: 'test',
		description: 'coordinates workers',
	})
	const provider = new MockLLMProvider({ turns: opts.turns })
	const result = await agent.run(
		{
			messages: [{ role: 'user', content: 'go', timestamp: 1 }],
			workingDirectory: await mkdtemp(join(tmpdir(), 'namzu-sup-')),
		},
		{
			provider,
			agentIds: ['worker'],
			agentManager: manager,
			toolsets: [
				testToolset({
					name: 'probe',
					description: 'probe',
					inputSchema: z.object({}),
					execute: async () => {
						ran()
						return { success: true, output: 'ok' }
					},
				}),
			],
			systemPrompt: 'You coordinate.',
			model: 'mock-model',
			tokenBudget: 1_000_000,
			timeoutMs: 30_000,
			maxIterations: 40,
			sessionId: '8b71f555-ab2b-4a78-be42-3109378b5888',
			topicId: '18fd1af5-acfa-402d-b733-693691c1820e',
			projectId: 'f00d2464-af09-4609-99e5-79def1ea043d',
			tenantId: '17621f97-7a3a-4a70-b704-29f1441d224b',
			...(opts.pluginManager ? { pluginManager: opts.pluginManager } : {}),
			...(opts.maxHookRefusals !== undefined ? { maxHookRefusals: opts.maxHookRefusals } : {}),
		} as never,
	)
	return { result, provider, ran, contexts }
}

const probeCall: MockTurn = { toolCalls: [{ id: 'p1', name: 'probe', rawArguments: '{}' }] }

describe('a supervisor forwards the hook manager and the refusal cap', () => {
	it('lets a pre_tool_use hook see the call and run it when the hook continues', async () => {
		const { manager, asked } = hookManager(() => ({ action: 'continue' }))
		const { ran } = await runSupervisor({
			turns: [probeCall, { text: 'done' }],
			pluginManager: manager,
		})
		expect(asked.some((a) => a.event === 'pre_tool_use' && a.toolName === 'probe')).toBe(true)
		expect(ran).toHaveBeenCalledTimes(1)
	})

	it('stops the call when the hook answers with a refusal', async () => {
		const { manager, asked } = hookManager((event) =>
			event === 'pre_tool_use' ? { action: 'skip', reason: 'no probing' } : { action: 'continue' },
		)
		const { ran } = await runSupervisor({
			turns: [probeCall, { text: 'done' }],
			pluginManager: manager,
		})
		expect(asked.some((a) => a.event === 'pre_tool_use' && a.toolName === 'probe')).toBe(true)
		expect(ran).not.toHaveBeenCalled()
	})

	it('adds at most one extra iteration when maxHookRefusals is 1', async () => {
		const { manager, asked } = hookManager((event) =>
			event === 'turn_end' ? { action: 'skip', reason: 'not yet' } : { action: 'continue' },
		)
		const { provider } = await runSupervisor({
			turns: Array.from({ length: 20 }, (_, i) => ({ text: `say ${i}` })),
			pluginManager: manager,
			maxHookRefusals: 1,
		})
		expect(provider.requests.length).toBe(2)
		expect(asked.filter((a) => a.event === 'turn_end').length).toBe(2)
	})

	it('hands the manager to the context its workers are spawned with', async () => {
		const { manager } = hookManager(() => ({ action: 'continue' }))
		const { contexts } = await runSupervisor({
			turns: [
				{
					toolCalls: [
						{
							id: 'c1',
							name: 'create_task',
							rawArguments: JSON.stringify({
								agent_id: 'worker',
								prompt: 'do the thing',
								description: 'a task',
							}),
						},
					],
				},
				{ text: 'all done' },
			],
			pluginManager: manager,
		})
		expect(contexts.length).toBeGreaterThan(0)
		expect(contexts[0]?.pluginManager).toBe(manager)
	})
})
