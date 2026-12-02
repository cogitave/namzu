import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { Operator } from './operator.js'

const owners: Operator[] = []
const directories: string[] = []
afterEach(async () => {
	await Promise.all(owners.splice(0).map((owner) => owner.close()))
	await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function setup(env: NodeJS.ProcessEnv = {}) {
	const root = await mkdtemp(join(tmpdir(), 'namzu-desktop-schedule-'))
	directories.push(root)
	const log = join(root, 'requests.ndjson')
	const owner = new Operator(
		{
			program: process.execPath,
			args: [fileURLToPath(new URL('./__fixtures__/rpc-process.mjs', import.meta.url))],
			env: { ...process.env, FIXTURE_REQUEST_LOG: log, ...env },
		},
		() => {},
		root,
	)
	owners.push(owner)
	const requests = async () =>
		(await readFile(log, 'utf8').catch(() => ''))
			.trim()
			.split('\n')
			.filter(Boolean)
			.map((line) => JSON.parse(line) as { method: string; params?: Record<string, unknown> })
	const scheduleRequests = async () =>
		(await requests()).filter((request) => request.method.startsWith('namzu/schedule/'))
	return { owner, scheduleRequests }
}

const ID = '01920000-0000-7000-8000-00000000000a'
const OTHER = '01920000-0000-7000-8000-000000000002'
const FIXTURE = {
	jobs: {
		v: 1,
		jobs: [
			{
				id: ID,
				name: 'morning-brief',
				state: 'active',
				schedule: 'Every weekday at 09:00',
				tz: 'Europe/Istanbul',
				folder: '/work/app',
				nextFireAt: '2026-12-01T06:00:00.000Z',
				secret: 'SECRETFIELD',
			},
			{ id: '../../etc', name: 'bad', state: 'active', schedule: 's', tz: 'UTC' },
		],
		problems: [],
	},
	job: {
		v: 1,
		job: {
			id: ID,
			name: 'morning-brief',
			state: 'active',
			schedule: 'Every weekday at 09:00',
			tz: 'Europe/Istanbul',
			createdAt: '2026-11-01T00:00:00.000Z',
			updatedAt: '2026-11-02T00:00:00.000Z',
			createdBy: 'cli',
			prompt: 'Summarise\nthe news',
			permissions: { unmatched: 'park', execution: 'host', rules: 2, directories: 0 },
			budget: { maxIterations: 10, tokenBudget: 0, timeoutMs: 60000 },
			notify: { finished: true, failed: true, awaitingApproval: true },
			pauseAfterFailures: 3,
			counters: { runs: 4, failures: 1, failureStreak: 0 },
		},
	},
	history: { v: 1, jobId: ID, entries: [], more: 0 },
	service: { v: 1, status: 'not-installed', installed: false },
}

it('reads the list, a job, its history and the service through the four reads, and nothing else', async () => {
	const { owner, scheduleRequests } = await setup({ FIXTURE_SCHEDULE: JSON.stringify(FIXTURE) })
	const jobs = await owner.scheduleJobs()
	expect(jobs?.jobs.map((job) => job.id)).toEqual([ID])
	expect(jobs?.unreadable).toBe(1)
	expect(JSON.stringify(jobs)).not.toContain('SECRETFIELD')
	expect((await owner.scheduleJob(ID))?.job.prompt).toBe('Summarise\nthe news')
	expect((await owner.scheduleHistory(ID, 5))?.jobId).toBe(ID)
	expect((await owner.scheduleService())?.status).toBe('not-installed')
	expect(await scheduleRequests()).toEqual([
		{ method: 'namzu/schedule/jobs', params: {} },
		{ method: 'namzu/schedule/job', params: { id: ID } },
		{ method: 'namzu/schedule/history', params: { id: ID, limit: 5 } },
		{ method: 'namzu/schedule/service', params: {} },
	])
})

it('refuses an id that is not a job id before anything is sent', async () => {
	const { owner, scheduleRequests } = await setup({ FIXTURE_SCHEDULE: JSON.stringify(FIXTURE) })
	for (const id of [
		'',
		'../x',
		'/etc/passwd',
		ID.toUpperCase(),
		`${ID}/..`,
		`${ID}\0`,
		5,
		null,
		undefined,
		{},
	]) {
		await expect(owner.scheduleJob(id)).rejects.toThrow('Invalid job id.')
		await expect(owner.scheduleHistory(id)).rejects.toThrow('Invalid job id.')
	}
	for (const limit of [0, 201, 1.5, '5', null, Number.NaN])
		await expect(owner.scheduleHistory(ID, limit)).rejects.toThrow('Invalid limit.')
	expect(await scheduleRequests()).toEqual([])
})

it('refuses an answer about another job than the one asked for', async () => {
	const answer = {
		...FIXTURE,
		job: { v: 1, job: { ...FIXTURE.job.job, id: OTHER } },
		history: { ...FIXTURE.history, jobId: OTHER },
	}
	const { owner } = await setup({ FIXTURE_SCHEDULE: JSON.stringify(answer) })
	await expect(owner.scheduleJob(ID)).rejects.toThrow('cannot read')
	await expect(owner.scheduleHistory(ID)).rejects.toThrow('cannot read')
})

it('refuses an answer it cannot read instead of showing an empty list', async () => {
	const { owner } = await setup({
		FIXTURE_SCHEDULE: JSON.stringify({
			jobs: { nonsense: true },
			job: {},
			history: [],
			service: 'x',
		}),
	})
	await expect(owner.scheduleJobs()).rejects.toThrow('cannot read')
	await expect(owner.scheduleJob(ID)).rejects.toThrow('cannot read')
	await expect(owner.scheduleHistory(ID)).rejects.toThrow('cannot read')
	await expect(owner.scheduleService()).rejects.toThrow('cannot read')
})

it('says nothing when the engine does not list the reads, and asks nothing', async () => {
	const { owner, scheduleRequests } = await setup()
	expect(await owner.scheduleJobs()).toBeNull()
	expect(await owner.scheduleJob(ID)).toBeNull()
	expect(await owner.scheduleHistory(ID)).toBeNull()
	expect(await owner.scheduleService()).toBeNull()
	expect(await scheduleRequests()).toEqual([])
})

it("sends an action as the method and the id and nothing else, and reads the engine's one line back", async () => {
	const done = {
		v: 1,
		ok: true,
		message: 'morning-brief paused.',
		state: 'paused',
		extra: 'DROPPED',
	}
	const refused = { v: 1, ok: false, message: 'morning-brief is not active and confirmed' }
	const { owner, scheduleRequests } = await setup({
		FIXTURE_SCHEDULE: JSON.stringify({ ...FIXTURE, pause: done, run: refused, delete: done }),
	})
	expect(await owner.scheduleAction('pause', ID)).toEqual({
		v: 1,
		ok: true,
		message: 'morning-brief paused.',
		state: 'paused',
	})
	expect((await owner.scheduleAction('run', ID))?.ok).toBe(false)
	await owner.scheduleAction('delete', ID)
	expect(await scheduleRequests()).toEqual([
		{ method: 'namzu/schedule/pause', params: { id: ID } },
		{ method: 'namzu/schedule/run', params: { id: ID } },
		{ method: 'namzu/schedule/delete', params: { id: ID } },
	])
})

it('refuses an action name or a job id that is not valid before anything is sent', async () => {
	const { owner, scheduleRequests } = await setup({ FIXTURE_SCHEDULE: JSON.stringify(FIXTURE) })
	for (const action of ['', 'remove', 'confirm', 'run ', 'PAUSE', 5, null, undefined, {}])
		await expect(owner.scheduleAction(action, ID)).rejects.toThrow('Invalid schedule action.')
	for (const id of ['', '../x', ID.toUpperCase(), `${ID}/..`, 5, null, undefined])
		await expect(owner.scheduleAction('pause', id)).rejects.toThrow('Invalid job id.')
	expect(await scheduleRequests()).toEqual([])
})

it('refuses an action answer it cannot read, and asks nothing of an engine that predates actions', async () => {
	const bad = await setup({
		FIXTURE_SCHEDULE: JSON.stringify({ ...FIXTURE, pause: { ok: 'yes' } }),
	})
	await expect(bad.owner.scheduleAction('pause', ID)).rejects.toThrow('cannot read')
	const none = await setup()
	expect(await none.owner.scheduleAction('pause', ID)).toBeNull()
	expect(await none.scheduleRequests()).toEqual([])
})

it('reads a signed-out refusal of the job list as an empty schedule, and keeps other faults', async () => {
	const { owner } = await setup()
	const refuse = (message: string) =>
		vi
			.spyOn(owner as never as { scheduleClient(): Promise<unknown> }, 'scheduleClient')
			.mockResolvedValue({
				request: async () => {
					throw new Error(message)
				},
			})
	refuse('Authentication failed: sign in first.')
	expect(await owner.scheduleJobs()).toEqual({ v: 1, jobs: [], problems: [] })
	vi.restoreAllMocks()
	refuse('The Namzu connection was closed.')
	await expect(owner.scheduleJobs()).rejects.toThrow('connection was closed')
})
