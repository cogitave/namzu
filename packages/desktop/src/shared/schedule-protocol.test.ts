import { describe, expect, it } from 'vitest'
import {
	SCHEDULE_HISTORY_MAX,
	isScheduleHistoryLimit,
	isScheduleJobId,
	readScheduleHistory,
	readScheduleJob,
	readScheduleJobs,
	readScheduleService,
} from './schedule-protocol.js'

const ID = '01920000-0000-7000-8000-00000000000a'
const row = { id: ID, name: 'a', state: 'active', schedule: 'Hourly', tz: 'UTC' }

describe('job ids', () => {
	it('accept only a lowercase UUID', () => {
		expect(isScheduleJobId(ID)).toBe(true)
		for (const bad of ['', '..', '../x', `${ID}x`, `x${ID}`, ID.toUpperCase(), `${ID}\n`, 1, null])
			expect(isScheduleJobId(bad)).toBe(false)
	})
	it('bound the history limit', () => {
		expect(isScheduleHistoryLimit(1)).toBe(true)
		expect(isScheduleHistoryLimit(SCHEDULE_HISTORY_MAX)).toBe(true)
		for (const bad of [0, SCHEDULE_HISTORY_MAX + 1, 2.5, '3', undefined, Number.NaN])
			expect(isScheduleHistoryLimit(bad)).toBe(false)
	})
})

describe('reading the list', () => {
	it('keeps known fields, drops rows with a bad id or state and counts them', () => {
		const read = readScheduleJobs({
			v: 1,
			jobs: [
				{ ...row, extra: 'x', folder: 'f\u001b[2J' },
				{ ...row, id: '../x' },
				{ ...row, state: 'surprising' },
				'nope',
			],
			problems: [{ message: 'broken', id: 'not-an-id' }, { nothing: true }],
		})
		expect(read?.jobs).toEqual([{ ...row, folder: 'f [2J' }])
		expect(read?.unreadable).toBe(3)
		expect(read?.problems).toEqual([{ message: 'broken' }])
		expect(read?.jobs[0]).not.toHaveProperty('extra')
	})
	it('refuses what is not a list', () => {
		for (const bad of [null, 'x', [], { v: 2, jobs: [] }, { v: 1 }, { v: 1, jobs: {} }])
			expect(readScheduleJobs(bad)).toBeUndefined()
	})
	it('bounds the rows', () => {
		const jobs = Array.from({ length: 600 }, () => row)
		expect(readScheduleJobs({ v: 1, jobs })?.jobs).toHaveLength(500)
	})
})

describe('reading a job', () => {
	const job = {
		...row,
		createdAt: '2026-11-01T00:00:00.000Z',
		updatedAt: '2026-11-01T00:00:00.000Z',
		createdBy: 'tool',
		prompt: 'a\nb\u0000c',
		permissions: { unmatched: 'deny', execution: 'sandbox', rules: 1, directories: 2 },
		budget: { maxIterations: 5, tokenBudget: 100, timeoutMs: 1000 },
		notify: { finished: false, failed: true, awaitingApproval: true },
		pauseAfterFailures: 3,
		counters: { runs: 1, failures: 0, failureStreak: 0 },
	}
	it("reads a full detail and keeps the prompt's lines", () => {
		const read = readScheduleJob({ v: 1, job })
		expect(read?.job.prompt).toBe('a\nbc')
		expect(read?.job.permissions).toMatchObject({ unmatched: 'deny', execution: 'sandbox' })
	})
	it('drops bidi, zero-width and C1 characters from the prompt', () => {
		const read = readScheduleJob({
			v: 1,
			job: { ...job, prompt: 'a\u202Eb\u2066c\u200Bd\u0085e\uFEFFf' },
		})
		expect(read?.job.prompt).toBe('abcdef')
	})
	it('drops a session id that is not a plain id, so it never reaches a command', () => {
		const lastRun = (sessionId: string) => ({
			runId: 'r1',
			status: 'succeeded',
			endedAt: '2026-11-01T00:00:00.000Z',
			sessionId,
		})
		expect(
			readScheduleJob({ v: 1, job: { ...job, lastRun: lastRun('x; touch /tmp/pwned #') } })?.job
				.lastRun?.sessionId,
		).toBeUndefined()
		expect(
			readScheduleJob({ v: 1, job: { ...job, lastRun: lastRun('01920000-aaaa') } })?.job.lastRun
				?.sessionId,
		).toBe('01920000-aaaa')
	})
	it('refuses a detail missing what a screen needs', () => {
		for (const key of ['createdAt', 'permissions', 'budget', 'notify', 'prompt', 'id'])
			expect(readScheduleJob({ v: 1, job: { ...job, [key]: undefined } })).toBeUndefined()
		expect(
			readScheduleJob({
				v: 1,
				job: { ...job, permissions: { unmatched: 'x', execution: 'host' } },
			}),
		).toBeUndefined()
		expect(readScheduleJob({ v: 2, job })).toBeUndefined()
	})
})

describe('reading history and the service', () => {
	it('keeps the four entry kinds and drops the unknown', () => {
		const at = '2026-11-30T10:00:00.000Z'
		const read = readScheduleHistory({
			v: 1,
			jobId: ID,
			entries: [
				{ kind: 'run', at, runId: 'r', status: 'completed', trigger: 'scheduled', startedAt: at },
				{ kind: 'skip', at, count: 1, reason: 'gate' },
				{ kind: 'missed', at, count: 2, reason: 'asleep' },
				{ kind: 'job', at, action: 'paused', by: 'operator' },
				{ kind: 'other', at },
			],
			more: 3,
		})
		expect(read?.entries.map((e) => e.kind)).toEqual(['run', 'skip', 'missed', 'job'])
		expect(read?.more).toBe(3)
		expect(readScheduleHistory({ v: 1, jobId: '../x', entries: [] })).toBeUndefined()
	})
	it('reads the service state and refuses an unknown one', () => {
		expect(readScheduleService({ v: 1, status: 'running', installed: true, name: 'n' })).toEqual({
			v: 1,
			status: 'running',
			installed: true,
			name: 'n',
		})
		expect(readScheduleService({ v: 1, status: 'weird', installed: true })).toBeUndefined()
	})
})
