import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Sandbox, confirmedJob, sandbox } from '../../schedule/__tests__/fixtures.js'
import { appendHistory } from '../../schedule/store/history.js'
import { updateJob } from '../../schedule/store/jobs.js'
import { writeState } from '../../schedule/store/state.js'
import {
	SCHEDULE_HISTORY_MAX,
	SCHEDULE_PAL_MESSAGE,
	createDesktopScheduleMethods,
} from '../desktop-host-schedule.js'

let sb: Sandbox
let pal = false
const NOW = Date.parse('2026-11-30T10:00:00.000Z')

beforeEach(() => {
	sb = sandbox()
	pal = false
	vi.stubEnv('NAMZU_HOME', sb.home)
})
afterEach(() => {
	vi.unstubAllEnvs()
	sb.cleanup()
})

const methods = () => createDesktopScheduleMethods({ pal: () => pal, now: () => NOW }).methods

/** Every file under the sandbox with its size and mtime, to show a call wrote nothing. */
function snapshot(): string[] {
	const out: string[] = []
	const walk = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name)
			if (entry.isDirectory()) walk(path)
			else out.push(`${path}:${statSync(path).size}:${statSync(path).mtimeMs}`)
		}
	}
	walk(sb.root)
	return out.sort()
}

const record = (n: number, status = 'completed') => ({
	v: 1 as const,
	kind: 'run' as const,
	at: new Date(NOW - (100 - n) * 60_000).toISOString(),
	runId: `r${n}`,
	key: `k${n}`,
	trigger: 'scheduled' as const,
	startedAt: new Date(NOW - (100 - n) * 60_000).toISOString(),
	status: status as 'completed',
	summary: `run ${n} \u001b[31mred\u001b[0m`,
})

describe('the job list', () => {
	it('is empty before any job exists and lists a confirmed job with its next run', async () => {
		const empty = (await methods()['namzu/schedule/jobs']({})) as { jobs: unknown[] }
		expect(empty.jobs).toEqual([])
		const job = confirmedJob(sb, {}, new Date(NOW))
		const listed = (await methods()['namzu/schedule/jobs']({})) as {
			v: number
			jobs: { id: string; name: string; state: string; schedule: string }[]
			problems: unknown[]
		}
		expect(listed.v).toBe(1)
		expect(listed.jobs).toHaveLength(1)
		expect(listed.jobs[0]).toMatchObject({ id: job.id, name: job.name, state: 'active' })
		expect(listed.problems).toEqual([])
	})

	it('names a file it cannot read as a problem and keeps the others', async () => {
		confirmedJob(sb, {}, new Date(NOW))
		writeFileSync(join(sb.paths.jobs, 'broken.json'), '{not json')
		const listed = (await methods()['namzu/schedule/jobs']({})) as {
			jobs: unknown[]
			problems: { message: string }[]
		}
		expect(listed.jobs).toHaveLength(1)
		expect(listed.problems).toHaveLength(1)
	})

	it('shows a job whose file was edited by hand as held, and a paused one with who paused it', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		const file = sb.paths.job(job.id)
		const raw = JSON.parse(readFileSync(file, 'utf8'))
		writeFileSync(file, JSON.stringify({ ...raw, prompt: 'something else' }))
		const held = (await methods()['namzu/schedule/jobs']({})) as { jobs: { state: string }[] }
		expect(held.jobs[0]?.state).toBe('held')
		writeFileSync(file, JSON.stringify(raw))
		updateJob(sb.paths, job.id, job.revision, (current) => ({
			...current,
			state: 'paused',
			pausedBy: 'auto-failure-streak',
			pausedAt: new Date(NOW).toISOString(),
		}))
		const paused = (await methods()['namzu/schedule/jobs']({})) as {
			jobs: { state: string; pausedBy?: string }[]
		}
		expect(paused.jobs[0]).toMatchObject({ state: 'paused', pausedBy: 'auto-failure-streak' })
	})

	it('shows a run that waits for a person', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		writeState(sb.paths, {
			v: 1,
			kind: 'schedule-state',
			jobId: job.id,
			counters: { runs: 1, failures: 0, failureStreak: 0 },
			activeRun: {
				runId: 'r1',
				key: 'k1',
				trigger: 'scheduled',
				startedAt: new Date(NOW).toISOString(),
				daemonEpoch: 'e',
				status: 'awaiting-approval',
				sessionId: 's1',
				handoff: { reason: 'sign in\u001b[2J' },
			},
		})
		const listed = (await methods()['namzu/schedule/jobs']({})) as {
			jobs: { activeRun?: { status: string; sessionId?: string; handoff?: string } }[]
		}
		expect(listed.jobs[0]?.activeRun).toEqual({
			status: 'awaiting-approval',
			sessionId: 's1',
			handoff: 'sign in[2J',
		})
		expect(JSON.stringify(listed)).not.toContain('\u001b')
	})
})

