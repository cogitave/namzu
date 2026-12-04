import type { BackgroundJob } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	DEFAULT_AGENT_WORKFLOW,
	type SubagentActivity,
} from '../integrations/subagents/activity.js'
import { settleLine } from './agent-transcript-rows.js'
import {
	BACKGROUND_EVICT_MS,
	awayBackgroundNote,
	finishedSince,
	listedBackgroundRows,
	listedJobs,
	nextEvictionAt,
	runningBackgroundCount,
} from './background-eviction.js'
import { backgroundCounts, backgroundSubtitle } from './background-view.js'

const job = (id: string, extra: Partial<BackgroundJob> = {}): BackgroundJob =>
	({
		id,
		owner: 's',
		command: `cmd-${id}`,
		status: 'running',
		startedAt: 0,
		...extra,
	}) as BackgroundJob

const agent = (id: string, extra: Partial<SubagentActivity> = {}): SubagentActivity =>
	({
		viewId: id,
		id,
		description: `agent ${id}`,
		status: 'working',
		startedAt: 0,
		workflow: DEFAULT_AGENT_WORKFLOW,
		transcript: [],
		...extra,
	}) as unknown as SubagentActivity

describe('background list eviction', () => {
	beforeEach(() => vi.useFakeTimers())
	afterEach(() => vi.useRealTimers())

	it('keeps an ended job for the grace period, then drops it; running jobs stay', () => {
		vi.setSystemTime(100_000)
		const jobs = [job('run'), job('done', { status: 'exited', exitCode: 0, exitedAt: Date.now() })]
		expect(listedJobs(jobs, Date.now()).map((j) => j.id)).toEqual(['run', 'done'])
		vi.advanceTimersByTime(BACKGROUND_EVICT_MS - 1)
		expect(listedJobs(jobs, Date.now()).map((j) => j.id)).toEqual(['run', 'done'])
		vi.advanceTimersByTime(1)
		expect(listedJobs(jobs, Date.now()).map((j) => j.id)).toEqual(['run'])
	})

	it('names the moment the next ended row leaves', () => {
		const jobs = [job('a', { status: 'exited', exitedAt: 1_000 }), job('b')]
		const agents = [agent('x', { status: 'completed', completedAt: 5_000 })]
		expect(nextEvictionAt(jobs, agents, 2_000)).toBe(1_000 + BACKGROUND_EVICT_MS)
		expect(nextEvictionAt(jobs, agents, 1_000 + BACKGROUND_EVICT_MS)).toBe(
			5_000 + BACKGROUND_EVICT_MS,
		)
		expect(nextEvictionAt([job('b')], [], 0)).toBeUndefined()
	})

	it('drops ended agents and monitors from the rows but keeps the open one', () => {
		const jobs = [job('m', { kind: 'monitor', status: 'exited', exitedAt: 0 }), job('s')]
		const agents = [agent('a', { status: 'completed', completedAt: 0 })]
		const now = BACKGROUND_EVICT_MS
		expect(listedBackgroundRows(jobs, agents, [], now).map((r) => r.key)).toEqual(['job:s'])
		expect(listedBackgroundRows(jobs, agents, [], now, 'job:m').map((r) => r.key)).toEqual([
			'job:s',
			'job:m',
		])
	})

	it('counts only running work, in the list header and the running total', () => {
		const jobs = [job('s'), job('old', { status: 'exited', exitedAt: 0 })]
		const agents = [
			agent('a'),
			agent('b', { status: 'completed', completedAt: 0 }),
			agent('c', { status: 'failed', completedAt: 0 }),
		]
		const rows = listedBackgroundRows(jobs, agents, [], 1_000)
		expect(backgroundSubtitle(backgroundCounts(rows))).toBe('1 active shell · 1 active agent')
		expect(runningBackgroundCount({ jobs, agents, runningWorkflows: 2 })).toBe(4)
	})

	it('lists what ended since a moment, oldest first, and says what still runs', () => {
		const work = {
			jobs: [
				job('late', { status: 'exited', exitedAt: 300 }),
				job('before', { status: 'exited', exitedAt: 50 }),
				job('run'),
			],
			agents: [agent('mid', { status: 'completed', completedAt: 200 })],
		}
		const finished = finishedSince(work, 100)
		expect(finished).toEqual(['agent mid', 'cmd-late'])
		expect(awayBackgroundNote(finished, 1)).toBe(
			'2 background tasks finished while you were away (agent mid, cmd-late); 1 still running.',
		)
		expect(awayBackgroundNote([], 0)).toBeUndefined()
		expect(awayBackgroundNote([], 2)).toBe('2 still running.')
	})
})

describe('the line after a turn', () => {
	it('mentions background work only when some runs', () => {
		const at = new Date(0)
		expect(settleLine(60_000, [], at, undefined, true, 2)).toMatch(
			/Worked for .* · 2 running in the background$/,
		)
		expect(settleLine(60_000, [], at, undefined, true, 0)).not.toMatch(/background/)
		expect(settleLine(1_000, [], at, undefined, true, 1)).toBe('1 running in the background')
		expect(settleLine(1_000, [], at, undefined, true, 0)).toBeUndefined()
	})
})
