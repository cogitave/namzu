/**
 * A watch job end to end through the daemon, with a fake tool server and a
 * fake clock: nothing waits on real time. The server is the connector seam
 * (`WatchConnector`); `watch-connector.test.ts` drives the real MCP client
 * against a scripted server.
 */

import { readdirSync } from 'node:fs'
import { NOOP_LOGGER } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { confirmJob } from '../build.js'
import {
	type DaemonNotice,
	type FireSpawnRequest,
	ScheduleDaemon,
	type SpawnedRun,
} from '../daemon/daemon.js'
import { writeRunResult } from '../fire/result.js'
import { isClaimed } from '../store/claims.js'
import { foldHistory, readHistory } from '../store/history.js'
import { readJob, updateJob } from '../store/jobs.js'
import { readState } from '../store/state.js'
import type { ScheduleJob } from '../types.js'
import { readWatchEvent } from '../watch/event.js'
import type { WatchConnector, WatchOpen } from '../watch/hub.js'
import { type Sandbox, confirmedJob, sandbox } from './fixtures.js'

let sb: Sandbox
let clock: number
let spawned: FireSpawnRequest[]
let notices: DaemonNotice[]

beforeEach(() => {
	sb = sandbox()
	clock = Date.parse('2026-09-23T10:00:00Z')
	spawned = []
	notices = []
})
afterEach(() => sb.cleanup())

/** A tool server that holds one resource and tells whoever watches it. */
class FakeServer {
	text: string | null = 'v1'
	opens = 0
	stops = 0
	refuse: string | undefined
	readonly hooks = new Map<
		string,
		{ readonly onUpdate: () => void; readonly onLost: (reason: string) => void }
	>()

	readonly connector: WatchConnector = {
		open: async (job, hooks): Promise<WatchOpen> => {
			this.opens++
			if (this.refuse) return { ok: false, reason: this.refuse }
			this.hooks.set(job.id, hooks)
			return {
				ok: true,
				handle: {
					read: async () => this.text,
					stop: async () => {
						this.stops++
						this.hooks.delete(job.id)
					},
				},
			}
		},
	}

	update(jobId: string, text: string | null): void {
		this.text = text
		this.hooks.get(jobId)?.onUpdate()
	}
}

function spawn(req: FireSpawnRequest): SpawnedRun {
	spawned.push(req)
	writeRunResult(sb.paths, {
		v: 1,
		kind: 'schedule-run-result',
		runId: req.runId,
		jobId: req.job.id,
		exitCode: 0,
		startedAt: new Date(clock).toISOString(),
		endedAt: new Date(clock).toISOString(),
		status: 'completed',
		summary: 'done',
	})
	return { exited: Promise.resolve(0), terminate: () => {} }
}

function daemon(
	server: FakeServer | undefined,
	over: { retryMs?: number; readGapMs?: number } = {},
): ScheduleDaemon {
	return new ScheduleDaemon({
		paths: sb.paths,
		log: NOOP_LOGGER,
		version: 'test',
		epoch: crypto.randomUUID(),
		maxConcurrentRuns: 2,
		notifications: true,
		spawnFire: spawn,
		notify: async (n) => {
			notices.push(n)
		},
		fingerprint: () => 'same',
		now: () => clock,
		monotonic: () => clock,
		watchJobs: false,
		...(server
			? {
					watchConnector: server.connector,
					watchRetryMs: over.retryMs ?? 60_000,
					// Most tests drive updates faster than the real gap; `the read gap` below keeps it.
					watchReadGapMs: over.readGapMs ?? 0,
				}
			: {}),
	})
}

/** A control or direction-override character: nothing a server said may reach a screen with one. */
const unsafe = (text: string): boolean =>
	[...text].some((c) => (c.codePointAt(0) ?? 0) < 32 || c === '\u202e')

const WATCH = {
	server: 'tickets',
	uri: 'tickets://open',
	serverDigest: 'a'.repeat(64),
	serverSummary: 'runs fake-tickets-server',
} as const

function watchJob(over: Partial<NonNullable<Parameters<typeof confirmedJob>[1]>['watch']> = {}) {
	return confirmedJob(sb, { watch: { ...WATCH, ...over }, when: '' }, new Date(clock))
}

/** Open the watch and let its first read be taken. */
async function start(d: ScheduleDaemon): Promise<void> {
	await d.claimOwnership()
	await d.tick()
	await d.settled()
}