describe('one job', () => {
	it('answers the detail without the confirmation digest or the folder trust record', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		const answer = (await methods()['namzu/schedule/job']({ id: job.id })) as unknown as {
			job: Record<string, unknown>
		}
		expect(answer.job).toMatchObject({
			id: job.id,
			name: job.name,
			permissions: { unmatched: expect.any(String), execution: expect.any(String) },
		})
		const text = JSON.stringify(answer)
		expect(text).not.toContain(job.confirmation?.digest ?? 'no-digest')
		expect(text).not.toContain('projectDigest')
		expect(answer.job).not.toHaveProperty('confirmation')
	})

	it('says so for an id nobody has, and for an unreadable file', async () => {
		const id = '01920000-0000-7000-8000-000000000000'
		await expect(methods()['namzu/schedule/job']({ id })).rejects.toThrow('No such job.')
		mkdirSync(sb.paths.jobs, { recursive: true })
		writeFileSync(sb.paths.job(id), '{nope')
		await expect(methods()['namzu/schedule/job']({ id })).rejects.toThrow(
			'This job cannot be read.',
		)
	})
})

describe('history', () => {
	it('answers newest first, folds a run to its last record and cleans the text', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		for (let n = 1; n <= 5; n++) appendHistory(sb.paths, job.id, record(n, 'running'))
		appendHistory(sb.paths, job.id, record(5, 'completed'))
		const answer = (await methods()['namzu/schedule/history']({ id: job.id, limit: 3 })) as {
			entries: { runId: string; status: string; summary?: string }[]
			more: number
			jobId: string
		}
		expect(answer.jobId).toBe(job.id)
		expect(answer.entries.map((e) => e.runId)).toEqual(['r5', 'r4', 'r3'])
		expect(answer.entries[0]?.status).toBe('completed')
		expect(answer.more).toBe(2)
		expect(answer.entries[0]?.summary).toBe('run 5 [31mred[0m')
	})

	it('is empty for a job with no history file', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		const answer = (await methods()['namzu/schedule/history']({ id: job.id })) as {
			entries: unknown[]
		}
		expect(answer.entries).toEqual([])
	})
})

describe('the service', () => {
	it('reads not installed, then a fresh heartbeat as running, a stale one as installed', async () => {
		const none = (await methods()['namzu/schedule/service']({})) as { status: string }
		expect(none.status).toBe('not-installed')
		mkdirSync(sb.paths.daemon, { recursive: true })
		writeFileSync(
			sb.paths.heartbeat,
			JSON.stringify({ at: new Date(NOW - 10_000).toISOString(), desktop: true }),
		)
		await expect(methods()['namzu/schedule/service']({})).resolves.toMatchObject({
			status: 'not-installed',
		})
		writeFileSync(
			sb.paths.heartbeat,
			JSON.stringify({ at: new Date(NOW - 10_000).toISOString(), pid: 1 }),
		)
		const running = (await methods()['namzu/schedule/service']({})) as {
			status: string
			installed: boolean
		}
		expect(running).toMatchObject({ status: 'running', installed: false })
		writeFileSync(
			sb.paths.service,
			JSON.stringify({
				v: 1,
				kind: 'schedule-service',
				platform: 'systemd-user',
				name: 'namzu-schedule',
				installedAt: 'x',
				cliVersion: '1',
				nodePath: '/n',
				binPath: '/b',
				namzuHome: sb.home,
				artifacts: [],
			}),
		)
		writeFileSync(
			sb.paths.heartbeat,
			JSON.stringify({ at: new Date(NOW - 3_600_000).toISOString() }),
		)
		const stale = (await methods()['namzu/schedule/service']({})) as {
			status: string
			installed: boolean
			platform?: string
		}
		expect(stale).toMatchObject({ status: 'installed', installed: true, platform: 'systemd-user' })
	})
})

