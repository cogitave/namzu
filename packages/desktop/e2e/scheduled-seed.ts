/**
 * Writes five scheduled jobs in the states the Scheduled screen draws, plus history, into a Namzu
 * home, by the CLI's own builders (so each job carries a real confirmation digest). Run from
 * packages/cli with tsx:  node --import tsx e2e-seed.ts <home> <project-folder> [empty]
 * Used by scheduled-view.test.mjs; touches only the home it is given.
 */
import { writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { buildJob, confirmJob } from '../../cli/src/schedule/build.js'
import { schedulePaths } from '../../cli/src/schedule/paths.js'
import { appendHistory } from '../../cli/src/schedule/store/history.js'
import { createJob, updateJob } from '../../cli/src/schedule/store/jobs.js'
import { writeState } from '../../cli/src/schedule/store/state.js'
import type { ScheduleJob, ScheduleJobState } from '../../cli/src/schedule/types.js'

const [home, project, mode] = process.argv.slice(2)
if (!home || !project) throw new Error('usage: <home> <project> [empty]')
const paths = schedulePaths(home)
const now = new Date()
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()
const H = 3_600_000
const MIN = 60_000

const ids = {
	digest: '01920000-0000-7000-8000-000000000001',
	release: '01920000-0000-7000-8000-000000000002',
	disk: '01920000-0000-7000-8000-000000000003',
	export: '01920000-0000-7000-8000-000000000004',
	invoice: '01920000-0000-7000-8000-000000000005',
	done: '01920000-0000-7000-8000-000000000006',
}

function make(
	over: Parameters<typeof buildJob>[0],
	id: string,
	confirmedAt = new Date(now.getTime() - 30 * 24 * H),
): ScheduleJob {
	const built = buildJob(over, { paths, config: {}, now: confirmedAt, osHome: dirname(project) })
	return createJob(paths, confirmJob({ ...built, id }, 'cli-tty', confirmedAt, { paths }))
}

if (mode !== 'empty') {
	const base = { folder: project, createdBy: { surface: 'cli' as const } }
	const digest = make(
		{
			...base,
			name: 'morning-pr-digest',
			prompt:
				'Summarise the open pull requests in this repository: who opened each one, how long it has waited, and what blocks it. Write the digest to notes/pr-digest.md. Do not comment on any pull request.',
			when: '30 8 * * 1-5',
			tz: 'Europe/Istanbul',
			permissions: { preset: 'edit-in-folder' },
			model: 'deepseek/deepseek-chat',
			pauseAfterFailures: 3,
			budget: { maxIterations: 20, tokenBudget: 200_000, timeoutMs: 15 * MIN },
			gate: { command: "gh pr list --state open --json number | jq 'length > 0'", timeoutMs: 5000 },
		},
		ids.digest,
	)
	const release = make(
		{
			...base,
			name: 'release-notes-draft',
			prompt: 'Draft the release notes from the merged pull requests since the last tag.',
			when: '0 16 * * 5',
			tz: 'Europe/Istanbul',
			permissions: { preset: 'read-only' },
			model: 'deepseek/deepseek-chat',
		},
		ids.release,
	)
	const disk = make(
		{
			...base,
			name: 'disk-watch',
			prompt: '',
			when: 'every 30m',
			runKind: 'script',
			script: { body: 'df -h /var | tail -1', shell: 'sh', timeoutMs: 20_000 },
			permissions: { preset: 'read-only' },
		},
		ids.disk,
	)
	const exportJob = make(
		{
			...base,
			name: 'nightly-export-check',
			prompt: 'Check that last night\'s export finished and the file is not empty.',
			when: '0 2 * * *',
			tz: 'Europe/Istanbul',
			permissions: { preset: 'read-only' },
			model: 'deepseek/deepseek-chat',
			pauseAfterFailures: 3,
			budget: { maxIterations: 20, tokenBudget: 200_000, timeoutMs: 15 * MIN },
		},
		ids.export,
	)
	const invoice = make(
		{
			...base,
			name: 'quarterly-invoice-sweep',
			prompt: 'List unpaid invoices older than 30 days and write a reminder draft for each.',
			when: '0 9 1 1,4,7,10 *',
			tz: 'Europe/Istanbul',
			permissions: { preset: 'read-only' },
			model: 'deepseek/deepseek-chat',
		},
		ids.invoice,
	)

	const done = make(
		{
			...base,
			name: 'one-off-migration-check',
			prompt: 'Check that the migration finished.',
			when: '0 3 * * *',
			tz: 'Europe/Istanbul',
			permissions: { preset: 'read-only' },
			model: 'deepseek/deepseek-chat',
		},
		ids.done,
	)

	const state = (job: ScheduleJob, over: Partial<ScheduleJobState>): void =>
		writeState(paths, {
			v: 1,
			kind: 'schedule-state',
			jobId: job.id,
			counters: { runs: 0, failures: 0, failureStreak: 0 },
			...over,
		})
	const run = (
		job: ScheduleJob,
		n: number,
		agoMs: number,
		status: string,
		extra: Record<string, unknown> = {},
	) =>
		appendHistory(paths, job.id, {
			v: 1,
			kind: 'run',
			at: ago(agoMs),
			runId: `${job.id.slice(-4)}-run${n}`,
			key: `k${job.id.slice(-4)}${n}`,
			trigger: 'scheduled',
			startedAt: ago(agoMs + 90_000),
			endedAt: ago(agoMs),
			status: status as 'completed',
			...extra,
		} as never)

	state(digest, {
		counters: { runs: 41, failures: 1, failureStreak: 0, skips: 6 },
		lastRun: {
			runId: `${digest.id.slice(-4)}-run1`,
			status: 'completed',
			endedAt: ago(2 * H),
			sessionId: 'sess-digest-1',
			refusedCalls: 2,
		},
	})
	// History is appended as it happens: the oldest run first.
	run(digest, 5, 98 * H, 'completed', { summary: 'Digest posted, 9 pull requests' })
	run(digest, 4, 74 * H, 'awaiting-approval', { reason: 'Waiting for approval: run a shell command' })
	run(digest, 3, 50 * H, 'completed', { summary: 'Digest posted, 4 pull requests' })
	run(digest, 2, 26 * H, 'skipped', { reason: 'Gate was silent, no model call', skipKind: 'silent' })
	run(digest, 1, 2 * H, 'completed', {
		sessionId: 'sess-digest-1',
		summary: 'Posted a digest of 6 open pull requests to the team notes file. Two need a reviewer.',
		usage: { totalTokens: 41_000 },
		refusedCalls: { count: 2 },
	})

	state(release, {
		counters: { runs: 3, failures: 0, failureStreak: 0 },
		activeRun: {
			runId: 'rel-run-1',
			key: 'krel1',
			trigger: 'scheduled',
			startedAt: ago(20 * MIN),
			daemonEpoch: 'e1',
			status: 'awaiting-approval',
			sessionId: 'sess-release-1',
			handoff: { reason: 'run a shell command' },
		},
	})
	state(disk, {
		counters: { runs: 480, failures: 0, failureStreak: 0, skips: 470 },
		lastRun: {
			runId: 'disk-run1',
			status: 'skipped',
			endedAt: ago(18 * MIN),
			reason: 'gate was silent',
		},
	})
	state(exportJob, {
		counters: { runs: 9, failures: 3, failureStreak: 3 },
		lastRun: { runId: 'exp-run1', status: 'failed', endedAt: ago(8 * H), failedCalls: 1 },
	})
	run(exportJob, 1, 8 * H, 'failed', { reason: 'The export file was empty' })
	updateJob(paths, exportJob.id, exportJob.revision, (j) => ({
		...j,
		state: 'paused',
		pausedAt: ago(8 * H),
		pausedBy: 'auto-failure-streak',
	}))
	updateJob(paths, done.id, done.revision, (j) => ({ ...j, state: 'completed' }))
	state(invoice, { counters: { runs: 2, failures: 0, failureStreak: 0 } })
	updateJob(paths, invoice.id, invoice.revision, (j) => ({
		...j,
		state: 'paused',
		pausedAt: ago(40 * 24 * H),
		pausedBy: 'operator',
	}))
	// A file edited by hand since the confirmation: the job is held, whatever its state says.
	writeFileSync(
		paths.job(invoice.id),
		JSON.stringify({
			...JSON.parse(JSON.stringify({ ...invoice, state: 'active' })),
			prompt: 'List unpaid invoices older than 30 days and send a reminder for each.',
		}),
	)
}