describe('listening', () => {
	it('opens the watch of an active job and takes the first read as the baseline, running nothing', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		expect(server.opens).toBe(1)
		expect(spawned).toHaveLength(0)
		const state = readState(sb.paths, job.id)
		expect(state.watch?.lastSeen?.digest).toMatch(/^[0-9a-f]{64}$/)
		expect(state.watch?.status?.kind).toBe('watching')
		expect(state.queued).toBeUndefined()
	})

	it('does not listen for a job that is paused or not confirmed', async () => {
		const server = new FakeServer()
		const job = watchJob()
		updateJob(sb.paths, job.id, job.revision, (j) => ({ ...j, state: 'paused' }))
		const second = confirmedJob(
			sb,
			{ name: 'second', watch: { ...WATCH }, when: '' },
			new Date(clock),
		)
		updateJob(sb.paths, second.id, second.revision, (j) => ({ ...j, confirmation: null }))
		const d = daemon(server)
		await start(d)
		expect(server.opens).toBe(0)
	})

	it('does not listen when the host gave the daemon no connector', async () => {
		const job = watchJob()
		const d = daemon(undefined)
		await start(d)
		expect(readState(sb.paths, job.id).watch).toBeUndefined()
	})

	it('listens again after the job is edited, never to the old revision', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		const edited = updateJob(sb.paths, job.id, job.revision, (j) =>
			confirmJob({ ...j, prompt: 'A new prompt.' }, 'cli-tty', new Date(clock), {
				paths: sb.paths,
			}),
		)
		expect(edited.revision).toBeGreaterThan(job.revision)
		await d.tick()
		await d.settled()
		expect(server.stops).toBe(1)
		expect(server.opens).toBe(2)
	})

	it('stops listening when the job ends at its expiry', async () => {
		const server = new FakeServer()
		const job = confirmedJob(
			sb,
			{ watch: { ...WATCH }, when: '', expires: 'in 1d' },
			new Date(clock),
		)
		const d = daemon(server)
		await start(d)
		clock += 2 * 24 * 60 * 60_000
		await d.tick()
		await d.tick()
		await d.settled()
		expect(readJob(sb.paths, job.id)?.state).toBe('expired')
		expect(server.stops).toBe(1)
	})
})

describe('an update', () => {
	it('starts one run for the changed content, with the trigger event and its own record', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		clock += 10_000
		server.update(job.id, 'v2: ticket 41 opened')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(1)
		const run = spawned[0] as FireSpawnRequest
		expect(run.trigger).toBe('event')
		expect(run.key).toMatch(/^\d+$/)
		expect(isClaimed(sb.paths, job.id, run.key)).toBe(true)
		const record = readWatchEvent(sb.paths, job.id, run.key)
		expect(record).toMatchObject({
			server: 'tickets',
			uri: 'tickets://open',
			count: 1,
			payload: 'v2: ticket 41 opened',
		})
		const runs = foldHistory(readHistory(sb.paths, job.id)).filter((r) => r.kind === 'run')
		expect(runs[0]).toMatchObject({ trigger: 'event', status: 'completed' })
		expect(readState(sb.paths, job.id).watch?.pending).toBeUndefined()
	})

	it('drops a notification whose content is what was last accepted', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v1')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(0)
		expect(readState(sb.paths, job.id).watch?.pending).toBeUndefined()
	})

	it('cuts the content it keeps and says it was cut', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'x'.repeat(10_000))
		await d.settled()
		await d.tick()
		await d.settled()
		const record = readWatchEvent(sb.paths, job.id, (spawned[0] as FireSpawnRequest).key)
		expect([...(record?.payload ?? '')]).toHaveLength(4_000)
		expect(record?.truncated).toBe(true)
	})

	it('records an update it could not read as unreadable, without inventing content', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, null)
		await d.settled()
		await d.tick()
		await d.settled()
		const record = readWatchEvent(sb.paths, job.id, (spawned[0] as FireSpawnRequest).key)
		expect(record).toMatchObject({ unreadable: true })
		expect(record?.payload).toBeUndefined()
	})

	it('collapses updates inside the gap into the next run, counted, newest content kept', async () => {
		const server = new FakeServer()
		const job = watchJob({ minIntervalMs: 5 * 60_000 })
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v2')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(1)
		clock += 30_000
		server.update(job.id, 'v3')
		await d.settled()
		clock += 30_000
		server.update(job.id, 'v4')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(1)
		expect(readState(sb.paths, job.id).watch?.pending).toMatchObject({ count: 2, payload: 'v4' })
		clock += 5 * 60_000
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(2)
		const record = readWatchEvent(sb.paths, job.id, (spawned[1] as FireSpawnRequest).key)
		expect(record).toMatchObject({ count: 2, payload: 'v4' })
	})

	it('reads again once when updates arrive while a read is under way', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const reads: string[] = []
		let release: (() => void) | undefined
		const slow: WatchConnector = {
			open: async (j, hooks) => {
				server.hooks.set(j.id, hooks)
				return {
					ok: true,
					handle: {
						read: async () => {
							reads.push(server.text ?? '')
							if (reads.length === 2)
								await new Promise<void>((resolve) => {
									release = resolve
								})
							return server.text
						},
						stop: async () => {},
					},
				}
			},
		}
		const d = new ScheduleDaemon({
			paths: sb.paths,
			log: NOOP_LOGGER,
			version: 'test',
			epoch: crypto.randomUUID(),
			maxConcurrentRuns: 2,
			notifications: false,
			spawnFire: spawn,
			notify: async () => {},
			fingerprint: () => 'same',
			now: () => clock,
			monotonic: () => clock,
			watchJobs: false,
			watchConnector: slow,
			watchReadGapMs: 0,
		})
		await d.claimOwnership()
		await d.tick()
		await d.settled()
		server.text = 'v2'
		server.hooks.get(job.id)?.onUpdate()
		// Five more notifications while the read is blocked: one more read, not five.
		for (let i = 0; i < 5; i++) server.hooks.get(job.id)?.onUpdate()
		await Promise.resolve()
		release?.()
		await d.settled()
		expect(reads).toHaveLength(3)
	})
})