describe('what a request may say', () => {
	const bad = [
		'',
		'../../etc/passwd',
		'..',
		'/etc/passwd',
		'a/b',
		'01920000-0000-7000-8000-00000000000',
		'01920000-0000-7000-8000-0000000000000',
		'01920000-0000-7000-8000-00000000000G',
		'01920000-0000-7000-8000-00000000000A',
		'01920000-0000-7000-8000-000000000000\0',
		'01920000-0000-7000-8000-000000000000/../x',
		' 01920000-0000-7000-8000-000000000000',
	]
	for (const id of bad) {
		it(`refuses the id ${JSON.stringify(id)} without reading anything`, async () => {
			await expect(methods()['namzu/schedule/job']({ id })).rejects.toThrow('Invalid job id.')
			await expect(methods()['namzu/schedule/history']({ id })).rejects.toThrow('Invalid job id.')
		})
	}

	it('refuses ids that are not strings, and missing, extra or path keys', async () => {
		const id = '01920000-0000-7000-8000-000000000000'
		for (const value of [undefined, null, 1, {}, [id], true])
			await expect(methods()['namzu/schedule/job']({ id: value })).rejects.toThrow()
		await expect(methods()['namzu/schedule/job']({})).rejects.toThrow(
			'Invalid schedule job request.',
		)
		await expect(methods()['namzu/schedule/job']({ id, path: '/etc' })).rejects.toThrow(
			'Invalid schedule job request.',
		)
		await expect(methods()['namzu/schedule/job']({ id, home: '/tmp' })).rejects.toThrow()
		await expect(methods()['namzu/schedule/history']({ id, dir: '/tmp' })).rejects.toThrow(
			'Invalid schedule history request.',
		)
		for (const bad of [null, 'x', 5, [], [1]])
			await expect(methods()['namzu/schedule/job'](bad as never)).rejects.toThrow()
	})

	it('takes no parameters for the list and the service', async () => {
		for (const name of ['namzu/schedule/jobs', 'namzu/schedule/service'] as const) {
			await expect(methods()[name]({ id: 'x' })).rejects.toThrow()
			await expect(methods()[name]({ cwd: '/' })).rejects.toThrow()
			await expect(methods()[name](null as never)).rejects.toThrow()
			await expect(methods()[name]([] as never)).rejects.toThrow()
		}
	})

	it('bounds the history limit to whole numbers from 1 to the maximum', async () => {
		const id = '01920000-0000-7000-8000-000000000000'
		for (const limit of [0, -1, 1.5, SCHEDULE_HISTORY_MAX + 1, '5', null, Number.NaN])
			await expect(
				methods()['namzu/schedule/history']({ id, limit: limit as never }),
			).rejects.toThrow()
	})

	it('answers a Pal with a refusal for every method', async () => {
		pal = true
		const id = '01920000-0000-7000-8000-000000000000'
		await expect(methods()['namzu/schedule/jobs']({})).rejects.toThrow(SCHEDULE_PAL_MESSAGE)
		await expect(methods()['namzu/schedule/job']({ id })).rejects.toThrow(SCHEDULE_PAL_MESSAGE)
		await expect(methods()['namzu/schedule/history']({ id })).rejects.toThrow(SCHEDULE_PAL_MESSAGE)
		await expect(methods()['namzu/schedule/service']({})).rejects.toThrow(SCHEDULE_PAL_MESSAGE)
	})
})

