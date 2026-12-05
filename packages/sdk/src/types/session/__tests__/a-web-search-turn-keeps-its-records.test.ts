import { describe, expect, it } from 'vitest'

import { EMPTY_TOKEN_USAGE } from '../../../constants/limits.js'
import { checkWriteOwner } from '../../../store/checkpoint/contract.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import {
	generateCheckpointId,
	generateMessageId,
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTurnId,
} from '../../../utils/id.js'
import { type TokenUsage, accumulateTokenUsage } from '../../common/index.js'
import { type Checkpoint, TokenUsageSchema, persistedTokenUsage } from '../checkpoint.js'
import { SessionRecordSchema } from '../records.js'
import type { TurnSettlement } from '../turn.js'

/**
 * A turn that ran a hosted web search, or whose provider reported a cost, sums
 * `webSearchRequests` and `reportedCostUsd` into its usage total. The checkpoint
 * and the closing record read that total through a strict shape that predates
 * both fields, so every such turn lost its checkpoint and its `turn_completed`
 * or `turn_failed` record. They are left out of what is written instead, which
 * also keeps the records readable to an older release sharing the folder.
 */

const call: TokenUsage = {
	promptTokens: 120,
	completionTokens: 30,
	totalTokens: 150,
	cachedTokens: 20,
	cacheWriteTokens: 5,
	reasoningTokens: 4,
	cacheWriteTtlTokens: { fiveMin: 5 },
	webSearchRequests: 3,
	reportedCostUsd: 0.0125,
}
const total = accumulateTokenUsage(accumulateTokenUsage({ ...EMPTY_TOKEN_USAGE }, call), call)

function settlement(status: 'completed' | 'failed'): TurnSettlement {
	return {
		status,
		iterations: 2,
		usage: total,
		cost: { totalCost: 0.05, cacheDiscount: 0, unpricedTokens: 0 },
		durationMs: 10,
		resultSource: 'model',
		abandonedTaskIds: [],
		abandonedJobIds: [],
	}
}

async function openTurn() {
	const log = new InMemorySessionLog({ sessionId: generateSessionId() })
	const lease = await log.claim({ holder: 'web-search-test', ttlMs: 60_000 })
	if (!lease) throw new Error('The test could not claim its session.')
	await log.append(lease, {
		type: 'session_started',
		projectId: generateProjectId(),
		cwd: '/tmp',
		agent: { id: 'test', name: 'Test' },
	})
	const turnId = generateTurnId()
	await log.beginTurn(lease, {
		turnId,
		userMessageId: generateMessageId(),
		config: { model: 'mock', tokenBudget: 0, timeoutMs: 0 },
	})
	return { log, lease, turnId }
}

describe('a turn whose usage carries web search requests and a reported cost', () => {
	it('sums both fields, which the persisted usage shape does not name', () => {
		expect(total.webSearchRequests).toBe(6)
		expect(total.reportedCostUsd).toBeCloseTo(0.025)
		expect(TokenUsageSchema.safeParse(total).success).toBe(false)
	})

	it('keeps every persisted key and drops only the ones the shape does not name', () => {
		const kept = persistedTokenUsage(total)
		expect(TokenUsageSchema.parse(kept)).toEqual(kept)
		expect(kept).toEqual({
			promptTokens: 240,
			completionTokens: 60,
			totalTokens: 300,
			cachedTokens: 40,
			cacheWriteTokens: 10,
			reasoningTokens: 8,
		})
		expect(persistedTokenUsage(call).cacheWriteTtlTokens).toEqual({ fiveMin: 5 })
	})

	it.each(['completed', 'failed'] as const)(
		'closes the turn with a turn_%s record',
		async (status) => {
			const { log, lease, turnId } = await openTurn()
			const entry = await log.append(lease, {
				type: status === 'completed' ? 'turn_completed' : 'turn_failed',
				turnId,
				...(status === 'completed' ? { result: 'done' } : { error: 'stopped' }),
				settlement: settlement(status),
			} as Parameters<typeof log.append>[1])
			const record = entry.record as unknown as { settlement: { usage: Record<string, unknown> } }
			expect(record.settlement.usage).not.toHaveProperty('webSearchRequests')
			expect(record.settlement.usage).not.toHaveProperty('reportedCostUsd')
			expect(record.settlement.usage.promptTokens).toBe(240)
			expect(SessionRecordSchema.safeParse(entry.record).success).toBe(true)
		},
	)

	it('writes the checkpoint', () => {
		const scope = {
			tenantId: generateTenantId(),
			projectId: generateProjectId(),
			sessionId: generateSessionId(),
			turnId: generateTurnId(),
		}
		const checkpoint: Checkpoint = {
			v: 1,
			kind: 'checkpoint',
			checkpointId: generateCheckpointId(),
			sessionId: scope.sessionId,
			turnId: scope.turnId,
			iteration: 2,
			throughSeq: 3,
			throughSha256: 'a'.repeat(64),
			tokenUsage: total,
			costInfo: { totalCost: 0.05, cacheDiscount: 0, unpricedTokens: 0 },
			guards: { iteration: 2, elapsedMs: 10 },
			review: { structuredAttempts: 0, answerAttempts: 0, nativeStructuredAttempts: 0 },
			turnCreatedAt: '2026-12-05T09:59:00.000Z',
			createdAt: '2026-12-05T10:00:00.000Z',
		}
		const written = checkWriteOwner(scope, checkpoint)
		expect(written.tokenUsage).toEqual(persistedTokenUsage(total))
		expect(written.tokenUsage).not.toHaveProperty('webSearchRequests')
	})

	it('still refuses an unknown usage key read back from a checkpoint or record', () => {
		expect(
			TokenUsageSchema.safeParse({ ...persistedTokenUsage(total), somethingElse: 1 }).success,
		).toBe(false)
	})
})
