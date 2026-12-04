import { describe, expect, it } from 'vitest'

import { EMPTY_TOKEN_USAGE } from '../../../constants/limits.js'
import type { PluginLifecycleManager } from '../../../plugin/lifecycle.js'
import { AgentRegistry } from '../../../registry/agent/definitions.js'
import { DefaultCapacityValidator } from '../../../session/handoff/capacity.js'
import { SessionSummaryMaterializer } from '../../../session/summary/materialize.js'
import { WorkspaceBackendRegistry } from '../../../session/workspace/registry.js'
import { SessionTokenBudget } from '../../../store/budget/index.js'
import { InMemorySessionStore } from '../../../store/session/memory.js'
import { InMemoryTopicStore } from '../../../store/topic/memory.js'
import { fixtureId, fixtureUuid } from '../../../test-support/ids.js'
import type { BaseAgentConfig, BaseAgentResult } from '../../../types/agent/base.js'
import type { Agent } from '../../../types/agent/core.js'
import type { AgentDefinition } from '../../../types/agent/factory.js'
import type { AgentTaskContext } from '../../../types/agent/task.js'
import type { AgentId, TenantId } from '../../../types/ids/index.js'
import type { SummaryId } from '../../../types/session/ids.js'
import { ZERO_COST } from '../../../utils/cost.js'
import { generateSessionId, generateTurnId } from '../../../utils/id.js'
import { TopicManager } from '../../topic/lifecycle.js'
import { AgentManager } from '../lifecycle.js'

/**
 * A supervisor's hook manager reaches the agents it spawns, the way its review
 * handler and its screens do: a child's `configBuilder` cannot forward a field
 * it was never told about, so the manager stamps it. Drives the real
 * `AgentManager` for the reason `the-screens-reach-the-child` states.
 */
const TENANT = '33fc383e-e313-4cb9-b631-111dd8ebaa3f' as TenantId

/** Records the config it is run with, so the assertion is on what shipped. */
function recordingAgent(seen: { config?: BaseAgentConfig }) {
	return {
		type: 'reactive',
		metadata: {
			id: 'worker',
			name: 'worker',
			version: '1.0.0',
			category: 'general',
			description: 'records its config',
			type: 'reactive',
			capabilities: {},
		},
		async run(_input: unknown, config: BaseAgentConfig): Promise<BaseAgentResult> {
			seen.config = config
			return {
				sessionId: fixtureId.session('child'),
				turnId: fixtureId.turn('child'),
				status: 'completed',
				result: 'ok',
				usage: { ...EMPTY_TOKEN_USAGE },
				cost: { ...ZERO_COST },
				iterations: 1,
				durationMs: 0,
				messages: [],
			} as BaseAgentResult
		},
		async cancel() {},
		getCapabilities() {
			return {} as never
		},
	} as unknown as Agent<BaseAgentConfig, BaseAgentResult>
}

/** A definition WITH a configBuilder — the shape every real host registers. */
function definitionWithBuilder(agent: Agent<BaseAgentConfig, BaseAgentResult>): AgentDefinition {
	return {
		info: {
			id: 'worker',
			name: 'worker',
			version: '1.0.0',
			category: 'general',
			description: 'a worker',
			tools: [],
			defaults: { model: 'test', tokenBudget: 1_000 },
		},
		typedAgent: agent,
		configBuilder: () =>
			({
				model: 'test',
				tokenBudget: 1_000,
				timeoutMs: 10_000,
			}) as BaseAgentConfig,
	} as AgentDefinition
}

/** A definition with none, which lands on the manager's other branch. */
function definitionWithoutBuilder(agent: Agent<BaseAgentConfig, BaseAgentResult>): AgentDefinition {
	return {
		info: {
			id: 'worker',
			name: 'worker',
			version: '1.0.0',
			category: 'general',
			description: 'a worker',
			tools: [],
			defaults: { model: 'test', tokenBudget: 1_000 },
		},
		typedAgent: agent,
	} as AgentDefinition
}

