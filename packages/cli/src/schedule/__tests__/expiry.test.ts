/**
 * A job's time box: written once as an absolute instant, bound by the
 * confirmation, ended by the scheduler, and invisible to a store that never
 * had one.
 */

import { NOOP_LOGGER } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { updateRequest } from '../../tui/schedule/tool-host.js'
import { JobRequestError, buildJob, confirmJob, editedJob, previewLines } from '../build.js'
import { confirmationView, describeChanges } from '../changes.js'
import { addCommand, editCommand } from '../commands/add.js'
import { listing, showCommand } from '../commands/list.js'
import { ScheduleDaemon } from '../daemon/daemon.js'
import type { CompiledJobPolicy } from '../policy.js'
import { foldHistory, readHistory } from '../store/history.js'
import {
	confirmationHolds,
	jobSecurityDigest,
	listJobs,
	readJob,
	updateJob,
} from '../store/jobs.js'
import { nextFireOf, readState } from '../store/state.js'
import { recordingContext } from './fixtures.js'
import { type Sandbox, confirmedJob, jobRequest, sandbox } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => sb.cleanup())

const NOW = new Date('2026-09-23T10:00:00Z')
const build = (over = {}, now = NOW) =>
	buildJob(jobRequest(sb, over), { paths: sb.paths, config: {}, now, osHome: sb.osHome })
const policy = { lines: [], network: false, diagnostics: [] } as unknown as CompiledJobPolicy

describe('creating a job with an expiry', () => {
	it('writes a relative time as one absolute instant, at creation', () => {
		const job = build({ expires: 'in 7d' })
		expect(job.expiresAt).toBe('2026-09-30T10:00:00.000Z')
		// Building again later does not move what was already written.
		const later = editedJob(
			job,
			build({ expiresAt: job.expiresAt }, new Date('2026-09-25T00:00:00Z')),
		)
		expect(later.expiresAt).toBe('2026-09-30T10:00:00.000Z')
	})

	it('reads a local time in the job’s zone', () => {
		const job = build({ expires: 'at 2026-10-01 17:00', tz: 'America/New_York' })
		expect(job.expiresAt).toBe('2026-10-01T21:00:00.000Z')
	})

	it('refuses an expiry that is not after the first run, in the past, or repeating', () => {
		// The first 03:00 UTC is 2026-09-24T03:00Z.
		expect(() => build({ expires: 'at 2026-09-24 03:00' })).toThrow(JobRequestError)
		expect(() => build({ expires: 'at 2026-09-24 03:00' })).toThrow(/not after the first run/)
		expect(() => build({ expires: 'at 2026-09-01 10:00' })).toThrow(/in the past/)
		expect(() => build({ expires: 'every 1h' })).toThrow(JobRequestError)
	})

	it('is shown in the confirmation and bound by its digest', () => {
		const job = build({ expires: 'in 7d' })
		expect(previewLines(job, policy, NOW).find((l) => l.startsWith('Expires'))).toContain(
			'2026-09-30T10:00:00.000Z',
		)
		const confirmed = confirmJob(job, 'cli-tty', NOW, { paths: sb.paths })
		expect(confirmationHolds(confirmed)).toBe(true)
		// Moved, or removed, by a hand edit of the file: no longer confirmed.
		expect(confirmationHolds({ ...confirmed, expiresAt: '2026-10-30T10:00:00.000Z' })).toBe(false)
		const { expiresAt: _gone, ...without } = confirmed
		expect(confirmationHolds(without)).toBe(false)
	})

	it('shows an edit of it among the changes to confirm', () => {
		const before = build({ expires: 'in 7d' })
		const after = editedJob(before, build({ expires: 'in 14d' }))
		const lines = describeChanges(
			confirmationView(before, policy, NOW),
			confirmationView(after, policy, NOW),
		)
		expect(lines.some((l) => l.startsWith('- Expires'))).toBe(true)
		expect(lines.some((l) => l.startsWith('+ Expires'))).toBe(true)
	})
})

