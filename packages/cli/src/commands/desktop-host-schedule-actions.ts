/**
 * The Scheduled screen's four actions over the desktop host: pause, resume, run now and delete. The
 * rules live in `schedule/commands/lifecycle.ts` (`pauseJob`, `queueRunNow`, `performRemove`), the
 * same functions the terminal commands call, so the claim on a job, the confirmation digest and the
 * permission floor mean what they mean there. This file only validates the request and answers in a
 * fixed shape.
 *
 * Narrow by construction: every method takes exactly `{ id }`, the id has to be a UUID and has to
 * name a job file that exists, a Pal host refuses, and nothing here starts a scheduler. A job that
 * has not been confirmed (or changed since) cannot be resumed or run from here; the answer says to
 * confirm it in the terminal. Deleting a job with a run in progress, a run waiting for an answer or a
 * result still being delivered is left to the terminal, where `--force` says what it throws away.
 */

import { namzuHomePath } from '../integrations/state/home.js'
import { pauseJob, performRemove, queueRunNow } from '../schedule/commands/lifecycle.js'
import { type SchedulePaths, schedulePaths } from '../schedule/paths.js'
import { readJob } from '../schedule/store/jobs.js'
import { readState } from '../schedule/store/state.js'
import { SCHEDULE_JOB_ID } from './desktop-host-schedule.js'

export interface ScheduleActionAnswer {
	v: 1
	ok: boolean
	/** One plain line for the person: what was done, or why it was not. */
	message: string
	/** The job's state after the step, when it has one. */
	state?: string
}

export const SCHEDULE_ACTION_METHODS = [
	'namzu/schedule/pause',
	'namzu/schedule/resume',
	'namzu/schedule/run',
	'namzu/schedule/delete',
] as const

interface ActionDeps {
	pal: () => boolean
	home?: string
}

function jobIdOf(params: unknown): string {
	if (!params || typeof params !== 'object' || Array.isArray(params))
		throw new Error('Invalid schedule request.')
	const record = params as Record<string, unknown>
	if (Object.keys(record).some((key) => key !== 'id')) throw new Error('Invalid schedule request.')
	const id = record.id
	if (typeof id !== 'string' || !SCHEDULE_JOB_ID.test(id)) throw new Error('Invalid job id.')
	return id
}

export function createDesktopScheduleActions(deps: ActionDeps) {
	/** The id, checked, with the paths it lives under and the job it names (which must exist). */
	const target = (params: unknown) => {
		const id = jobIdOf(params)
		if (deps.pal()) throw new Error('Pals do not change the host schedule.')
		const paths: SchedulePaths = schedulePaths(namzuHomePath(deps.home))
		let job: ReturnType<typeof readJob>
		try {
			job = readJob(paths, id)
		} catch {
			throw new Error('This job cannot be read.')
		}
		if (!job || job.id !== id) throw new Error('No such job.')
		return { paths, job }
	}
	const answer = (step: {
		ok: boolean
		message: string
		state?: string
	}): ScheduleActionAnswer => ({
		v: 1,
		ok: step.ok,
		message: step.message,
		...(step.state ? { state: step.state } : {}),
	})
	return {
		methods: {
			'namzu/schedule/pause': async (params?: Record<string, unknown>) => {
				const { paths, job } = target(params)
				return answer(pauseJob(paths, job.id, false))
			},
			'namzu/schedule/resume': async (params?: Record<string, unknown>) => {
				const { paths, job } = target(params)
				return answer(pauseJob(paths, job.id, true))
			},
			'namzu/schedule/run': async (params?: Record<string, unknown>) => {
				const { paths, job } = target(params)
				return answer(await queueRunNow(paths, job.id))
			},
			'namzu/schedule/delete': async (params?: Record<string, unknown>) => {
				const { paths, job } = target(params)
				let state: ReturnType<typeof readState>
				try {
					state = readState(paths, job.id)
				} catch {
					return answer({
						ok: false,
						message: `${job.name} has a state file that cannot be read; remove it from a terminal: namzu schedule remove ${job.name}`,
					})
				}
				if (state.activeRun || state.deliveryPending?.length) {
					return answer({
						ok: false,
						message: `${job.name} has a run in progress, waiting for an answer, or a result still being delivered. Remove it from a terminal, where that is spelled out: namzu schedule remove ${job.name}`,
					})
				}
				return answer(await performRemove(paths, job, state, false))
			},
		},
	}
}
