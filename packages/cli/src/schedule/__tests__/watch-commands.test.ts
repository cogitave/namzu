/**
 * `schedule add --watch`: a job that wakes on a change of one resource of one
 * tool server. The server is read from the job folder's configuration and
 * pinned; the confirmation covers the server, the resource and the limits.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { __resetCliLoggerForTests } from '../../logging.js'
import { updateRequest } from '../../tui/schedule/tool-host.js'
import { confirmJob } from '../build.js'
import { addCommand, editCommand } from '../commands/add.js'
import { showCommand } from '../commands/list.js'
import { confirmationHolds, findJob, updateJob } from '../store/jobs.js'
import { readState, writeState } from '../store/state.js'
import { serverSpecDigest } from '../watch/server.js'
import { type Sandbox, recordingContext, sandbox } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
	writeConfig({
		tickets: { command: 'tickets-server', args: ['--stdio'], env: { TOKEN: 'secret-1' } },
	})
})
afterEach(() => {
	__resetCliLoggerForTests()
	sb.cleanup()
})

function writeConfig(mcpServers: Record<string, unknown>): void {
	mkdirSync(sb.project, { recursive: true })
	writeFileSync(join(sb.project, 'namzu.config.json'), JSON.stringify({ mcpServers }))
}

const watchArgs = (extra: string[] = []) => [
	'triage',
	'--home',
	sb.home,
	'--folder',
	sb.project,
	'--prompt',
	'Summarise what changed.',
	'--permissions',
	'read-only',
	'--model',
	'deepseek/deepseek-chat',
	'--watch',
	'tickets',
	'--watch-resource',
	'tickets://open',
	'--yes',
	...extra,
]

describe('creating a watch job', () => {
	it('records the watch with its defaults and pins the server, and shows both in the confirmation', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, watchArgs(['--token-budget', '100000']))).toBe(0)
		const job = findJob(sb.paths, 'triage')
		expect(job.schedule).toEqual({
			kind: 'watch',
			server: 'tickets',
			uri: 'tickets://open',
			minIntervalMs: 300_000,
			maxEventsPerHour: 60,
		})
		expect(job.watch?.serverDigest).toBe(
			serverSpecDigest({
				command: 'tickets-server',
				args: ['--stdio'],
				env: { TOKEN: 'secret-1' },
			}),
		)
		expect(job.v).toBe(3)
		const preview = ctx.out.info.join('\n')
		expect(preview).toContain('when tickets://open changes on the tool server tickets')
		expect(preview).toContain('Next        when the resource next changes')
		expect(preview).toContain('Watch       tool server "tickets" (runs tickets-server --stdio)')
		expect(preview).toContain('quoted data')
		expect(preview).toContain('the first read sets the baseline')
		expect(preview).toMatch(/Ceiling .*288 runs a day/)
		// The server's secret never reaches the confirmation.
		expect(preview).not.toContain('secret-1')
	})

	it('takes the gap and the hourly limit from flags', async () => {
		expect(
			await addCommand(
				recordingContext(),
				watchArgs(['--watch-min-interval', '15m', '--watch-max-events', '10']),
			),
		).toBe(0)
		expect(findJob(sb.paths, 'triage').schedule).toMatchObject({
			minIntervalMs: 900_000,
			maxEventsPerHour: 10,
		})
	})

	it.each([
		[['--when', 'every 1h'], 'not both'],
		[['--watch-min-interval', '30s'], 'whole number of minutes'],
		[['--watch-max-events', '0'], 'from 1 to'],
	])('refuses %j', async (extra, text) => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, watchArgs(extra))).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain(text)
	})

	it('refuses a server the folder does not configure, naming the ones it does', async () => {
		const ctx = recordingContext()
		const args = watchArgs()
		args[args.indexOf('tickets')] = 'nope'
		expect(await addCommand(ctx, args)).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain('no tool server "nope"')
		expect(ctx.out.errors.join('\n')).toContain('tickets')
	})

	it('refuses a server that asks for approval before use', async () => {
		writeConfig({ tickets: { command: 'tickets-server', requireApproval: true } })
		const ctx = recordingContext()
		expect(await addCommand(ctx, watchArgs())).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain('asks for approval')
	})

	it('needs both the server and the resource', async () => {
		const ctx = recordingContext()
		const args = watchArgs().filter(
			(_, i, all) => all[i - 1] !== '--watch-resource' && all[i] !== '--watch-resource',
		)
		expect(await addCommand(ctx, args)).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain('--watch-resource')
	})

	it('is for an agent job only', async () => {
		const ctx = recordingContext()
		expect(
			await addCommand(
				ctx,
				watchArgs(['--kind', 'script', '--script', 'echo hi', '--shell', 'sh']).filter(
					(a) =>
						a !== '--prompt' &&
						a !== 'Summarise what changed.' &&
						a !== '--model' &&
						a !== 'deepseek/deepseek-chat',
				),
			),
		).not.toBe(0)
		expect(ctx.out.errors.join('\n')).toContain('agent job')
	})
})

describe('what the confirmation covers', () => {
	async function confirmed() {
		await addCommand(recordingContext(), watchArgs())
		const pending = findJob(sb.paths, 'triage')
		return updateJob(sb.paths, pending.id, pending.revision, (j) =>
			confirmJob(j, 'cli-tty', new Date()),
		)
	}

	it('stops holding when the server, the resource, a limit or the pinned definition changes', async () => {
		const job = await confirmed()
		expect(confirmationHolds(job)).toBe(true)
		const spec = job.schedule as Extract<typeof job.schedule, { kind: 'watch' }>
		for (const changed of [
			{ ...job, schedule: { ...spec, server: 'other' } },
			{ ...job, schedule: { ...spec, uri: 'tickets://closed' } },
			{ ...job, schedule: { ...spec, minIntervalMs: 60_000 } },
			{ ...job, schedule: { ...spec, maxEventsPerHour: 3_000 } },
			{
				...job,
				watch: { ...(job.watch as NonNullable<typeof job.watch>), serverDigest: 'c'.repeat(64) },
			},
		]) {
			expect(confirmationHolds(changed)).toBe(false)
		}
	})
})

describe('editing and showing', () => {
	it('keeps the watch on an edit that names no time, and pins the server as it is now', async () => {
		await addCommand(recordingContext(), watchArgs())
		const before = findJob(sb.paths, 'triage')
		writeConfig({ tickets: { command: 'tickets-server', args: ['--stdio', '--v2'] } })
		const ctx = recordingContext()
		expect(
			await editCommand(ctx, ['triage', '--home', sb.home, '--watch-max-events', '20', '--yes']),
		).toBe(0)
		const after = findJob(sb.paths, 'triage')
		expect(after.schedule).toMatchObject({
			kind: 'watch',
			uri: 'tickets://open',
			maxEventsPerHour: 20,
		})
		expect(after.watch?.serverDigest).not.toBe(before.watch?.serverDigest)
		expect(after.watch?.serverSummary).toContain('--v2')
	})

	it('turns a watch job back into a timed one when given a time', async () => {
		await addCommand(recordingContext(), watchArgs())
		expect(
			await editCommand(recordingContext(), [
				'triage',
				'--home',
				sb.home,
				'--when',
				'every 6h',
				'--yes',
			]),
		).toBe(0)
		const after = findJob(sb.paths, 'triage')
		expect(after.schedule.kind).toBe('every')
		expect(after.watch).toBeUndefined()
	})

	it('shows how the subscription stands, with the hold reason', async () => {
		await addCommand(recordingContext(), watchArgs())
		const pending = findJob(sb.paths, 'triage')
		const job = updateJob(sb.paths, pending.id, pending.revision, (j) =>
			confirmJob(j, 'cli-tty', new Date()),
		)
		const idle = recordingContext()
		await showCommand(idle, ['triage', '--home', sb.home])
		expect(String(idle.out.printed[0])).toContain('Watch       not yet listening')
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			watch: {
				status: {
					kind: 'held',
					reason: 'the tool server is not the one that was confirmed',
					at: new Date().toISOString(),
				},
			},
		})
		const held = recordingContext()
		await showCommand(held, ['triage', '--home', sb.home])
		const text = String(held.out.printed[0])
		expect(text).toContain('Watch       ON HOLD: the tool server is not the one that was confirmed')
		expect(text).toContain('Server      "tickets": runs tickets-server --stdio')
		expect(text).toContain('Resource    tickets://open')
		expect(text).not.toContain('secret-1')
	})
})

describe('the model’s own tool', () => {
	it('keeps a watch job’s server exactly as confirmed when it changes something else', async () => {
		await addCommand(recordingContext(), watchArgs())
		const job = findJob(sb.paths, 'triage')
		const request = updateRequest(job, { prompt: 'Something else.' } as never, sb.project)
		expect(request.watch).toEqual({
			server: 'tickets',
			uri: 'tickets://open',
			minIntervalMs: 300_000,
			maxEventsPerHour: 60,
			serverDigest: job.watch?.serverDigest,
			serverSummary: job.watch?.serverSummary,
		})
	})
})