describe('a store with no expiry', () => {
	it('keeps its digest, its version and its confirmation', () => {
		const job = confirmedJob(sb)
		expect(job.expiresAt).toBeUndefined()
		expect(job.v).toBe(1)
		expect(confirmationHolds(job)).toBe(true)
		expect(jobSecurityDigest(job)).not.toContain('expiresAt')
		expect(JSON.stringify(readJob(sb.paths, job.id))).not.toContain('expiresAt')
		expect(nextFireOf(job, {}, NOW)).toBe('2026-09-24T03:00:00.000Z')
	})

	it('reads back a job file written with an expiry, as a newer version', () => {
		const job = confirmedJob(sb, { expires: 'in 7d' }, NOW)
		expect(job.v).toBe(3)
		expect(readJob(sb.paths, job.id)?.expiresAt).toBe(job.expiresAt)
		expect(listing(job, readState(sb.paths, job.id)).expiresAt).toBe(job.expiresAt)
	})
})

describe('what the next run is', () => {
	it('is none once the next time is at or after the expiry', () => {
		const job = build({ expires: 'at 2026-09-24 04:00' })
		const active = { ...job, state: 'active' as const }
		expect(nextFireOf(active, {}, NOW)).toBe('2026-09-24T03:00:00.000Z')
		expect(nextFireOf(active, {}, new Date('2026-09-24T03:00:30Z'))).toBeUndefined()
	})
})

describe('the model changing it', () => {
	let current: ReturnType<typeof build>
	beforeEach(() => {
		current = build({ expires: 'in 7d' }, NOW)
	})
	const change = (changes: Parameters<typeof updateRequest>[1]) =>
		updateRequest(current, changes, sb.project)

	it('keeps it when the change does not mention it', () => {
		const request = change({ notifyOnFinish: false })
		expect(request.expiresAt).toBe(current.expiresAt)
		expect(request.expires).toBeUndefined()
	})

	it('replaces it with words, and removes it with never', () => {
		expect(change({ expires: 'in 30d' }).expires).toBe('in 30d')
		const removed = change({ expires: 'never' })
		expect(removed.expires).toBeUndefined()
		expect(removed.expiresAt).toBeUndefined()
	})

	it('refuses a schedule whose first run is after the kept expiry', () => {
		const request = { ...change({ when: 'at 2026-10-30 09:00' }), when: 'at 2026-10-30 09:00' }
		expect(() =>
			buildJob(
				{ ...request, folder: sb.project, createdBy: { surface: 'tool' } },
				{ paths: sb.paths, config: {}, now: NOW, osHome: sb.osHome },
			),
		).toThrow(/not after the first run.*give a new one with expires, or never/s)
	})
})

