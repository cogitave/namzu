/**
 * The setting that lets a run read messages, and `namzu schedule say`.
 *
 * The setting is confirmed with the job but kept in its own digest beside the main one, so a job made
 * before it existed, and a build that does not know it, read exactly what they always read. `say` goes to a
 * run that reads messages, or leaves a note; it never writes the job.
 */

import { createHash } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SESSION_CHILD_ENV, readPeerRecords } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { resolvePeerRuntime } from '../../integrations/peers/runtime.js'
import { listLocalTerminals } from '../../integrations/peers/send-once.js'
import { liveRunRecords } from '../../integrations/peers/send-person.js'
import type { sendToSession } from '../../integrations/peers/send-person.js'
import type { SessionSendReceipt } from '../../integrations/peers/send-person.js'
import { loadIdentity } from '../../integrations/state/identity.js'
import { __resetCliLoggerForTests } from '../../logging.js'
import { editedJob, steeringLine } from '../build.js'
import { buildJob } from '../build.js'
import { addCommand } from '../commands/add.js'
import { sayCommand } from '../commands/say.js'
import { type RunEndpoint, openRunEndpoint } from '../fire/run-endpoint.js'
import { readHistory } from '../store/history.js'
import {
	confirmationHolds,
	findJob,
	jobSecurityDigest,
	stableStringify,
	steeringDigest,
} from '../store/jobs.js'
import { readNotes } from '../store/notes.js'
import { emptyState, writeState } from '../store/state.js'
import type { ScheduleJob } from '../types.js'
import { type Sandbox, confirmedJob, jobRequest, recordingContext, sandbox } from './fixtures.js'

let sb: Sandbox
/** A short runtime folder of this test's own, so a test file running beside it never sees its records. */
let runtimeDir: string
const endpoints: RunEndpoint[] = []
beforeEach(() => {
	sb = sandbox()
	runtimeDir = mkdtempSync(join(tmpdir(), 'nsr-'))
	vi.stubEnv('XDG_RUNTIME_DIR', runtimeDir)
})
afterEach(async () => {
	for (const e of endpoints.splice(0)) await e.close()
	__resetCliLoggerForTests()
	removeTempDir(sb.root)
	removeTempDir(runtimeDir)
	vi.unstubAllEnvs()
})

const startRun = (job: ScheduleJob, sessionId = 'conversation-1'): void =>
	writeState(sb.paths, {
		...emptyState(job.id),
		activeRun: {
			runId: 'r1',
			key: '1',
			trigger: 'scheduled',
			startedAt: new Date().toISOString(),
			daemonEpoch: 'test',
			status: 'running',
			sessionId,
		},
	})

const actions = (jobId: string): string[] =>
	readHistory(sb.paths, jobId).flatMap((r) => (r.kind === 'job' ? [r.action] : []))

