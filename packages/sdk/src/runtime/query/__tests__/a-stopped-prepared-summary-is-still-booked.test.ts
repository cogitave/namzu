import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import {
	type PrecomputeEntry,
	type PreparedSpend,
	precomputeStoreFor,
	resetPrecomputeStores,
} from '../../../compaction/precompute.js'
import { CompactionConfigSchema } from '../../../config/runtime.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import type { SessionId, TenantId } from '../../../types/ids/index.js'
import { type Message, createUserMessage } from '../../../types/message/index.js'
import type { ProjectId, TopicId } from '../../../types/session/ids.js'
import { compactSession, compactSessionRange } from '../compact-session.js'
import { drainQuery } from '../index.js'

/**
 * A summary prepared ahead costs tokens whether or not a pass uses it. When a
 * pass a person asked for stops it, the cost comes back on that pass's
 * `usage`, and when the pass ends without a result it stays with the session
 * for the next one. Each prepared summary is booked once.
 */

const dirs: string[] = []
beforeEach(() => resetPrecomputeStores())
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})

const scope = {
	sessionId: '3b6e9a2d-8c47-4a4e-9c88-3fbe5d5a9b02' as SessionId,
	topicId: '7c2d9e4a-1f6b-4c8d-9d2e-6b8a4c2f9e03' as TopicId,
	projectId: '5a1c8b3e-9d4f-4e6a-8c2b-1d9e6f3a5b04' as ProjectId,
	tenantId: '2d8e5c1a-6b9f-4a3d-9e1c-8f4a2b6d5c05' as TenantId,
}

const SPENT: PreparedSpend = {
	usage: {
		promptTokens: 700,
		completionTokens: 30,
		totalTokens: 730,
		cachedTokens: 0,
		cacheWriteTokens: 0,
	},
	route: { providerId: 'small', model: 'small-1' },
}

async function conversation(log: InMemorySessionLog, turns: number): Promise<void> {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-prepared-spend-'))
	dirs.push(cwd)
	let history: readonly Message[] = []
	for (let turn = 1; turn <= turns; turn++) {
		const run = await drainQuery({
			provider: new MockLLMProvider({ responseText: `reply ${turn}` }),
			toolsets: [],
			messages: [...history, createUserMessage(`message ${turn}: padding so it is not tiny`)],
			workingDirectory: cwd,
			sessionLog: log,
			turnConfig: { model: 'mock', timeoutMs: 20_000, tokenBudget: 100_000, maxIterations: 4 },
			agentId: 'a',
			agentName: 'A',
			...scope,
		})
		history = run.messages
	}
}

const config = CompactionConfigSchema.parse({
	strategy: 'structured',
	keepRecentMessages: 2,
	clearToolResults: false,
	llmVerification: false,
})

function leftover(spend: PreparedSpend[]): PrecomputeEntry {
	const controller = new AbortController()
	return {
		status: 'ready',
		source: 'estimate',
		covered: [],
		coveredDigests: [],
		prompt: undefined,
		controller,
		done: Promise.resolve(),
		summary: 'unused',
		spend,
	}
}

describe('a pass a person asks for', () => {
	it('stops the prepared summary and books its cost on the result', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log, 3)
		const store = precomputeStoreFor(scope.sessionId)
		store.set(leftover([SPENT]))
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			provider: new MockLLMProvider({ responseText: 'unused' }),
			config,
		})
		expect(result?.usage.totalTokens).toBeGreaterThanOrEqual(730)
		expect(result?.usage.promptTokens).toBeGreaterThanOrEqual(700)
		expect(store.entry).toBeUndefined()
		// Booked once: nothing is left to book.
		expect(store.takeSpend()).toEqual([])
	})

	it('does the same for a span a person chose', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log, 4)
		const store = precomputeStoreFor(scope.sessionId)
		store.set(leftover([SPENT]))
		const result = await compactSessionRange({
			sessionId: scope.sessionId,
			locator: { log },
			provider: new MockLLMProvider({ responseText: 'unused' }),
			config,
		})
		expect(result?.usage.totalTokens).toBeGreaterThanOrEqual(730)
		expect(store.takeSpend()).toEqual([])
	})

	it('leaves the cost with the session when there was nothing to compact', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log, 1)
		const store = precomputeStoreFor(scope.sessionId)
		store.set(leftover([SPENT]))
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			provider: new MockLLMProvider({ responseText: 'unused' }),
			config,
		})
		expect(result).toBeNull()
		expect(store.entry).toBeUndefined()
		expect(store.takeSpend()).toEqual([SPENT])
		expect(store.takeSpend()).toEqual([])
	})

	it('books spend an earlier pass left with the session, once', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log, 3)
		precomputeStoreFor(scope.sessionId).addUnbooked([SPENT])
		const first = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			provider: new MockLLMProvider({ responseText: 'unused' }),
			config,
		})
		expect(first?.usage.totalTokens).toBeGreaterThanOrEqual(730)
		expect(precomputeStoreFor(scope.sessionId).holdsSpend()).toBe(false)
	})
})
