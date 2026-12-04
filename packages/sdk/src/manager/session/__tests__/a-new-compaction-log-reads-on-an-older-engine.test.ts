import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { epoch1Reads, epoch1RecordTypes } from '../../../__fixtures__/epoch-1-session-reader.js'
import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { CompactionConfigSchema } from '../../../config/runtime.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { memorySession, records } from '../../../runtime/query/__tests__/support/session.js'
import { compactSession } from '../../../runtime/query/compact-session.js'
import { EventTranslator } from '../../../runtime/query/events.js'
import { drainQuery } from '../../../runtime/query/index.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import type { SessionId, TenantId } from '../../../types/ids/index.js'
import {
	type Message,
	createAssistantMessage,
	createUserMessage,
} from '../../../types/message/index.js'
import type { ProjectId, TopicId } from '../../../types/session/ids.js'
import {
	PERSISTED_SESSION_EVENT_TYPES,
	SESSION_RECORD_TYPES,
} from '../../../types/session/records.js'
import { generateTurnId } from '../../../utils/id.js'
import { TurnRecorder } from '../turn-recorder.js'

/**
 * A session that holds what this engine writes about compaction opens, reads
 * and writes back on an engine of the data epoch it started from, without
 * raising `DATA_EPOCH`. That engine (the fixture) validates the `compaction`
 * record strictly, with a `trigger` of three values and no added field, and
 * reads a type it does not know only when the line says `ignorable: true`.
 * So the `compaction` record stays in its old shape, and the new facts
 * (what really started the pass, its duration, the running total, a summary
 * prepared ahead) are a record of their own that the old engine skips.
 */

const dirs: string[] = []
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})

const scope = {
	sessionId: '3b6e9a2d-8c47-4a4e-9c88-3fbe5d5a9b01' as SessionId,
	topicId: '7c2d9e4a-1f6b-4c8d-9d2e-6b8a4c2f9e02' as TopicId,
	projectId: '5a1c8b3e-9d4f-4e6a-8c2b-1d9e6f3a5b03' as ProjectId,
	tenantId: '2d8e5c1a-6b9f-4a3d-9e1c-8f4a2b6d5c04' as TenantId,
}

async function expectOlderEngineReads(lines: readonly Record<string, unknown>[]): Promise<void> {
	for (const line of lines) {
		const verdict = await epoch1Reads(line)
		expect(verdict, `${String(line.type)} (seq ${String(line.seq)})`).toEqual({ ok: true })
	}
}

describe('what this engine writes about compaction, read by the engine of the epoch before it', () => {
	it('keeps the persisted record types it writes to the ones that engine knows, plus one skipped kind', async () => {
		const known = await epoch1RecordTypes()
		const added = SESSION_RECORD_TYPES.filter((type) => !known.includes(type))
		// Only record types flagged `ignorable` may be new; the live-only ones are never written.
		expect(added.filter((type) => PERSISTED_SESSION_EVENT_TYPES.includes(type as never))).toEqual(
			[],
		)
		expect(added).toContain('compaction_measured')
	})

	it.each(['idle', 'manual'] as const)(
		'a between-turns %s pass is read by the older engine',
		async (trigger) => {
			const log = new InMemorySessionLog({ sessionId: scope.sessionId })
			const cwd = await mkdtemp(join(tmpdir(), 'namzu-compat-'))
			dirs.push(cwd)
			let history: readonly Message[] = []
			for (let turn = 1; turn <= 3; turn++) {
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
			await compactSession({
				sessionId: scope.sessionId,
				locator: { log },
				trigger,
				provider: new MockLLMProvider({ responseText: 'unused' }),
				config: CompactionConfigSchema.parse({
					strategy: 'structured',
					keepRecentMessages: 2,
					clearToolResults: false,
					llmVerification: false,
				}),
			})
			const { entries } = await log.readAll()
			const lines = entries.map((entry) => entry.record as unknown as Record<string, unknown>)
			expect(lines.filter((line) => line.type === 'compaction')).toHaveLength(1)
			await expectOlderEngineReads(lines)
			// The measures follow the record they describe.
			const at = lines.findIndex((line) => line.type === 'compaction')
			expect(lines[at]).toMatchObject({ trigger })
			expect(lines[at + 1]).toMatchObject({
				type: 'compaction_measured',
				compactionId: lines[at]?.compactionId,
				trigger,
				ignorable: true,
			})
		},
	)

	it('a pass inside a turn that installed a prepared summary is read by the older engine', async () => {
		const session = memorySession()
		const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child: vi.fn() }
		logger.child.mockReturnValue(logger)
		const rec = new TurnRecorder({
			...session,
			turnId: generateTurnId(),
			agentId: 'compat',
			agentName: 'Compat',
			turnConfig: { model: 'mock', tokenBudget: 0, timeoutMs: 0 },
			providerId: 'mock',
			log: logger,
		})
		await rec.open({ session: { cwd: '/tmp' } })
		await new EventTranslator(rec).beginTurn({})
		rec.markRunning()
		try {
			const live: Message[] = [
				createUserMessage('first'),
				createAssistantMessage('one'),
				createUserMessage('second'),
				createAssistantMessage('two'),
			]
			for (const message of live) rec.pushMessage(message)
			await rec.flush()
			rec.noteCompaction({
				trigger: 'prepared',
				tokensBefore: 1000,
				tokensAfter: 400,
				durationMs: 62,
				precomputed: true,
			})
			rec.replaceMessages([
				createUserMessage('[COMPACTED CONTEXT] earlier work'),
				...live.slice(-2),
			])
			await rec.flush()
			const lines = (await records(session.sessionLog)) as unknown as Record<string, unknown>[]
			expect(lines.find((line) => line.type === 'compaction')).toMatchObject({ trigger: 'auto' })
			expect(lines.find((line) => line.type === 'compaction_measured')).toMatchObject({
				trigger: 'prepared',
				precomputed: true,
			})
			await expectOlderEngineReads(lines)
		} finally {
			await rec.release()
		}
	})

	it('a compaction record with a field or a trigger only this engine knows would be refused, which is why neither is written', async () => {
		const base = {
			v: 1,
			id: '0192f3a1-7c4e-7b2d-8a53-1e9c4d6b7f08',
			sessionId: scope.sessionId,
			seq: 3,
			ts: '2026-12-03T00:00:00.000Z',
			prev: { seq: 2, offset: 120, length: 80, sha256: 'a'.repeat(64) },
			gen: 1,
			type: 'compaction',
			compactionId: 'c',
			strategy: 'context-rewrite',
			trigger: 'auto',
			replacesSeqRange: [1, 2],
			summary: [],
			keptMessageIds: [],
			tokensBefore: 1,
			tokensAfter: 1,
		}
		// The base is read by the real older reader, so each refusal below is the field under test.
		expect(await epoch1Reads(base)).toEqual({ ok: true })
		expect((await epoch1Reads({ ...base, trigger: 'prepared' })).ok).toBe(false)
		expect((await epoch1Reads({ ...base, durationMs: 1 })).ok).toBe(false)
		expect((await epoch1Reads({ ...base, type: 'not_known' })).ok).toBe(false)
		expect((await epoch1Reads({ ...base, type: 'not_known', ignorable: true })).ok).toBe(true)
	})
})