describe('the message setting of a job', () => {
	it('is on for a job a person creates, and the job is confirmed with it', () => {
		const job = confirmedJob(sb)
		expect(job.steering).toBe('person')
		expect(job.confirmation?.steeringDigest).toBe(steeringDigest('person'))
		expect(confirmationHolds(job)).toBe(true)
	})

	it('leaves the main digest exactly what a build that does not know the setting computes', () => {
		const job = confirmedJob(sb)
		// What an older build computes: the same fields, no setting. It compares this with the stored digest.
		const { steering: _s, confirmation: _c, ...legacy } = job
		const old = createHash('sha256')
			.update(
				stableStringify({
					prompt: job.prompt,
					folder: job.folder.canonical,
					trust: job.trust?.canonical ?? null,
					permissions: job.permissions,
					schedule: job.schedule,
					model: job.model,
					budget: job.budget,
					approvalTtlMs: job.approvalTtlMs,
					projectDigest: job.projectDigest,
					...(job.expiresAt !== undefined ? { expiresAt: job.expiresAt } : {}),
				}),
			)
			.digest('hex')
		expect(job.confirmation?.digest).toBe(old)
		expect(jobSecurityDigest(legacy as ScheduleJob)).toBe(old)
		expect(job.v).toBe(1)
	})

	it('a job from before the setting still holds and reads no messages', () => {
		const made = confirmedJob(sb)
		const { steering: _s, ...rest } = made
		const legacy: ScheduleJob = {
			...rest,
			confirmation: made.confirmation && {
				at: made.confirmation.at,
				surface: made.confirmation.surface,
				digest: made.confirmation.digest,
			},
		}
		expect(confirmationHolds(legacy)).toBe(true)
		expect(legacy.steering).toBeUndefined()
	})

	it('a hand edit that turns messages on or widens them no longer holds the confirmation', () => {
		const off = confirmedJob(sb, { steering: 'off' })
		expect(confirmationHolds(off)).toBe(true)
		expect(confirmationHolds({ ...off, steering: 'peers' })).toBe(false)
		const person = { ...off, steering: 'person' as const }
		expect(confirmationHolds(person)).toBe(false)
		// Dropping the digest while keeping the setting is the same hand edit.
		const { steeringDigest: _d, ...bare } = off.confirmation as NonNullable<
			ScheduleJob['confirmation']
		>
		expect(confirmationHolds({ ...off, steering: 'peers', confirmation: bare })).toBe(false)
	})

	it('an edit keeps what the job had unless the request names it, and a pure script reads none', () => {
		const current = confirmedJob(sb, { steering: 'peers' })
		const rebuilt = buildJob(jobRequest(sb), {
			paths: sb.paths,
			config: {},
			now: new Date(),
			jobId: current.id,
			osHome: sb.osHome,
		})
		expect(rebuilt.steering).toBeUndefined()
		expect(editedJob(current, rebuilt).steering).toBe('peers')
		const script = buildJob(
			jobRequest(sb, { name: 'sc', runKind: 'script', script: { body: 'true', shell: 'sh' } }),
			{
				paths: sb.paths,
				config: {},
				now: new Date(),
				osHome: sb.osHome,
			},
		)
		expect(script.steering).toBeUndefined()
	})

	it('--messages sets it at creation, the preview says it in words, and a bad value is refused', async () => {
		const base = [
			'steered',
			'--when',
			'0 3 * * *',
			'--tz',
			'UTC',
			'--prompt',
			'Check.',
			'--folder',
			sb.project,
			'--home',
			sb.home,
			'--permissions',
			'read-only',
			'--model',
			'deepseek/deepseek-chat',
			'--yes',
		]
		const ctx = recordingContext()
		expect(await addCommand(ctx, [...base, '--messages', 'peers'])).toBe(0)
		expect(findJob(sb.paths, 'steered').steering).toBe('peers')
		expect(JSON.stringify(ctx.out.printed) + ctx.out.info.join('\n')).toContain(
			steeringLine('peers').slice(0, 40),
		)
		const bad = recordingContext()
		expect(
			await addCommand(bad, [
				...base.map((a) => (a === 'steered' ? 'other' : a)),
				'--messages',
				'sometimes',
			]),
		).not.toBe(0)
		expect(bad.out.errors.join(' ')).toContain('--messages is off, person or peers')
	})
})

async function open(job: ScheduleJob) {
	const endpoint = await openRunEndpoint({
		home: sb.paths.home,
		cwd: sb.project,
		version: 'test',
		paths: sb.paths,
		jobId: job.id,
		jobName: job.name,
		runId: 'r1',
		sessionId: 'conversation-1',
		steering: 'person',
	})
	endpoints.push(endpoint)
	return endpoint
}