describe('read only', () => {
	it('writes, creates and touches nothing across all four methods', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		appendHistory(sb.paths, job.id, record(1))
		const before = snapshot()
		const m = methods()
		await m['namzu/schedule/jobs']({})
		await m['namzu/schedule/job']({ id: job.id })
		await m['namzu/schedule/history']({ id: job.id })
		await m['namzu/schedule/service']({})
		expect(snapshot()).toEqual(before)
		expect(existsSync(sb.paths.daemon)).toBe(false)
	})

	it('does not reach the network or run a program', async () => {
		const source = readFileSync(join(import.meta.dirname, '..', 'desktop-host-schedule.ts'), 'utf8')
		const code = source.replace(/\/\*[\s\S]*?\*\//g, '')
		for (const word of [
			'spawn',
			'exec(',
			'execFile',
			'writeFile',
			'mkdir',
			'appendFile',
			'unlink',
			'rmSync',
			'callEndpoint',
			'fetch(',
			'runCommand',
		])
			expect(code).not.toContain(word)
	})
})

describe('damaged and oversized files', () => {
	it('lists a job whose state file is corrupt or newer, with a fixed problem and no path', async () => {
		const a = confirmedJob(sb, { name: 'alpha' }, new Date(NOW))
		const b = confirmedJob(sb, { name: 'beta' }, new Date(NOW))
		mkdirSync(join(sb.paths.root, 'state'), { recursive: true })
		writeFileSync(sb.paths.stateOf(a.id), '{"truncat')
		writeFileSync(sb.paths.stateOf(b.id), '{"v":99,"kind":"schedule-state"}')
		const listed = (await methods()['namzu/schedule/jobs']({})) as {
			jobs: { id: string }[]
			problems: { message: string }[]
		}
		expect(listed.jobs).toHaveLength(2)
		expect(listed.problems).toHaveLength(2)
		expect(JSON.stringify(listed)).not.toContain(sb.home)
		await expect(methods()['namzu/schedule/job']({ id: a.id })).rejects.toThrow(
			'This job cannot be read.',
		)
	})

	it('reads only the tail of a history file over the cap', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		const file = sb.paths.historyOf(job.id)
		mkdirSync(join(sb.paths.root, 'history'), { recursive: true })
		const filler = `${JSON.stringify({ ...record(1), summary: 'x'.repeat(3_000) })}\n`
		writeFileSync(file, filler.repeat(500))
		appendHistory(sb.paths, job.id, record(99))
		const answer = (await methods()['namzu/schedule/history']({ id: job.id, limit: 1 })) as {
			entries: { runId: string }[]
		}
		expect(answer.entries[0]?.runId).toBe('r99')
	})

	it('does not list a job whose own id is not a UUID', async () => {
		const job = confirmedJob(sb, {}, new Date(NOW))
		const raw = JSON.parse(readFileSync(sb.paths.job(job.id), 'utf8'))
		writeFileSync(join(sb.paths.jobs, 'evil.json'), JSON.stringify({ ...raw, id: '../../etc/x' }))
		const listed = (await methods()['namzu/schedule/jobs']({})) as {
			jobs: { id: string }[]
			problems: unknown[]
		}
		expect(listed.jobs.map((j) => j.id)).toEqual([job.id])
		expect(listed.problems).toHaveLength(1)
	})

	it('strips bidi and zero-width characters from prompt text', async () => {
		const job = confirmedJob(sb, { prompt: 'a\u202Eb\u2066c\u200Bd' }, new Date(NOW))
		const answer = (await methods()['namzu/schedule/job']({ id: job.id })) as {
			job: { prompt: string }
		}
		expect(answer.job.prompt).not.toMatch(/[\u202e\u2066\u200b]/)
	})
})
