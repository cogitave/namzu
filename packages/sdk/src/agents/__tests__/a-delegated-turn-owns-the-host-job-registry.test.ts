import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { MockLLMProvider } from '../../provider/mock.js'
import { BackgroundJobRegistry } from '../../runtime/jobs/registry.js'
import { InMemorySessionLog } from '../../store/session-log/index.js'
import { testToolset } from '../../test-support/toolset.js'
import { defineTool } from '../../tools/defineTool.js'
import type {
	AgentInvocationScope,
	ManagedAgentInput,
	QueryAgentConfig,
} from '../../types/agent/index.js'
import { createUserMessage } from '../../types/message/index.js'
import {
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTopicId,
} from '../../utils/id.js'
import { QueryAgent } from '../QueryAgent.js'

function managedScope(): AgentInvocationScope {
	return {
		kind: 'managed',
		sessionId: generateSessionId(),
		topicId: generateTopicId(),
		projectId: generateProjectId(),
		tenantId: generateTenantId(),
	}
}

function agent(): QueryAgent {
	return new QueryAgent({
		type: 'test-query',
		id: 'test-query',
		name: 'Test Query',
		version: '1',
		category: 'test',
		description: 'tests the job registry a delegated turn is given',
	})
}

function input(scope: AgentInvocationScope): ManagedAgentInput {
	return {
		messages: [createUserMessage('offer a command for hand-over')],
		workingDirectory: process.cwd(),
		managedScope: scope,
	}
}

function config(
	provider: MockLLMProvider,
	sessionId: AgentInvocationScope['sessionId'],
): QueryAgentConfig {
	return {
		provider,
		toolsets: [],
		model: 'mock-model',
		tokenBudget: 1_000,
		timeoutMs: 5_000,
		sessionLog: new InMemorySessionLog({ sessionId }),
	}
}

describe('a delegated turn and the host job registry', () => {
	it('binds the host registry to the owner it was given, so a message moves the command', async () => {
		const scope = managedScope()
		const registry = new BackgroundJobRegistry()
		const owner = 'delegated-own'
		let withdraw: (() => void) | undefined
		const probe = defineTool({
			name: 'offer_foreground',
			description: 'Offer a running command for hand-over to the background.',
			inputSchema: z.object({}),
			category: 'custom',
			permissions: [],
			readOnly: false,
			destructive: false,
			concurrencySafe: false,
			async execute(_probe, context) {
				withdraw = context.backgroundJobs?.registerForeground?.({
					command: 'pnpm test',
					background: () => true,
				})
				return { success: true, output: 'offered' }
			},
		})
		const provider = new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'offer', name: 'offer_foreground', args: {} }] },
				{ text: 'done' },
			],
		})
		try {
			const turn = await agent().run(input(scope), {
				...config(provider, scope.sessionId),
				toolsets: [testToolset(probe)],
				backgroundJobs: registry,
				backgroundJobOwner: owner,
			})
			expect(turn.status).toBe('completed')
			expect(registry.foregroundCommands(owner)).toHaveLength(1)
			expect(registry.backgroundForeground(owner, 'message')).toBe(1)
		} finally {
			withdraw?.()
		}
	})
})