async function spawnWith(options: {
	readonly inherited?: PluginLifecycleManager
	readonly override?: PluginLifecycleManager
	readonly withBuilder?: boolean
}): Promise<BaseAgentConfig | undefined> {
	const seen: { config?: BaseAgentConfig } = {}
	const store = new InMemorySessionStore()
	const threadStore = new InMemoryTopicStore()
	const project = await store.createProject({ tenantId: TENANT, name: 'p' }, TENANT)
	const thread = await threadStore.createTopic({ projectId: project.id, title: 't' }, TENANT)
	const parentActor = {
		kind: 'agent',
		agentId: 'sup' as AgentId,
		tenantId: TENANT,
	} as const
	const parentSession = await store.createSession(
		{ topicId: thread.id, projectId: project.id, currentActor: parentActor },
		TENANT,
	)
	await store.updateSession({ ...parentSession, status: 'active' }, TENANT)

	const registry = new AgentRegistry()
	const definition =
		options.withBuilder === false
			? definitionWithoutBuilder(recordingAgent(seen))
			: definitionWithBuilder(recordingAgent(seen))
	registry.register(definition)

	let n = 0
	const manager = new AgentManager(registry, undefined, {
		sessionStore: store,
		threadManager: new TopicManager({
			topicStore: threadStore,
			sessionStore: store,
		}),
		workspaceRegistry: new WorkspaceBackendRegistry(),
		capacity: new DefaultCapacityValidator(store),
		summaryMaterializer: new SessionSummaryMaterializer({
			store,
			generateSummaryId: () => fixtureUuid(`sum_${++n}`) as SummaryId,
		}),
	})

	const context: AgentTaskContext = {
		parentSessionId: 'c0250b29-330b-445f-b11d-2926ffd9059c' as never,
		parentTurnId: '0199a3c2-7c1e-7b4a-9d2f-5e6a7b8c9d0e' as never,
		parentAgentId: 'sup',
		parentAbortController: new AbortController(),
		depth: 0,
		budget: SessionTokenBudget.create(100_000, {
			rootSessionId: generateSessionId(),
			rootTurnId: generateTurnId(),
		}),
		tenantId: TENANT,
		topicId: thread.id,
		sessionId: parentSession.id,
		projectId: project.id,
		parentActor,
		...(options.inherited ? { pluginManager: options.inherited } : {}),
	} as AgentTaskContext

	const task = await manager.sendMessage(
		{
			agentId: 'worker',
			input: { messages: [], workingDirectory: '/tmp' } as never,
			parentSessionId: parentSession.id,
			tenantId: TENANT,
			projectId: project.id,
			parentActor,
			...(options.override ? { configOverrides: { pluginManager: options.override } } : {}),
		} as never,
		context,
	)

	await manager.waitForCompletion(task.taskId)
	return seen.config
}

const mk = () => ({ executeHooks: async () => [] }) as unknown as PluginLifecycleManager

const pm = (c: BaseAgentConfig | undefined) =>
	(c as { pluginManager?: PluginLifecycleManager } | undefined)?.pluginManager

describe('the hook manager a parent run holds', () => {
	it('reaches a child whose configBuilder never heard of it', async () => {
		const m = mk()
		expect(pm(await spawnWith({ inherited: m }))).toBe(m)
	})

	it('reaches a child built on the manager’s other branch too', async () => {
		const m = mk()
		expect(pm(await spawnWith({ inherited: m, withBuilder: false }))).toBe(m)
	})

	it('is left absent when the parent held none', async () => {
		expect(pm(await spawnWith({}))).toBeUndefined()
	})

	it('is replaced by an explicit override', async () => {
		const a = mk()
		const b = mk()
		expect(pm(await spawnWith({ inherited: a, override: b }))).toBe(b)
	})
})
