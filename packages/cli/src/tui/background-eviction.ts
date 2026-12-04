/**
 * How long finished background work stays on the list, and what is counted as
 * still running.
 *
 * A shell, monitor or agent that has ended stays visible for a short grace
 * period (long enough to read how it ended) and then leaves the Background
 * list. Its output is not lost: the job's output stays readable through the
 * job tool and the conversation keeps the row that said it ended. Running work
 * is never evicted, and every count a person reads is of running work only.
 *
 * Pure: the clock is a parameter, so a test moves time itself.
 */

import type { BackgroundJob, SessionTimer } from '@namzu/sdk'
import type { SubagentActivity } from '../integrations/subagents/activity.js'
import { isRunning } from './background-agents.js'
import { type BackgroundRow, backgroundRows } from './background-view.js'

/** How long an ended task stays on the list. */
export const BACKGROUND_EVICT_MS = 30_000

/** When an ended job stopped, or `undefined` while it runs or when the end was not stamped. */
function jobEndedAt(job: BackgroundJob): number | undefined {
	return job.status === 'running' ? undefined : job.exitedAt
}

function agentEndedAt(agent: SubagentActivity): number | undefined {
	return isRunning(agent) ? undefined : agent.completedAt
}

/** The jobs still worth listing at `now`: running ones, and ended ones inside the grace period. */
export function listedJobs(jobs: readonly BackgroundJob[], now: number): readonly BackgroundJob[] {
	return jobs.filter((job) => {
		const ended = jobEndedAt(job)
		return ended === undefined || now - ended < BACKGROUND_EVICT_MS
	})
}

/** The agents still worth listing at `now`. */
export function listedAgents(
	agents: readonly SubagentActivity[],
	now: number,
): readonly SubagentActivity[] {
	return agents.filter((agent) => {
		const ended = agentEndedAt(agent)
		return ended === undefined || now - ended < BACKGROUND_EVICT_MS
	})
}

/**
 * The Background list's rows at `now`: {@link backgroundRows} without ended
 * work past its grace period. `keepKey` names the row the person has open, so
 * it does not vanish from under them.
 */
export function listedBackgroundRows(
	jobs: readonly BackgroundJob[],
	agents: readonly SubagentActivity[],
	timers: readonly SessionTimer[],
	now: number,
	keepKey?: string | null,
): readonly BackgroundRow[] {
	return backgroundRows(jobs, agents, timers).filter((row) => {
		if (row.key === keepKey) return true
		const ended =
			row.kind === 'job'
				? jobEndedAt(row.job)
				: row.kind === 'agent'
					? agentEndedAt(row.agent)
					: undefined
		return ended === undefined || now - ended < BACKGROUND_EVICT_MS
	})
}

/** The next moment something listed leaves it, or `undefined` when nothing will. */
export function nextEvictionAt(
	jobs: readonly BackgroundJob[],
	agents: readonly SubagentActivity[],
	now: number,
): number | undefined {
	let next: number | undefined
	for (const ended of [...jobs.map(jobEndedAt), ...agents.map(agentEndedAt)]) {
		if (ended === undefined) continue
		const at = ended + BACKGROUND_EVICT_MS
		if (at > now && (next === undefined || at < next)) next = at
	}
	return next
}

export interface BackgroundWork {
	readonly jobs: readonly BackgroundJob[]
	readonly agents: readonly SubagentActivity[]
	/** Workflow runs that have not ended. */
	readonly runningWorkflows?: number
}

/** How many pieces of background work are running now; ended ones never count. */
export function runningBackgroundCount(work: BackgroundWork): number {
	return (
		work.jobs.filter((job) => job.status === 'running').length +
		work.agents.filter(isRunning).length +
		(work.runningWorkflows ?? 0)
	)
}

function clip(text: string, max: number): string {
	const flat = text.replace(/\s+/gu, ' ').trim()
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

function jobName(job: BackgroundJob): string {
	return clip(job.kind === 'monitor' ? (job.description ?? job.command) : job.command, 32)
}

/** Names of work that ended after `since`, oldest first. */
export function finishedSince(work: BackgroundWork, since: number): readonly string[] {
	const ended: { at: number; name: string }[] = []
	for (const job of work.jobs) {
		const at = jobEndedAt(job)
		if (at !== undefined && at >= since) ended.push({ at, name: jobName(job) })
	}
	for (const agent of work.agents) {
		const at = agentEndedAt(agent)
		if (at !== undefined && at >= since) ended.push({ at, name: clip(agent.description, 32) })
	}
	return ended.sort((a, b) => a.at - b.at).map((entry) => entry.name)
}

/**
 * What the away recap adds about background work, one short sentence, or
 * `undefined` when there is nothing to say: `3 background tasks finished while
 * you were away (a, b, c); 1 still running.`
 */
export function awayBackgroundNote(
	finished: readonly string[],
	running: number,
): string | undefined {
	const parts: string[] = []
	if (finished.length > 0) {
		const shown = finished.slice(0, 3)
		const more = finished.length - shown.length
		const names = `${shown.join(', ')}${more > 0 ? `, +${more} more` : ''}`
		parts.push(
			`${finished.length} background ${finished.length === 1 ? 'task' : 'tasks'} finished while you were away (${names})`,
		)
	}
	if (running > 0) parts.push(`${running} still running`)
	return parts.length > 0 ? `${parts.join('; ')}.` : undefined
}