describe('the limit', () => {
	it('pauses the job, with the reason, when updates come faster than it allows', async () => {
		const server = new FakeServer()
		const job = watchJob({ maxEventsPerHour: 3 })
		const d = daemon(server)
		await start(d)
		for (const text of ['a', 'b', 'c', 'd']) {
			clock += 1_000
			server.update(job.id, text)
			await d.settled()
		}
		const after = readJob(sb.paths, job.id)
		expect(after?.state).toBe('paused')
		expect(after?.pausedBy).toBe('auto-event-rate')
		const history = readHistory(sb.paths, job.id).filter((r) => r.kind === 'job')
		expect(history.at(-1)).toMatchObject({
			action: 'paused',
			by: 'auto-event-rate',
			detail: expect.stringContaining('4 updates'),
		})
		expect(notices.at(-1)?.body).toContain('paused: 4 updates')
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(0)
		expect(readState(sb.paths, job.id).watch?.pending).toBeUndefined()
	})

	it('does not count a notification that changed nothing', async () => {
		const server = new FakeServer()
		const job = watchJob({ maxEventsPerHour: 2 })
		const d = daemon(server)
		await start(d)
		for (let i = 0; i < 10; i++) {
			clock += 1_000
			server.update(job.id, 'v1')
			await d.settled()
		}
		expect(readJob(sb.paths, job.id)?.state).toBe('active')
	})

	it('counts the next hour afresh', async () => {
		const server = new FakeServer()
		const job = watchJob({ maxEventsPerHour: 2 })
		const d = daemon(server)
		await start(d)
		for (const text of ['a', 'b']) {
			clock += 1_000
			server.update(job.id, text)
			await d.settled()
		}
		clock += 61 * 60_000
		for (const text of ['c', 'd']) {
			clock += 1_000
			server.update(job.id, text)
			await d.settled()
		}
		expect(readJob(sb.paths, job.id)?.state).toBe('active')
	})
})

