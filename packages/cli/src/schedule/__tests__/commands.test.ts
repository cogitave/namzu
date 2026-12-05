/**
 * `namzu schedule` verbs as a script meets them: without a terminal nothing
 * is confirmed, a job needs an explicit permission set, and the `--json`
 * shapes are the documented ones.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addCommand, confirmCommand, editCommand } from '../commands/add.js'
import { pauseCommand, pruneCommand, removeCommand, runNowCommand } from '../commands/lifecycle.js'
import { historyCommand, listCommand, showCommand } from '../commands/list.js'
import { findJob, readJob } from '../store/jobs.js'
import { type Sandbox, confirmedJob, recordingContext, sandbox } from './fixtures.js'

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => sb.cleanup())

const base = (sb: Sandbox) => [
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
]

it.each([
	['--script', 'echo ignored'],
	['--script-file', 'missing.sh'],
	['--shell', 'sh'],
	['--script-timeout', '3s'],
])('refuses %s for agent jobs on add and edit', async (option, value) => {
	const create = recordingContext()
	expect(
		await addCommand(create, [...base(sb), '--permissions', 'read-only', '--yes', option, value]),
	).toBe(64)
	const message = `${option} needs --kind script or script+agent`
	expect(create.out.errors).toEqual([message])
	expect(() => findJob(sb.paths, 'nightly')).toThrow()

	const job = confirmedJob(sb)
	const edit = recordingContext()
	expect(await editCommand(edit, [job.name, '--home', sb.home, '--yes', option, value])).toBe(64)
	expect(edit.out.errors).toEqual([message])
	expect(readJob(sb.paths, job.id)).toEqual(job)
})

it.each([
	['add', addCommand, ['nightly']],
	['edit', editCommand, ['nightly']],
	['confirm', confirmCommand, ['nightly']],
	['list', listCommand, []],
	['show', showCommand, ['nightly']],
	['history', historyCommand, ['nightly']],
	[
		'pause',
		(ctx: ReturnType<typeof recordingContext>, args: readonly string[]) =>
			pauseCommand(ctx, args, false),
		['nightly'],
	],
	['remove', removeCommand, ['nightly']],
	['run', runNowCommand, ['nightly']],
	['prune', pruneCommand, []],
] as const)('schedule %s rejects extra positionals', async (verb, command, words) => {
	const ctx = recordingContext()
	const args =
		verb === 'add'
			? [...base(sb), '--permissions', 'read-only', '--yes']
			: [...words, '--home', sb.home]
	expect(await command(ctx, [...args, 'extra', 'another'])).toBe(64)
	expect(ctx.out.errors).toEqual(['unexpected argument extra'])
})

describe('schedule add without a terminal', () => {
	it('refuses without --permissions (64)', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, base(sb))).toBe(64)
		expect(ctx.out.errors.join(' ')).toMatch(/--permissions is required/)
	})

	it('refuses without --yes (64), and with --yes creates the job inert', async () => {
		const ctx = recordingContext()
		expect(await addCommand(ctx, [...base(sb), '--permissions', 'read-only'])).toBe(64)
		expect(ctx.out.errors.join(' ')).toMatch(/no terminal/)
		expect(
			await addCommand(recordingContext(), [...base(sb), '--permissions', 'read-only', '--yes']),
		).toBe(0)
		const job = findJob(sb.paths, 'nightly')
		expect(job.state).toBe('pending-confirmation')
		expect(job.confirmation).toBeNull()
		expect(job.trust).toBeNull()
	})

	it('shows the next three fire times in the job zone before anything is written', async () => {
		const ctx = recordingContext()
		await addCommand(ctx, [...base(sb), '--permissions', 'read-only', '--yes'])
		const preview = ctx.out.info.join('\n')
		expect(preview).toMatch(/When {8}at 03:00 every day \(UTC\)/)
		expect(preview.match(/03:00/g)?.length).toBeGreaterThanOrEqual(3)
		expect(preview).toContain('Ceiling')
	})

	it('confirm refuses without a terminal', async () => {
		await addCommand(recordingContext(), [...base(sb), '--permissions', 'read-only', '--yes'])
		const ctx = recordingContext()
		expect(await confirmCommand(ctx, ['nightly', '--home', sb.home])).toBe(64)
		expect(findJob(sb.paths, 'nightly').state).toBe('pending-confirmation')
	})
})

describe('reading and changing jobs', () => {
	it('list --json and history --json print the documented shapes', async () => {
		const job = confirmedJob(sb)
		const ctx = recordingContext()
		expect(await listCommand(ctx, ['--home', sb.home, '--json'])).toBe(0)
		const listed = JSON.parse(String(ctx.out.printed[0]))
		expect(listed).toMatchObject({
			v: 1,
			jobs: [{ id: job.id, name: 'nightly', state: 'active', tz: 'UTC' }],
		})
		const history = recordingContext()
		await historyCommand(history, ['nightly', '--home', sb.home, '--json'])
		expect(JSON.parse(String(history.out.printed[0]))).toMatchObject({
			v: 1,
			job: { id: job.id },
			records: [],
		})
	})

	it('list marks a job’s kind, text and --json, and zero-tokens a pure script job', async () => {
		confirmedJob(sb, { name: 'agent-job' })
		confirmedJob(sb, {
			name: 'ticker',
			runKind: 'script',
			script: { body: 'echo hi', shell: 'bash' },
			permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
		})
		confirmedJob(sb, {
			name: 'gate',
			runKind: 'script+agent',
			script: { body: 'echo hi', shell: 'bash' },
			permissions: { rules: { bash: 'allow' }, unmatched: 'deny' },
		})
		const text = recordingContext()
		expect(await listCommand(text, ['--home', sb.home])).toBe(0)
		const printed = String(text.out.printed[0])
		expect(printed).toMatch(/^ticker {2}\[active\].*\[script, 0 tokens\]$/m)
		expect(printed).toMatch(/^gate {2}\[active\].*\[script\+agent\]$/m)
		expect(printed.split('\n').find((l) => l.startsWith('agent-job'))).not.toContain('[script')

		const json = recordingContext()
		await listCommand(json, ['--home', sb.home, '--json'])
		const jobs = (
			JSON.parse(String(json.out.printed[0])) as { jobs: { name: string; kind?: string }[] }
		).jobs
		expect(jobs.find((j) => j.name === 'agent-job')?.kind).toBeUndefined()
		expect(jobs.find((j) => j.name === 'ticker')?.kind).toBe('script')
		expect(jobs.find((j) => j.name === 'gate')?.kind).toBe('script+agent')
	})

	it('list, show and history say when a completed run had calls refused', async () => {
		const job = confirmedJob(sb)
		const { appendHistory } = await import('../store/history.js')
		const { writeState, readState } = await import('../store/state.js')
		const refusedCalls = {
			count: 1,
			first: { tool: 'bash', reason: 'the scheduled-run floor refused this call: x' },
		}
		appendHistory(sb.paths, job.id, {
			v: 1,
			kind: 'run',
			at: '2026-09-24T08:03:15.000Z',
			runId: 'r1',
			key: '1',
			trigger: 'scheduled',
			startedAt: '2026-09-24T08:03:00.000Z',
			endedAt: '2026-09-24T08:03:15.000Z',
			status: 'completed',
			exitCode: 0,
			refusedCalls,
		})
		writeState(sb.paths, {
			...readState(sb.paths, job.id),
			lastRun: {
				runId: 'r1',
				status: 'completed',
				endedAt: '2026-09-24T08:03:15.000Z',
				refusedCalls: 1,
			},
		})
		const list = recordingContext()
		await listCommand(list, ['--home', sb.home])
		expect(String(list.out.printed[0])).toMatch(/last completed \(1 call refused\) /)
		const history = recordingContext()
		await historyCommand(history, ['nightly', '--home', sb.home])
		expect(String(history.out.printed[0])).toMatch(
			/run completed\n {6}1 call was refused \(bash: the scheduled-run floor refused this call: x\)/,
		)
	})

	it('pause and resume go through the CLI path and keep the confirmation', async () => {
		const job = confirmedJob(sb)
		expect(await pauseCommand(recordingContext(), ['nightly', '--home', sb.home])).toBe(0)
		expect(readJob(sb.paths, job.id)?.state).toBe('paused')
		expect(await pauseCommand(recordingContext(), ['nightly', '--home', sb.home], true)).toBe(0)
		expect(readJob(sb.paths, job.id)?.state).toBe('active')
	})

	it('remove without a terminal needs --yes', async () => {
		const job = confirmedJob(sb)
		expect(await removeCommand(recordingContext(), ['nightly', '--home', sb.home])).toBe(64)
		expect(await removeCommand(recordingContext(), ['nightly', '--home', sb.home, '--yes'])).toBe(0)
		expect(readJob(sb.paths, job.id)).toBeUndefined()
	})
})

describe('prune', () => {
	it('reaches a removed job’s run files and, once they are gone, its history', async () => {
		const { mkdirSync, writeFileSync, existsSync, utimesSync } = await import('node:fs')
		const { appendHistory } = await import('../store/history.js')
		const { writeRunResult } = await import('../fire/result.js')
		const kept = confirmedJob(sb, { name: 'kept' })
		const gone = confirmedJob(sb, { name: 'gone' })
		const old = new Date(Date.now() - 40 * 86_400_000).toISOString()
		for (const job of [kept, gone]) {
			appendHistory(sb.paths, job.id, {
				v: 1,
				kind: 'run',
				at: old,
				runId: `run-${job.name}`,
				key: '1',
				trigger: 'scheduled',
				startedAt: old,
				endedAt: old,
				status: 'completed',
			})
			writeRunResult(sb.paths, {
				v: 1,
				kind: 'schedule-run-result',
				runId: `run-${job.name}`,
				jobId: job.id,
				status: 'completed',
				exitCode: 0,
				startedAt: old,
				endedAt: old,
			})
		}
		// A run file history never named, old enough to go.
		mkdirSync(sb.paths.runsOf(gone.id), { recursive: true })
		writeFileSync(sb.paths.runLog(gone.id, 'orphan'), 'x')
		const then = new Date(Date.now() - 40 * 86_400_000)
		utimesSync(sb.paths.runLog(gone.id, 'orphan'), then, then)
		expect(await removeCommand(recordingContext(), ['gone', '--home', sb.home, '--yes'])).toBe(0)

		const dry = recordingContext()
		expect(await pruneCommand(dry, ['--home', sb.home])).toBe(0)
		expect(String(dry.out.printed[0])).toMatch(/removed job .* run run-gone/)
		expect(String(dry.out.printed[0])).toMatch(/removed job .* run orphan/)

		expect(await pruneCommand(recordingContext(), ['--home', sb.home, '--delete', '--yes'])).toBe(0)
		expect(existsSync(sb.paths.runsOf(gone.id))).toBe(false)
		expect(existsSync(sb.paths.historyOf(gone.id))).toBe(false)
		expect(existsSync(sb.paths.runResult(kept.id, 'run-kept'))).toBe(false)
		expect(existsSync(sb.paths.historyOf(kept.id))).toBe(true)
	})

	it('reaches the run of a job removed with --force while it ran, once the run is over', async () => {
		const { existsSync } = await import('node:fs')
		const { appendHistory } = await import('../store/history.js')
		const { writeRunResult } = await import('../fire/result.js')
		const { readState, writeState } = await import('../store/state.js')
		const job = confirmedJob(sb, { name: 'busy' })
		const startedAt = new Date(Date.now() - 120_000).toISOString()
		const run = {
			runId: 'run-busy',
			key: 'manual-run-busy',
			trigger: 'manual' as const,
			startedAt,
			daemonEpoch: 'e',
			status: 'running' as const,
		}
		writeState(sb.paths, { ...readState(sb.paths, job.id), activeRun: run })
		appendHistory(sb.paths, job.id, { v: 1, kind: 'run', at: startedAt, ...run })
		const refused = recordingContext()
		expect(await removeCommand(refused, ['busy', '--home', sb.home, '--yes'])).toBe(1)
		expect(refused.out.errors[0]).toMatch(/in progress; pass --force/)
		expect(
			await removeCommand(recordingContext(), ['busy', '--home', sb.home, '--yes', '--force']),
		).toBe(0)
		// The run finishes after its job is gone, with no scheduler to record it.
		writeRunResult(sb.paths, {
			v: 1,
			kind: 'schedule-run-result',
			runId: 'run-busy',
			jobId: job.id,
			status: 'completed',
			exitCode: 0,
			startedAt,
			endedAt: new Date(Date.now() - 1_000).toISOString(),
		})
		expect(
			await pruneCommand(recordingContext(), [
				'--home',
				sb.home,
				'--older-than',
				'0s',
				'--delete',
				'--yes',
			]),
		).toBe(0)
		expect(existsSync(sb.paths.historyOf(job.id))).toBe(false)
		expect(existsSync(sb.paths.runResult(job.id, 'run-busy'))).toBe(false)
	})

	it('records a park removed with --force as cancelled, and prunes it', async () => {
		const { existsSync } = await import('node:fs')
		const { appendHistory, foldHistory, readHistory } = await import('../store/history.js')
		const { readState, writeState } = await import('../store/state.js')
		const job = confirmedJob(sb, { name: 'parked' })
		const startedAt = new Date(Date.now() - 120_000).toISOString()
		const run = {
			runId: 'run-parked',
			key: 'k',
			trigger: 'scheduled' as const,
			startedAt,
			daemonEpoch: 'e',
			status: 'awaiting-approval' as const,
		}
		writeState(sb.paths, { ...readState(sb.paths, job.id), activeRun: run })
		appendHistory(sb.paths, job.id, { v: 1, kind: 'run', at: startedAt, ...run })
		const refused = recordingContext()
		expect(await removeCommand(refused, ['parked', '--home', sb.home, '--yes'])).toBe(1)
		expect(refused.out.errors[0]).toMatch(/waiting for approval; pass --force .* abandoned/)
		expect(
			await removeCommand(recordingContext(), ['parked', '--home', sb.home, '--yes', '--force']),
		).toBe(0)
		const runs = foldHistory(readHistory(sb.paths, job.id)).filter((r) => r.kind === 'run')
		expect(runs[0]).toMatchObject({ status: 'cancelled', runId: 'run-parked' })
		await new Promise((r) => setTimeout(r, 5))
		expect(
			await pruneCommand(recordingContext(), [
				'--home',
				sb.home,
				'--older-than',
				'0s',
				'--delete',
				'--yes',
			]),
		).toBe(0)
		expect(existsSync(sb.paths.historyOf(job.id))).toBe(false)
	})
})

it.each([
	['--tz', 'Mars/Base'],
	['--timeout', 'banana'],
	['--token-budget', '-5'],
	['--token-budget', '100000000000000000000'],
	['--max-iterations', 'abc'],
	['--keep-sessions', '1.5'],
	['--wait-for-provider', '-1s'],
	['--when', 'every 99999999d'],
	['--approval-ttl', '0d'],
])('reports invalid %s with exit 64', async (flag, value) => {
	const ctx = recordingContext()
	expect(
		await addCommand(ctx, [...base(sb), '--permissions', 'read-only', '--yes', flag, value]),
	).toBe(64)
	expect(ctx.out.errors.join(' ')).toContain(flag)
})

it('rejects a negative history limit before finding the job', async () => {
	const ctx = recordingContext()
	expect(await historyCommand(ctx, ['nightly', '--home', sb.home, '--limit', '-1'])).toBe(64)
	expect(ctx.out.errors.join(' ')).toContain('--limit')
})

it('shows a one-time job in its saved zone and an unlimited token budget', async () => {
	const job = confirmedJob(
		sb,
		{
			when: 'at 2030-03-31 03:30',
			tz: 'Europe/Berlin',
		},
		new Date('2026-01-01T00:00:00Z'),
	)
	const ctx = recordingContext()
	expect(await showCommand(ctx, [job.name, '--home', sb.home])).toBe(0)
	expect(ctx.out.printed.join(' ')).toContain('once at 2030-03-31 03:30 (Europe/Berlin)')
	expect(ctx.out.printed.join(' ')).toContain('Budget      no token limit')
})

it('warns when active jobs have no scheduler', async () => {
	confirmedJob(sb)
	const ctx = recordingContext()
	expect(await listCommand(ctx, ['--home', sb.home])).toBe(0)
	expect(ctx.out.printed.join(' ')).toContain('The scheduler is not running')
})

it('explains that a paused job has never been confirmed', async () => {
	await addCommand(recordingContext(), [...base(sb), '--permissions', 'read-only', '--yes'])
	expect(await pauseCommand(recordingContext(), ['nightly', '--home', sb.home], false)).toBe(0)
	const ctx = recordingContext()
	expect(await pauseCommand(ctx, ['nightly', '--home', sb.home], true)).toBe(1)
	expect(ctx.out.errors.join(' ')).toContain('has never been confirmed')
})