describe('namzu schedule say', () => {
	it('with no run in progress leaves a note and says so', async () => {
		const job = confirmedJob(sb)
		const ctx = recordingContext()
		expect(
			await sayCommand(ctx, [job.name, 'Skip', 'the', 'docs', '--home', sb.home], { env: {} }),
		).toBe(0)
		expect(readNotes(sb.paths, job.id).map((n) => n.text)).toEqual(['Skip the docs'])
		expect(JSON.stringify(ctx.out.printed)).toContain('No run is in progress')
		expect(actions(job.id)).toContain('note-added')
	})

	it('with a run that reads no messages leaves a note and says how to turn them on', async () => {
		const job = confirmedJob(sb, { steering: 'off' })
		startRun(job)
		const ctx = recordingContext()
		expect(await sayCommand(ctx, [job.name, 'hello', '--home', sb.home], { env: {} })).toBe(0)
		expect(JSON.stringify(ctx.out.printed)).toContain('reads no messages')
		expect(JSON.stringify(ctx.out.printed)).toContain('--messages person')
		expect(readNotes(sb.paths, job.id)).toHaveLength(1)
	})

	it('with a run that reads messages sends to that run by its id and reports what the run said', async () => {
		const job = confirmedJob(sb)
		loadIdentity(sb.paths.home)
		startRun(job)
		await open(job)
		const send = vi.fn(
			async (_options: Parameters<typeof sendToSession>[0]): Promise<SessionSendReceipt> => ({
				status: 'delivered',
				reason: 'took it',
			}),
		)
		const ctx = recordingContext()
		expect(
			await sayCommand(ctx, [job.name, 'hello', '--home', sb.home], {
				env: {},
				send,
				window: Promise.resolve(),
			}),
		).toBe(0)
		expect(send).toHaveBeenCalledTimes(1)
		expect(send.mock.calls[0]?.[0]).toMatchObject({ session: 'run:r1', message: 'hello' })
		expect(readNotes(sb.paths, job.id)).toEqual([])
		const refusing = vi.fn(
			async (_options: Parameters<typeof sendToSession>[0]): Promise<SessionSendReceipt> => ({
				status: 'refused',
				reason: 'The run said no.',
			}),
		)
		const bad = recordingContext()
		expect(
			await sayCommand(bad, [job.name, 'hello', '--home', sb.home], {
				env: {},
				send: refusing,
				window: Promise.resolve(),
			}),
		).toBe(1)
		expect(bad.out.errors.join(' ')).toContain('The run said no.')
	})

	it('is refused from inside a session, and never writes the job', async () => {
		const job = confirmedJob(sb)
		const before = JSON.stringify(findJob(sb.paths, job.name))
		const ctx = recordingContext()
		expect(
			await sayCommand(ctx, [job.name, 'hi', '--home', sb.home], {
				env: { [SESSION_CHILD_ENV]: '1' },
			}),
		).toBe(1)
		expect(readNotes(sb.paths, job.id)).toEqual([])
		expect(JSON.stringify(findJob(sb.paths, job.name))).toBe(before)
		await sayCommand(recordingContext(), [job.name, 'hi', '--home', sb.home], { env: {} })
		expect(JSON.stringify(findJob(sb.paths, job.name))).toBe(before)
	})

	it('needs a job and some words', async () => {
		const job = confirmedJob(sb)
		expect(await sayCommand(recordingContext(), [job.name, '--home', sb.home], { env: {} })).toBe(
			64,
		)
		expect(await sayCommand(recordingContext(), ['--home', sb.home], { env: {} })).toBe(64)
	})
})

describe('what is on disk', () => {
	it('a run record is skipped by a reader that does not know its kind, and the run fields are optional', async () => {
		const job = confirmedJob(sb)
		await open(job)
		const runtime = resolvePeerRuntime(sb.paths.home)
		const [record] = readPeerRecords(runtime.sessionsDir).filter((p) => p.kind === 'run')
		// A reader of an earlier build parses `kind` against its own list: an unknown one fails the record, which
		// the registry reader skips. Simulate it with the earlier list.
		const earlier = ['tui', 'exec', 'resident', 'scheduled', 'cli', 'person', 'net']
		expect(earlier.includes(record?.kind as string)).toBe(false)
		// Every other field of the record is one the earlier shape already has, plus two optional ones it strips.
		expect(Object.keys(record ?? {})).toEqual(expect.arrayContaining(['jobName', 'runId']))
	})

	it('the roster lists a run that reads messages as schedule:<job>, messageable, beside the terminals', async () => {
		const job = confirmedJob(sb)
		await open(job)
		const rows = await listLocalTerminals({ home: sb.paths.home, cwd: sb.project, version: 'test' })
		expect(rows).toHaveLength(1)
		expect(rows[0]).toMatchObject({
			title: 'schedule:nightly',
			acceptsMessages: true,
			run: true,
			named: true,
		})
	})

	it('a run is addressed by its whole id or a long prefix of it, never a short one that could be another job’s', async () => {
		const job = confirmedJob(sb)
		const endpoint = await openRunEndpoint({
			home: sb.paths.home,
			cwd: sb.project,
			version: 'test',
			paths: sb.paths,
			jobId: job.id,
			jobName: job.name,
			runId: '01a23dd2-4e07-7227-9399-8e542dbe9137',
			sessionId: 'conversation-1',
			steering: 'person',
		})
		endpoints.push(endpoint)
		const find = (value: string, by: 'job' | 'run' = 'run') =>
			liveRunRecords({ home: sb.paths.home }, { by, value }).length
		expect(find('01a23dd2-4e07-7227-9399-8e542dbe9137')).toBe(1)
		expect(find('01a23dd2-4e07')).toBe(1)
		expect(find('01a23dd')).toBe(0)
		expect(find('0')).toBe(0)
		expect(find('nightly', 'job')).toBe(1)
		expect(find('night', 'job')).toBe(0)
	})
})
