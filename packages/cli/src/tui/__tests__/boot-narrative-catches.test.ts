import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptySessionLog } from '../../__fixtures__/session-log.js'

import { type LogRecord, ProviderRegistry } from '@namzu/sdk'

import {
	ensureFreshAnthropicCredential,
	readSubscriptionCredential,
} from '../../integrations/providers/index.js'
import { createSubagentRuntime } from '../../integrations/subagents/runtime.js'
import { installCliLogging } from '../../logging.js'
import { createAgentSession } from '../agent.js'

vi.mock('../../integrations/subagents/runtime.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/subagents/runtime.js')>()
	return {
		...actual,
		createSubagentRuntime: vi.fn(actual.createSubagentRuntime),
	}
})

vi.mock('../../integrations/providers/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/providers/index.js')>()
	return {
		...actual,
		readSubscriptionCredential: vi.fn(actual.readSubscriptionCredential),
		ensureFreshAnthropicCredential: vi.fn(actual.ensureFreshAnthropicCredential),
	}
})

const detectedAnthropic = {
	entry: {
		id: 'anthropic',
		label: 'Anthropic',
		defaultModel: 'a-model',
		requiresApiKey: true,
		envVars: ['ANTHROPIC_API_KEY'],
	},
	source: { kind: 'env', envName: 'ANTHROPIC_API_KEY' },
	apiKey: 'not-a-real-key',
	alternatives: [],
}

const open: { close: () => Promise<void> }[] = []

afterEach(async () => {
	for (const session of open.splice(0)) await session.close()
	vi.restoreAllMocks()
	vi.mocked(createSubagentRuntime).mockClear()
	vi.mocked(readSubscriptionCredential).mockReset()
	vi.mocked(ensureFreshAnthropicCredential).mockReset()
})

function cwd(): string {
	return mkdtempSync(join(tmpdir(), 'namzu-boot-catch-'))
}

function capturingSink(): LogRecord[] {
	const records: LogRecord[] = []
	installCliLogging({ emit: (r) => records.push(r) }, 'debug')
	return records
}

describe('agent.ts:810 — the sub-agent runtime catch', () => {
	it.each([
		{ tokenBudget: 1_000, maxIterations: 5, timeoutMs: 1000 },
		{ tokenBudget: 0, maxIterations: 0, timeoutMs: 0 },
	])('passes the operator limits into the delegation runtime: %j', async (limits) => {
		const session = await createAgentSession(
			{ version: 3, providers: [{ id: 'anthropic' }] } as never,
			[detectedAnthropic] as never,
			{ cwd: cwd(), limits },
		)
		open.push(session)

		expect(createSubagentRuntime).toHaveBeenCalledWith(expect.objectContaining(limits))
		expect(session.agentIds.length).toBeGreaterThan(0)
	})

	it('warns with exception.type/message when the runtime fails to start, and stays non-fatal', async () => {
		vi.mocked(createSubagentRuntime).mockRejectedValueOnce(new TypeError('subagent runtime boom'))

		const records = capturingSink()
		const s = await createAgentSession(
			{ version: 3, providers: [{ id: 'anthropic' }] } as never,
			[detectedAnthropic] as never,
			{ cwd: cwd() },
		)
		open.push(s)

		expect(s.hasProvider).toBe(true)
		expect(s.agentIds).toEqual([])

		const warned = records.find(
			(r) => r.severityText === 'warn' && r.body === 'sub-agent runtime unavailable this session',
		)
		expect(warned).toBeDefined()
		expect(warned?.attributes['exception.type']).toBe('TypeError')
		expect(warned?.attributes['exception.message']).toBe('subagent runtime boom')
	})
})

describe('agent.ts:713 — the token-refresh rebuild catch', () => {
	it('warns with exception.type/message when rebuilding the client after a refresh fails, and keeps the previous client', async () => {
		vi.mocked(readSubscriptionCredential).mockReturnValue({
			accessToken: 'stale-token',
			refreshToken: 'r',
			expiresAt: 0,
		})
		vi.mocked(ensureFreshAnthropicCredential).mockResolvedValue({ accessToken: 'fresh-token' })

		// First `ProviderRegistry.create` call is the session's initial
		// construction (must succeed so the session builds at all); the
		// second is the refresh-triggered rebuild inside the catch under
		// test, which is made to throw. The third is the next operation's
		// retry: a failed reconstruction must not publish the fresh token as if
		// the provider holding it had also been published.
		let calls = 0
		const createSpy = vi.spyOn(ProviderRegistry, 'create').mockImplementation((() => {
			calls++
			if (calls === 2) throw new TypeError('rebuild boom')
			return { provider: { id: 'anthropic' } }
		}) as never)

		const detectedOAuth = {
			...detectedAnthropic,
			source: { kind: 'stored' as const, path: '/owned/credentials.json' },
			apiKey: 'cc-oauth-token',
			oauth: { origin: 'stored' as const, refreshToken: 'r', expiresAt: 0 },
		}
		const s = await createAgentSession(
			{ version: 3, providers: [{ id: 'anthropic' }] } as never,
			[detectedOAuth] as never,
			{ cwd: cwd() },
		)
		open.push(s)

		const records = capturingSink()
		// After admitting the turn address and any stored limits,
		// `resumeDurable` calls `refreshTokenIfNeeded()` — the same prelude `send()` runs, and
		// the one reachable from this test without driving a full turn
		// through `query()`. What `resumeSession` itself does with an
		// intentionally-bare fixture afterward is irrelevant to this
		// assertion, hence the swallowed rejection.
		await s
			.resumeDurable({
				entry: {
					tenantId: '718db4df-d6c8-4848-9759-fba6d5d05c4d',
					projectId: 'fd1a6491-e04f-49cb-a66e-57ea25906471',
					sessionId: 'd6cc2c60-0628-4d8a-a15a-98361233a4e5',
					turnId: 'b0c50e25-d850-45ee-bfb5-9c546aa1b94c',
				} as never,
				sessionLog: emptySessionLog(undefined),
				checkpointStore: {} as never,
			})
			.catch(() => {})
		await s
			.resumeDurable({
				entry: {
					tenantId: '718db4df-d6c8-4848-9759-fba6d5d05c4d',
					projectId: 'fd1a6491-e04f-49cb-a66e-57ea25906471',
					sessionId: 'd6cc2c60-0628-4d8a-a15a-98361233a4e5',
					turnId: 'b0c50e25-d850-45ee-bfb5-9c546aa1b94c',
				} as never,
				sessionLog: emptySessionLog(undefined),
				checkpointStore: {} as never,
			})
			.catch(() => {})

		const warned = records.find(
			(r) =>
				r.severityText === 'warn' &&
				r.body === 'provider client rebuild after token refresh failed',
		)
		expect(warned).toBeDefined()
		expect(warned?.attributes['exception.type']).toBe('TypeError')
		expect(warned?.attributes['exception.message']).toBe('rebuild boom')
		expect(calls).toBe(3)

		createSpy.mockRestore()
	})
})