describe('the scheduler and an expiry', () => {
	let clock: number
	let spawned: number
	beforeEach(() => {
		clock = Date.parse('2026-09-23T02:59:50Z')
		spawned = 0
	})
	function daemon() {
		return new ScheduleDaemon({
			paths: sb.paths,
			log: NOOP_LOGGER,
			version: 'test',
			epoch: crypto.randomUUID(),
			maxConcurrentRuns: 2,
			notifications: false,
			spawnFire: () => {
				spawned++
				return { exited: new Promise<number | null>(() => {}), terminate: () => {} }
			},
			notify: async () => {},
			fingerprint: () => 'same',
			now: () => clock,
			monotonic: () => clock,
			watchJobs: false,
		})
	}

	it('runs before the instant, then ends the job as expired with no run at or after it', async () => {
		const job = confirmedJob(sb, { expires: 'at 2026-09-24 03:00' }, new Date(clock - 60_000))
		const d = daemon()
		await d.claimOwnership()
		await d.tick()
		clock = Date.parse('2026-09-23T03:00:02Z')
		await d.tick()
		expect(spawned).toBe(1)
		expect(readState(sb.paths, job.id).nextFireAt).toBeUndefined()
		expect(readJob(sb.paths, job.id)?.state).toBe('active')
		// The 24th's 03:00 is the expiry itself: it does not run.
		clock = Date.parse('2026-09-24T03:00:00Z')
		await d.tick()
		await d.settled()
		expect(spawned).toBe(1)
		expect(readJob(sb.paths, job.id)?.state).toBe('expired')
		const history = foldHistory(readHistory(sb.paths, job.id))
		expect(history.find((r) => r.kind === 'job' && r.action === 'expired')).toMatchObject({
			by: 'daemon',
			detail: expect.stringContaining('2026-09-24T03:00:00.000Z'),
		})
	})

	it('does not catch up a missed run once the time box is over', async () => {
		const job = confirmedJob(sb, { expires: 'at 2026-09-24 12:00' }, new Date(clock - 60_000))
		const d = daemon()
		await d.claimOwnership()
		await d.tick()
		// Down over 03:00 on the 24th; back after the box closed.
		clock = Date.parse('2026-09-24T12:30:00Z')
		await d.tick()
		await d.settled()
		expect(spawned).toBe(0)
		expect(readJob(sb.paths, job.id)?.state).toBe('expired')
	})

	it('holds a job whose expiry was changed in the file, and a job with none still runs', async () => {
		const edited = confirmedJob(sb, { expires: 'at 2026-09-24 12:00' }, new Date(clock - 60_000))
		updateJob(sb.paths, edited.id, edited.revision, (j) => ({ ...j, expiresAt: undefined }))
		const plain = confirmedJob(sb, { name: 'plain' }, new Date(clock - 60_000))
		const d = daemon()
		await d.claimOwnership()
		await d.tick()
		clock = Date.parse('2026-09-23T03:00:02Z')
		await d.tick()
		expect(spawned).toBe(1)
		expect(readJob(sb.paths, edited.id)?.state).toBe('pending-confirmation')
		expect(readJob(sb.paths, plain.id)?.state).toBe('active')
	})
})

describe('--expires on the command line', () => {
	const args = () => [
		'nightly',
		'--home',
		sb.home,
		'--prompt',
		'Check deps',
		'--when',
		'0 3 * * *',
		'--tz',
		'UTC',
		'--folder',
		sb.project,
		'--model',
		'deepseek/deepseek-chat',
		'--permissions',
		'read-only',
		'--yes',
	]

	it('adds a job with an absolute expiry, shows it, and an edit keeps or drops it', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, [...args(), '--expires', 'in 30d'])).toBe(0)
		const job = findByName()
		expect(job?.expiresAt).toBeDefined()
		expect(Date.parse(job?.expiresAt ?? '') - Date.now()).toBeGreaterThan(29 * 86_400_000)
		expect(ctx.out.info.join('\n')).toMatch(/Expires /)
		const shown = recordingContext()
		await showCommand(shown, ['nightly', '--home', sb.home])
		expect(shown.out.printed.join('\n')).toContain(job?.expiresAt)
		// An edit that says nothing about it keeps the same instant.
		expect(
			await editCommand(recordingContext(), [
				'nightly',
				'--home',
				sb.home,
				'--yes',
				'--notify-summary',
			]),
		).toBe(0)
		expect(findByName()?.expiresAt).toBe(job?.expiresAt)
		// `never` removes it.
		expect(
			await editCommand(recordingContext(), [
				'nightly',
				'--home',
				sb.home,
				'--yes',
				'--expires',
				'never',
			]),
		).toBe(0)
		expect(findByName()?.expiresAt).toBeUndefined()
	})

	it('refuses an expiry before the first run, and `never` on a new job', async () => {
		const early = recordingContext()
		expect(await addCommand(early, [...args(), '--expires', 'in 1m'])).toBe(64)
		expect(early.out.errors.join(' ')).toMatch(/not after the first run/)
		const never = recordingContext()
		expect(await addCommand(never, [...args(), '--expires', 'never'])).toBe(64)
		expect(never.out.errors.join(' ')).toMatch(/needs an existing job/)
	})
})

function findByName() {
	return listJobs(sb.paths).jobs.find((j) => j.name === 'nightly')
}
