import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { MockLLMProvider } from '../../../provider/mock.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { fixtureId } from '../../../test-support/ids.js'
import { testToolset } from '../../../test-support/toolset.js'
import { createUserMessage } from '../../../types/message/index.js'
import { budgetNudgeStage, budgetNudgeText } from '../budget-nudge.js'
import { GuardCoordinator } from '../guard.js'
import { drainQuery } from '../index.js'

const dirs: string[] = []
afterEach(async () => {
	vi.useRealTimers()
	await removeTempDirs(dirs.splice(0))
})

const MARK = 'Leave the work in a working state, write down what is unfinished'

async function drive(
	limits: { maxIterations: number; timeoutMs: number },
	steps: number,
	tick: (index: number) => void = () => {},
) {
	const workingDirectory = await mkdtemp(join(tmpdir(), 'namzu-budget-nudge-'))
	dirs.push(workingDirectory)
	const provider = new MockLLMProvider({
		nextTurn: (_request, index) => {
			tick(index)
			return index < steps
				? { toolCalls: [{ name: 'observe', args: { index } }] }
				: { text: 'finished' }
		},
	})
	const tools = testToolset({
		name: 'observe',
		description: 'Observe the next numbered sample.',
		inputSchema: z.object({ index: z.number() }),
		execute: async () => ({ success: true, output: 'ok' }),
	})
	await drainQuery({
		workingDirectory,
		provider,
		toolsets: [tools],
		retry: false,
		agentId: 'budget-nudge',
		agentName: 'Budget nudge',
		tenantId: fixtureId.tenant('budget-nudge'),
		projectId: fixtureId.project('budget-nudge'),
		topicId: fixtureId.topic('budget-nudge'),
		sessionId: fixtureId.session('budget-nudge'),
		sessionLog: new InMemorySessionLog({ sessionId: fixtureId.session('budget-nudge') }),
		turnConfig: {
			model: 'mock',
			tokenBudget: 0,
			checkpointEvery: 100,
			...limits,
		},
		messages: [createUserMessage('Observe every sample, then finish.')],
	})
	return provider.requests.map((request) =>
		JSON.stringify(request.messages.map((message) => message.content)),
	)
}

describe('the line before a limit', () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['Date'] })
		vi.setSystemTime(new Date('2030-01-01T00:00:00Z'))
	})

	it('appears at the iteration threshold and not before', async () => {
		// 20 calls: told at 5 left (the floor), again at 2 left.
		const requests = await drive({ maxIterations: 20, timeoutMs: 0 }, 30)
		const first = requests.findIndex((r) => r.includes(MARK))
		expect(first).toBe(15)
		expect(requests[15]).toContain('5 more steps')
		expect(requests[14]).not.toContain(MARK)
		const tight = requests.findIndex((r) => r.includes('Very little is left'))
		expect(tight).toBe(18)
		expect(requests[17]).not.toContain('Very little is left')
		expect(requests[18]).toContain('2 more steps')
	})

	it('appears at the time threshold and not before', async () => {
		// 10 minutes, 50 s per call: 2 minutes (the floor) is first reached with 100 s left.
		const requests = await drive({ maxIterations: 0, timeoutMs: 600_000 }, 30, () =>
			vi.setSystemTime(Date.now() + 50_000),
		)
		const first = requests.findIndex((r) => r.includes(MARK))
		expect(first).toBe(10)
		expect(requests[9]).not.toContain(MARK)
		expect(requests[10]).toContain('about 2 minutes')
	})

	it('is not sent in a run with no limit', async () => {
		const requests = await drive({ maxIterations: 0, timeoutMs: 0 }, 30, () =>
			vi.setSystemTime(Date.now() + 3_600_000),
		)
		expect(requests.some((r) => r.includes(MARK))).toBe(false)
	})

	it('does not nag a short run from its first call', async () => {
		const requests = await drive({ maxIterations: 6, timeoutMs: 0 }, 30)
		expect(requests[0]).not.toContain(MARK)
		expect(requests.findIndex((r) => r.includes(MARK))).toBe(3)
	})
})

describe('budget thresholds', () => {
	it('uses the larger of the floor and the share', () => {
		// 200 calls: 10% is 20, larger than the floor of 5.
		expect(budgetNudgeStage({ iterations: { left: 21, total: 200 } })).toBe(0)
		expect(budgetNudgeStage({ iterations: { left: 20, total: 200 } })).toBe(1)
		// 1 hour: 10% is 6 minutes.
		expect(budgetNudgeStage({ timeMs: { left: 360_001, total: 3_600_000 } })).toBe(0)
		expect(budgetNudgeStage({ timeMs: { left: 360_000, total: 3_600_000 } })).toBe(1)
		expect(budgetNudgeStage({})).toBe(0)
		expect(budgetNudgeText({}, 0)).toBeNull()
	})

	it('says nothing the guard did not measure, and never moves the limit', () => {
		const guard = new GuardCoordinator({ tokenBudget: 0, timeoutMs: 0, maxIterations: 0 })
		expect(guard.budgetLeft(100)).toEqual({})
		const bounded = new GuardCoordinator({ tokenBudget: 0, timeoutMs: 0, maxIterations: 10 })
		expect(bounded.budgetLeft(4)).toEqual({ iterations: { left: 6, total: 10 } })
	})
})