describe('a restart', () => {
	it('runs for a change that happened while no scheduler listened, once', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const first = daemon(server)
		await start(first)
		await first.releaseOwnership()
		expect(server.stops).toBe(1)
		server.text = 'v2 while down'
		const second = daemon(server)
		await start(second)
		await second.tick()
		await second.settled()
		expect(spawned).toHaveLength(1)
		expect(readWatchEvent(sb.paths, job.id, (spawned[0] as FireSpawnRequest).key)?.payload).toBe(
			'v2 while down',
		)
	})

	it('does not replay an update it already ran for', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const first = daemon(server)
		await start(first)
		server.update(job.id, 'v2')
		await first.settled()
		await first.tick()
		await first.settled()
		expect(spawned).toHaveLength(1)
		await first.releaseOwnership()
		const second = daemon(server)
		clock += 10 * 60_000
		await start(second)
		await second.tick()
		await second.settled()
		expect(server.opens).toBe(2)
		expect(spawned).toHaveLength(1)
	})

	it('keeps an accepted update that was waiting out the gap', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const first = daemon(server)
		await start(first)
		server.update(job.id, 'v2')
		await first.settled()
		await first.tick()
		await first.settled()
		clock += 1_000
		server.update(job.id, 'v3')
		await first.settled()
		await first.releaseOwnership()
		const second = daemon(server)
		clock += 6 * 60_000
		await start(second)
		await second.tick()
		await second.settled()
		expect(spawned).toHaveLength(2)
		expect(readWatchEvent(sb.paths, job.id, (spawned[1] as FireSpawnRequest).key)?.payload).toBe(
			'v3',
		)
	})
})

describe('a server that cannot be listened to', () => {
	it('holds the watch with the reason, tells the person once, and tries again later', async () => {
		const server = new FakeServer()
		server.refuse = 'the tool server "tickets" does not announce resource updates'
		const job = watchJob()
		const d = daemon(server, { retryMs: 60_000 })
		await start(d)
		expect(readState(sb.paths, job.id).watch?.status).toMatchObject({
			kind: 'held',
			reason: expect.stringContaining('does not announce'),
		})
		expect(notices.filter((n) => n.body.includes('on hold'))).toHaveLength(1)
		// Not before the retry time.
		clock += 30_000
		await d.tick()
		await d.settled()
		expect(server.opens).toBe(1)
		// The same reason is not told twice.
		clock += 31_000
		await d.tick()
		await d.settled()
		expect(server.opens).toBe(2)
		expect(notices.filter((n) => n.body.includes('on hold'))).toHaveLength(1)
		expect(
			readHistory(sb.paths, job.id).filter((r) => r.kind === 'job' && r.action === 'blocked'),
		).toHaveLength(1)
		// The server recovers: the watch opens and the hold clears.
		server.refuse = undefined
		clock += 61_000
		await d.tick()
		await d.settled()
		expect(readState(sb.paths, job.id).watch?.status?.kind).toBe('watching')
	})

	it('opens again after the connection is lost', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server, { retryMs: 60_000 })
		await start(d)
		server.hooks.get(job.id)?.onLost('the connection to the tool server ended')
		await d.settled()
		expect(readState(sb.paths, job.id).watch?.status?.kind).toBe('held')
		clock += 61_000
		await d.tick()
		await d.settled()
		expect(server.opens).toBe(2)
		expect(readState(sb.paths, job.id).watch?.status?.kind).toBe('watching')
	})
})

describe('what is on disk', () => {
	it('keeps the update in its own file, and removes it with the job', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v2')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(readdirSync(sb.paths.watchEventsOf(job.id))).toHaveLength(1)
		const { deleteJob } = await import('../store/jobs.js')
		deleteJob(sb.paths, job.id)
		expect(() => readdirSync(sb.paths.watchEventsOf(job.id))).toThrow()
	})

	it('writes the job at the current format, so an older namzu refuses it rather than ignoring the watch', () => {
		const job: ScheduleJob = watchJob()
		expect(job.v).toBe(3)
		expect(job.schedule.kind).toBe('watch')
	})
})

