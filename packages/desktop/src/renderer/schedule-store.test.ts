import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	refreshSchedule,
	resetScheduleStore,
	runScheduleAction,
	scheduleMark,
} from './schedule-store.js'

afterEach(() => resetScheduleStore())

const ID = '01920000-0000-7000-8000-000000000001'
const jobs = (state: string, extra: object = {}) => ({
	v: 1 as const,
	problems: [],
	jobs: [{ id: ID, name: 'brief', state, schedule: 's', tz: 'UTC', ...extra }],
})

describe('the schedule store', () => {
	it('keeps for the next start that the engine answered, so the sidebar row is on the first frame', async () => {
		const kept = new Map<string, string>()
		vi.stubGlobal('localStorage', {
			getItem: (key: string) => kept.get(key) ?? null,
			setItem: (key: string, value: string) => void kept.set(key, value),
		})
		try {
			await refreshSchedule({ scheduleJobs: async () => jobs('active') as never })
			expect([...kept.values()]).toEqual(['true'])
		} finally {
			vi.unstubAllGlobals()
		}
	})

	it('draws no mark where the engine cannot answer', () => {
		const none = { jobs: undefined, service: undefined, error: undefined, loaded: true }
		expect(scheduleMark({ ...none, supported: false })).toBe(false)
		expect(scheduleMark({ ...none, supported: undefined, loaded: false })).toBe(false)
	})

	it('draws the mark for a waiting run and clears it once that is answered', () => {
		const view = (v: ReturnType<typeof jobs>) => ({
			supported: true,
			jobs: v as never,
			service: null,
			error: undefined,
			loaded: true,
		})
		expect(scheduleMark(view(jobs('active', { activeRun: { status: 'awaiting-approval' } })))).toBe(
			true,
		)
		expect(scheduleMark(view(jobs('active')))).toBe(false)
	})

	it('runs an action through the bridge and reads the list again afterwards', async () => {
		const scheduleJobs = vi.fn(async () => jobs('paused', { pausedBy: 'operator' }) as never)
		const scheduleAction = vi.fn(async () => ({
			v: 1 as const,
			ok: true,
			message: 'brief paused.',
		}))
		const result = await runScheduleAction({ scheduleJobs, scheduleAction } as never, 'pause', ID)
		expect(result).toEqual({ ok: true, message: 'brief paused.' })
		expect(scheduleAction).toHaveBeenCalledWith('pause', ID)
		expect(scheduleJobs).toHaveBeenCalledTimes(1)
	})

	it('hands a refusal back as a line and not as a throw', async () => {
		const scheduleAction = vi.fn(async () => ({
			v: 1 as const,
			ok: false,
			message:
				'brief changed since it was confirmed; confirm it with `namzu schedule confirm brief`',
		}))
		const result = await runScheduleAction(
			{ scheduleJobs: async () => jobs('paused') as never, scheduleAction } as never,
			'resume',
			ID,
		)
		expect(result.ok).toBe(false)
		expect(result.message).toContain('namzu schedule confirm')
	})

	it('says so when the bridge cannot change tasks, or fails', async () => {
		expect((await runScheduleAction({} as never, 'pause', ID)).ok).toBe(false)
		expect(
			(await runScheduleAction({ scheduleAction: async () => null } as never, 'pause', ID)).message,
		).toContain('cannot change')
		const failing = await runScheduleAction(
			{
				scheduleAction: async () => {
					throw new Error('boom')
				},
			} as never,
			'pause',
			ID,
		)
		expect(failing.ok).toBe(false)
	})
})
