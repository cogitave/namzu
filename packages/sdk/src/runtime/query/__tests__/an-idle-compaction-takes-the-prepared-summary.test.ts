import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import {
	type PrecomputeEntry,
	messageDigest,
	precomputeStoreFor,
	resetPrecomputeStores,
} from '../../../compaction/precompute.js'
import { CompactionConfigSchema } from '../../../config/runtime.js'
import { readFoldedHistory } from '../../../manager/session/turn-recorder.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import type { SessionId, TenantId } from '../../../types/ids/index.js'
import { type Message, createUserMessage } from '../../../types/message/index.js'
import type { ProjectId, TopicId } from '../../../types/session/ids.js'
import { compactSession } from '../compact-session.js'
import { drainQuery } from '../index.js'

/**
 * An idle pass takes the summary prepared ahead when the conversation it saw
 * is still the start of this one, and writes a fresh one when it is not.
 */

const dirs: string[] = []
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})
beforeEach(() => resetPrecomputeStores())

const scope = {
	sessionId: '4c7f0b3e-9d58-4b5f-8d99-4fce6e6b0c12' as SessionId,
	topicId: '8d3e0f5b-2a7c-4d9e-8e3f-7c9b5d3a0f13' as TopicId,
	projectId: '6b2d9c4f-0e5a-4f7b-9d3c-2e0f7a4b6c14' as ProjectId,
	tenantId: '3e9f6d2b-7c0a-4b4e-8f2d-9a5b3c7e6d15' as TenantId,
}

async function conversation(log: InMemorySessionLog): Promise<void> {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-idle-prepared-'))
	dirs.push(cwd)
	let history: readonly Message[] = []
	for (let turn = 1; turn <= 4; turn++) {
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

/** A ready entry whose covered run is the first `count` messages after the system floor, as the log folds them. */
async function readyEntry(
	log: InMemorySessionLog,
	count: number,
	summary = 'PREPARED',
): Promise<PrecomputeEntry> {
	const history = (await readFoldedHistory(log)).map((entry) => entry.message)
	const floor = history.findIndex((m) => m.role !== 'system')
	const covered = history.slice(floor, floor + count)
	const entry: PrecomputeEntry = {
		status: 'ready',
		source: 'idle',
		covered,
		coveredDigests: covered.map(messageDigest),
		prompt: undefined,
		controller: new AbortController(),
		done: Promise.resolve(),
		summary,
		spend: [],
	}
	precomputeStoreFor(scope.sessionId).set(entry)
	return entry
}

const compaction = async (log: InMemorySessionLog) =>
	(await log.readAll()).entries.map((e) => e.record).filter((r) => r.type === 'compaction')

const measured = async (log: InMemorySessionLog) =>
	(await log.readAll()).entries.map((e) => e.record).find((r) => r.type === 'compaction_measured')

describe('compactSession on idle with a summary prepared ahead', () => {
	it('installs it without a model request and records that it was prepared', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log)
		await readyEntry(log, 4)
		const writer = new MockLLMProvider({ responseText: 'FRESH' })
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			trigger: 'idle',
			provider: writer,
			config,
		})
		expect(result?.precomputed).toBe(true)
		expect(JSON.stringify(result?.summary.content)).toContain('PREPARED')
		expect(writer.requests).toHaveLength(0)
		const [record] = await compaction(log)
		expect(record).toMatchObject({ trigger: 'idle' })
		expect(await measured(log)).toMatchObject({ trigger: 'idle', precomputed: true })
		expect(precomputeStoreFor(scope.sessionId).entry).toBeUndefined()
	})

	it('writes a fresh summary when the prepared one covers messages that are gone', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log)
		const entry = await readyEntry(log, 4)
		;(entry.covered as Message[])[1] = createUserMessage('a message the conversation no longer has')
		const writer = new MockLLMProvider({ responseText: 'FRESH' })
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			trigger: 'idle',
			provider: writer,
			config,
		})
		expect(result?.precomputed).toBeUndefined()
		expect(JSON.stringify(result?.summary.content)).not.toContain('PREPARED')
		const record = await measured(log)
		expect(record).toMatchObject({ trigger: 'idle' })
		expect(record && 'precomputed' in record).toBe(false)
	})

	it('with preparedSummary "only", a refusal is a no-op and nothing is appended', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log)
		const entry = await readyEntry(log, 4)
		;(entry.covered as Message[])[0] = createUserMessage('gone')
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			trigger: 'idle',
			preparedSummary: 'only',
			provider: new MockLLMProvider({ responseText: 'FRESH' }),
			config,
		})
		expect(result).toBeNull()
		expect(await compaction(log)).toHaveLength(0)
	})

	it('a manual compaction stops the prepared summary instead of using it', async () => {
		const log = new InMemorySessionLog({ sessionId: scope.sessionId })
		await conversation(log)
		const entry = await readyEntry(log, 4)
		const result = await compactSession({
			sessionId: scope.sessionId,
			locator: { log },
			provider: new MockLLMProvider({ responseText: 'FRESH' }),
			config,
		})
		expect(result?.precomputed).toBeUndefined()
		expect(entry.controller.signal.aborted).toBe(true)
		expect(precomputeStoreFor(scope.sessionId).entry).toBeUndefined()
	})
})
