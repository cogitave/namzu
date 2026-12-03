/**
 * The host side of `schedule_self`: what a scheduled run may do about its own
 * job, bound to that run at the moment the session is built.
 *
 * The job and the run are fixed here, so the tool has nothing to name another
 * job with. A note goes through the notes store (as a note from a run, quoted
 * to the next run as unverified), a pause records `pausedBy: 'run'`, and a
 * proposal is filed beside the job (see `store/proposals.ts`). Nothing here
 * writes the job's confirmed fields: the only job write is the pause, which is
 * not part of the confirmation digest and only narrows what the job does.
 */

import { type ScheduleSelfHost, scanSchedulePrompt } from '@namzu/sdk'
import { readPermissionLayers } from '../config/load.js'
import type { NamzuCliConfig } from '../config/schema.js'
import { JobRequestError } from './build.js'
import { editedJobFrom } from './commands/add.js'
import type { SchedulePaths } from './paths.js'
import { allowsCommands, compileJobPolicy } from './policy.js'
import { appendHistory } from './store/history.js'
import { readJob, updateJob } from './store/jobs.js'
import { addNote } from './store/notes.js'
import {
	type ProposalChanges,
	ScheduleProposalError,
	addProposal,
	carryProposals,
} from './store/proposals.js'
import type { ScheduleJob } from './types.js'

export interface ScheduleSelfDeps {
	readonly paths: SchedulePaths
	readonly jobId: string
	readonly runId: string
	readonly config: Pick<NamzuCliConfig, 'limits'>
	readonly now?: () => Date
}

/** The flags the ordinary edit takes for these changes. `=` keeps a value that starts with dashes whole. */
export function editArgvFor(changes: ProposalChanges): string[] {
	return [
		...(changes.prompt !== undefined ? [`--prompt=${changes.prompt}`] : []),
		...(changes.when !== undefined ? [`--when=${changes.when}`] : []),
		...(changes.budget?.maxIterations !== undefined
			? [`--max-iterations=${changes.budget.maxIterations}`]
			: []),
		...(changes.budget?.tokenBudget !== undefined
			? [`--token-budget=${changes.budget.tokenBudget}`]
			: []),
		...(changes.budget?.timeoutMs !== undefined ? [`--timeout=${changes.budget.timeoutMs}`] : []),
	]
}

/**
 * Why a run's proposal may not stand, or undefined. The floor a model's own job proposals have:
 * nothing it can propose sets a gate, a watch, `unmatched: allow` or wider permissions, and the
 * job it would produce may not combine web or browser access with a shell on the host.
 */
export function proposalProblem(
	paths: SchedulePaths,
	config: Pick<NamzuCliConfig, 'limits'>,
	job: ScheduleJob,
	changes: ProposalChanges,
	now: Date,
): string | undefined {
	if (job.state === 'completed' || job.state === 'expired')
		return `${job.name} is ${job.state} and will not run again`
	if (changes.when !== undefined && job.schedule.kind === 'watch')
		return 'this job runs when something it watches changes; its schedule is the person’s to change'
	let candidate: ScheduleJob
	try {
		candidate = editedJobFrom(paths, config, job, editArgvFor(changes), now)
	} catch (error) {
		return error instanceof JobRequestError || error instanceof Error
			? error.message
			: String(error)
	}
	const layers = readPermissionLayers({
		cwd: candidate.folder.canonical,
		env: { ...process.env, NAMZU_HOME: paths.home },
		...(candidate.workspace === 'none' ? { includeProject: false } : {}),
	})
	const policy = compileJobPolicy(candidate.permissions, {
		layers,
		namzuHome: paths.home,
		folder: candidate.folder,
	})
	const scripted = candidate.runKind === 'script' || candidate.runKind === 'script+agent'
	if (
		policy.network &&
		candidate.permissions.execution === 'host' &&
		(scripted || candidate.gate !== undefined || allowsCommands(candidate.permissions))
	)
		return 'a job that can reach the web or a browser and also run commands on this machine cannot be changed by a proposal from its own run; leave a note and the person decides'
	return undefined
}

export function createScheduleSelfHost(deps: ScheduleSelfDeps): ScheduleSelfHost {
	const now = () => (deps.now ?? (() => new Date()))()
	const fresh = (): ScheduleJob => {
		const job = readJob(deps.paths, deps.jobId)
		if (!job) throw new Error('this job can no longer be read')
		return job
	}
	return {
		async note(text) {
			const job = fresh()
			const findings = scanSchedulePrompt(text)
			const note = addNote(deps.paths, job.id, text, { surface: 'run', now: now() })
			appendHistory(deps.paths, job.id, {
				v: 1,
				kind: 'job',
				at: note.at,
				action: 'note-added',
				by: 'run',
				detail: `note ${note.id}, ${Buffer.byteLength(note.text, 'utf8')} bytes, from run ${deps.runId}${findings.length > 0 ? ` (flagged: ${findings.join('; ')})` : ''}`,
			})
			return { id: note.id }
		},

		async pause(reason) {
			const job = fresh()
			if (job.state === 'paused') return { alreadyPaused: true }
			if (job.state !== 'active')
				throw new Error(`this job is ${job.state}; there is nothing to pause`)
			const at = now()
			const next = updateJob(
				deps.paths,
				job.id,
				job.revision,
				(j) => ({ ...j, state: 'paused', pausedAt: at.toISOString(), pausedBy: 'run' }),
				at,
			)
			// Pausing changes nothing the job does when it runs, so a proposal already made on the
			// revision before it is still made on the job as it stands.
			carryProposals(deps.paths, job.id, job.revision, next.revision)
			appendHistory(deps.paths, job.id, {
				v: 1,
				kind: 'job',
				at: at.toISOString(),
				action: 'paused',
				by: 'run',
				detail: `run ${deps.runId} paused the job: ${reason.replace(/\s+/g, ' ').slice(0, 300)}`,
			})
			return { alreadyPaused: false }
		},

		async propose({ changes, reason }) {
			const job = fresh()
			const at = now()
			const problem = proposalProblem(deps.paths, deps.config, job, changes, at)
			if (problem) throw new ScheduleProposalError(problem)
			const filed = addProposal(deps.paths, job.id, {
				runId: deps.runId,
				baseRevision: job.revision,
				reason,
				changes,
				now: at,
			})
			appendHistory(deps.paths, job.id, {
				v: 1,
				kind: 'job',
				at: at.toISOString(),
				action: 'proposal-added',
				by: 'run',
				detail: `proposal ${filed.id} from run ${deps.runId} on revision ${job.revision}: ${Object.keys(changes).join(', ')}`,
			})
			return { id: filed.id }
		},
	}
}
