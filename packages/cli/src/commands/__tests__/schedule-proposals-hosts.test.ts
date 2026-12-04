/**
 * Proposals from a job's own runs, as the surfaces show them: the desktop host's
 * job answer (read-only, fields named and never values), `namzu schedule show`
 * (text and JSON) and the terminal app's `/schedule` list. Only a proposal made
 * on the job's current revision counts as open.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	type Sandbox,
	confirmedJob,
	recordingContext,
	sandbox,
} from '../../schedule/__tests__/fixtures.js'
import { showCommand } from '../../schedule/commands/list.js'
import { pendingLines } from '../../schedule/pending-view.js'
import { findJob, updateJob } from '../../schedule/store/jobs.js'
import { addProposal } from '../../schedule/store/proposals.js'
import { createDesktopScheduleMethods } from '../desktop-host-schedule.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
	vi.stubEnv('NAMZU_HOME', sb.home)
})
afterEach(() => {
	vi.unstubAllEnvs()
	sb.cleanup()
})

function propose(jobId: string, revision: number, runId = 'run-1') {
	return addProposal(sb.paths, jobId, {
		runId,
		baseRevision: revision,
		reason: 'Nothing changes overnight.\u001b[31m',
		changes: { when: 'every 12h', prompt: 'Secret prompt text that must not travel' },
	})
}

describe('open proposals on every surface', () => {
	const methods = () =>
		createDesktopScheduleMethods({ pal: () => false, now: () => Date.now() }).methods

	it('the desktop job answer names the fields and the reason, never the values, and only for an open proposal', async () => {
		const job = confirmedJob(sb)
		const bare = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: Record<string, unknown>
		}
		expect(bare.job.proposals).toBeUndefined()
		const filed = propose(job.id, job.revision)
		const answer = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: { proposals: { id: string; runId: string; reason: string; fields: string[] }[] }
		}
		expect(answer.job.proposals).toHaveLength(1)
		expect(answer.job.proposals[0]).toMatchObject({
			id: filed.id,
			runId: 'run-1',
			fields: ['prompt', 'when'],
		})
		expect(answer.job.proposals[0]?.reason).not.toContain('\u001b')
		expect(JSON.stringify(answer)).not.toContain('Secret prompt text')
		// An edit by a person makes it stale, and it is no longer shown as open.
		updateJob(sb.paths, job.id, job.revision, (j) => j)
		const later = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: Record<string, unknown>
		}
		expect(later.job.proposals).toBeUndefined()
	})

	it('`schedule show` and the terminal app’s list say a proposal waits and how to look at it', async () => {
		const job = confirmedJob(sb)
		propose(job.id, job.revision)
		const lines = pendingLines(sb.paths, job.id, job.name).join('\n')
		expect(lines).toContain('Proposals   1 from its own runs')
		expect(lines).toContain(`namzu schedule proposal show ${job.name}`)
		expect(lines).toContain('nothing has changed')
		const shown = recordingContext()
		expect(await showCommand(shown, [job.name, '--home', sb.home])).toBe(0)
		expect(JSON.stringify(shown.out.printed) + shown.out.info.join('\n')).toContain('Proposals')
		const json = recordingContext()
		await showCommand(json, [job.name, '--json', '--home', sb.home])
		const payload = JSON.parse(String(json.out.printed[0])) as {
			proposals: { id: string; open: boolean }[]
		}
		expect(payload.proposals).toMatchObject([{ open: true }])
		expect(findJob(sb.paths, job.name)).toEqual(job)
	})

	it('a stale proposal is not announced as waiting', () => {
		const job = confirmedJob(sb)
		propose(job.id, job.revision)
		updateJob(sb.paths, job.id, job.revision, (j) => j)
		expect(pendingLines(sb.paths, job.id, job.name).join('\n')).not.toContain('Proposals')
	})
})