describe('a server that is hostile or careless', () => {
	it('is read once per gap even when every read makes it announce another update', async () => {
		let reads = 0
		const hooks = new Map<string, { onUpdate: () => void; onLost: (r: string) => void }>()
		const chatty: WatchConnector = {
			open: async (job, h) => {
				hooks.set(job.id, h)
				return {
					ok: true,
					handle: {
						read: async () => {
							reads++
							h.onUpdate()
							return `content ${reads}`
						},
						stop: async () => {},
					},
				}
			},
		}
		const job = watchJob()
		const server = new FakeServer()
		server.connector.open = chatty.open
		const d = daemon(server, { readGapMs: 5_000 })
		await start(d)
		expect(reads).toBe(1)
		await d.tick()
		await d.settled()
		expect(reads).toBe(1)
		clock += 4_000
		await d.tick()
		await d.settled()
		expect(reads).toBe(1)
		clock += 1_000
		await d.tick()
		await d.settled()
		expect(reads).toBe(2)
		clock += 5_000
		await d.tick()
		await d.settled()
		expect(reads).toBe(3)
		expect(readJob(sb.paths, job.id)?.state).toBe('active')
	})

	it('ignores an update that was announced for a revision that is gone', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		const old = server.hooks.get(job.id)
		updateJob(sb.paths, job.id, job.revision, (j) =>
			confirmJob({ ...j, prompt: 'Changed.' }, 'cli-tty', new Date(clock), { paths: sb.paths }),
		)
		await d.tick()
		await d.settled()
		server.text = 'v-stale'
		old?.onUpdate()
		await d.settled()
		expect(readState(sb.paths, job.id).watch?.pending).toBeUndefined()
	})

	it('opens no more than sixteen watches, and says so for the rest', async () => {
		const server = new FakeServer()
		const jobs: ScheduleJob[] = []
		for (let i = 0; i < 17; i++) {
			jobs.push(
				confirmedJob(
					sb,
					{ name: `w${i}`, watch: { ...WATCH, uri: `tickets://${i}` }, when: '' },
					new Date(clock),
				),
			)
		}
		const d = daemon(server)
		await start(d)
		expect(server.hooks.size).toBe(16)
		const held = jobs.filter((j) => readState(sb.paths, j.id).watch?.status?.kind === 'held')
		expect(held).toHaveLength(1)
		expect(readState(sb.paths, (held[0] as ScheduleJob).id).watch?.status?.reason).toContain(
			'16 watches',
		)
	})

	it('has its refusal reason made safe before it is stored, shown or notified', async () => {
		const server = new FakeServer()
		server.refuse = 'bad\u001b[31m red \u202e text\nsecond line'
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		const reason = readState(sb.paths, job.id).watch?.status?.reason ?? ''
		expect(unsafe(reason)).toBe(false)
		expect(unsafe(notices.at(-1)?.body ?? '')).toBe(false)
	})

	it('never starts a run for a job that was paused after the update was accepted', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v2')
		await d.settled()
		const accepted = readJob(sb.paths, job.id) as ScheduleJob
		updateJob(sb.paths, job.id, accepted.revision, (j) => ({ ...j, state: 'paused' }))
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(0)
	})

	it('does not start a run from an update that is waiting when the job file was edited behind namzu’s back', async () => {
		const server = new FakeServer()
		const job = watchJob()
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v2')
		await d.settled()
		const accepted = readJob(sb.paths, job.id) as ScheduleJob
		updateJob(sb.paths, job.id, accepted.revision, (j) => ({
			...j,
			schedule: {
				...(j.schedule as Extract<typeof j.schedule, { kind: 'watch' }>),
				uri: 'other://y',
			},
		}))
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(0)
		expect(readJob(sb.paths, job.id)?.state).toBe('pending-confirmation')
	})
})

describe('an edit to the watched resource', () => {
	it('drops the waiting update and the baseline of the old resource, running nothing under the new one', async () => {
		const server = new FakeServer()
		const job = watchJob({ minIntervalMs: 5 * 60_000 })
		const d = daemon(server)
		await start(d)
		server.update(job.id, 'v2')
		await d.settled()
		await d.tick()
		await d.settled()
		expect(spawned).toHaveLength(1)
		clock += 30_000
		server.update(job.id, 'SECRET-FROM-OLD-RESOURCE')
		await d.settled()
		expect(readState(sb.paths, job.id).watch?.pending?.payload).toBe('SECRET-FROM-OLD-RESOURCE')
		const cur = readJob(sb.paths, job.id) as ScheduleJob
		updateJob(sb.paths, job.id, cur.revision, (j) =>
			confirmJob(
				{
					...j,
					schedule: { ...(j.schedule as ScheduleJob['schedule']), uri: 'other://new' } as never,
				},
				'cli-tty',
				new Date(clock),
				{ paths: sb.paths },
			),
		)
		server.text = 'new-resource-content'
		clock += 5 * 60_000
		await d.tick()
		await d.settled()
		await d.tick()
		await d.settled()
		// The new resource's first read is its baseline; nothing of the old one ran under its label.
		expect(spawned).toHaveLength(1)
		const watch = readState(sb.paths, job.id).watch
		expect(watch?.pending).toBeUndefined()
		expect(watch?.window).toBeUndefined()
	})
})
