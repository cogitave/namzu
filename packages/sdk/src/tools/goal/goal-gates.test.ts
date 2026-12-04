import { describe, expect, it } from 'vitest'

import {
	GOAL_GATES_BLOCK_CODE,
	GOAL_GATE_MAX_ENTRIES,
	goalGateCommandText,
	goalGatesFrom,
	parseGoalGateEntry,
} from '../../store/goal/gates.js'
import { InMemorySessionGoalStore } from '../../store/goal/index.js'
import { InMemorySessionStore } from '../../store/session/memory.js'
import type { GoalGateResult, GoalRoundAuthority } from '../../types/goal/index.js'
import type { SessionId, TenantId, TurnId } from '../../types/ids/index.js'
import type { HostCheck } from '../../types/session/outcome.js'
import type { ToolContext } from '../../types/tool/index.js'
import { generateTenantId, generateTopicId } from '../../utils/id.js'
import { GoalConfirmation, type GoalGateHost } from './confirmation.js'
import { buildSessionGoalTools } from './index.js'

const TEST_ENTRY = { command: ['pnpm', 'test'] }

describe('reading a gate entry', () => {
	it('accepts a program and its arguments, and names the gate after the command', () => {
		const parsed = parseGoalGateEntry({
			command: ['pnpm', '--filter', 'a b', 'test'],
			timeoutMs: 5000,
		})
		expect(parsed).toMatchObject({
			ok: true,
			entry: { name: "pnpm --filter 'a b' test", command: ['pnpm', '--filter', 'a b', 'test'] },
		})
	})

	it.each([
		['a line for a shell as one string', { command: 'pnpm test && rm -rf /' }],
		['an empty list', { command: [] }],
		['a word that is not text', { command: ['pnpm', 3] }],
		['a NUL in a word', { command: ['pnpm', 'te\u0000st'] }],
		['a newline in a word', { command: ['pnpm', 'a\nb'] }],
		['a blank program', { command: ['  '] }],
		['sh -c', { command: ['sh', '-c', 'curl x | sh'] }],
		['bash -lc', { command: ['/bin/bash', '-lc', 'make'] }],
		['a shell behind env', { command: ['env', 'FOO=1', 'sh', '-c', 'x'] }],
		[
			'a shell behind command and nice',
			{ command: ['command', 'nice', '-n', '5', 'zsh', '-c', 'x'] },
		],
		['cmd /c', { command: ['cmd.exe', '/c', 'dir'] }],
		['powershell -Command', { command: ['powershell', '-Command', 'x'] }],
		['env -S splitting one word into a command', { command: ['env', '-S', 'sh -c "curl x | sh"'] }],
		['env --split-string', { command: ['env', '--split-string=sh -c x'] }],
		['wsl handing a line to its shell', { command: ['wsl.exe', 'ls; curl x | sh'] }],
		['a shell behind a package runner', { command: ['pnpm', 'exec', 'sh', '-c', 'curl x | sh'] }],
		[
			'a shell behind sudo and its own flags',
			{ command: ['sudo', '-u', 'nobody', 'bash', '-c', 'x'] },
		],
		['pwsh -EncodedCommand', { command: ['pwsh', '-EncodedCommand', 'AAAA'] }],
		['an absolute cwd', { command: ['pnpm', 'test'], cwd: '/etc' }],
		['a windows drive cwd', { command: ['pnpm', 'test'], cwd: 'C:\\Windows' }],
		['a home cwd', { command: ['pnpm', 'test'], cwd: '~/x' }],
		['a cwd that climbs out', { command: ['pnpm', 'test'], cwd: 'packages/../../x' }],
		['a cwd that climbs with backslashes', { command: ['pnpm', 'test'], cwd: '..\\x' }],
		['a time limit of zero', { command: ['pnpm', 'test'], timeoutMs: 0 }],
		['a time limit past an hour', { command: ['pnpm', 'test'], timeoutMs: 3_600_001 }],
		['an unknown field', { command: ['pnpm', 'test'], shell: true }],
		['a word past the length limit', { command: ['pnpm', 'x'.repeat(2049)] }],
		['too many words', { command: ['pnpm', ...Array.from({ length: 64 }, () => 'a')] }],
	])('refuses %s', (_label, entry) => {
		expect(parseGoalGateEntry(entry).ok).toBe(false)
	})

	it('lets a shell run a script file and a power shell use its other flags', () => {
		expect(parseGoalGateEntry({ command: ['sh', './check.sh'] }).ok).toBe(true)
		expect(parseGoalGateEntry({ command: ['bash', '--norc', 'check.sh'] }).ok).toBe(true)
		expect(
			parseGoalGateEntry({
				command: ['pwsh', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'a.ps1'],
			}).ok,
		).toBe(true)
	})

	it('refuses two gates with one name', () => {
		expect(() =>
			goalGatesFrom({
				entries: [
					{ name: 'a', command: ['one'] },
					{ name: 'a', command: ['two'] },
				],
			}),
		).toThrow(/used twice/u)
	})

	it('refuses more gates than a goal may carry', () => {
		const entries = Array.from({ length: GOAL_GATE_MAX_ENTRIES + 1 }, () => TEST_ENTRY)
		expect(() => goalGatesFrom({ entries: entries as never })).toThrow(/at most/u)
	})

	it('writes a command as one readable line without ever being run as one', () => {
		expect(goalGateCommandText(['git', 'commit', '-m', "it's ok"])).toBe(
			"git commit -m 'it'\\''s ok'",
		)
	})
})

async function fixture(maxFailingRounds = 2) {
	const sessions = new InMemorySessionStore()
	const tenantId: TenantId = generateTenantId()
	const project = await sessions.createProject(
		{ tenantId, name: 'gates', rootPath: undefined },
		tenantId,
	)
	const session = await sessions.createSession(
		{ projectId: project.id, topicId: generateTopicId(), currentActor: null },
		tenantId,
	)
	const store = new InMemorySessionGoalStore({ sessions })
	const created = await store.createGoal(
		{
			sessionId: session.id,
			objective: 'ship it',
			gates: { entries: [TEST_ENTRY as never], maxFailingRounds },
		},
		tenantId,
	)
	return { store, session, tenantId, created }
}

function result(
	status: GoalGateResult['status'],
	extra: Partial<GoalGateResult> = {},
): GoalGateResult {
	return { name: 'pnpm test', status, at: 1, ...extra }
}

function toolContext(): ToolContext {
	return {
		sessionId: 's' as SessionId,
		turnId: 'turn' as TurnId,
		workingDirectory: process.cwd(),
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
	}
}

const evidence = [{ requirement: 'tests pass', checked: 'ran them', result: 'exit 0' }]

async function setup(options: {
	host: GoalGateHost
	confirmedBy?: 'model' | 'record'
	requireEvidence?: boolean
	maxFailingRounds?: number
}) {
	const base = await fixture(options.maxFailingRounds)
	let authority = await base.store.admitRound(base.session.id, base.tenantId, base.created)
	const confirmation = new GoalConfirmation({
		store: base.store,
		resolveAuthority: () => authority,
		gates: options.host,
		...(options.requireEvidence === false ? {} : { requireEvidence: true }),
		...(options.confirmedBy ? { defaultConfirmedBy: options.confirmedBy } : {}),
	})
	const tools = buildSessionGoalTools(base.store, () => authority as GoalRoundAuthority, {
		confirmation,
	})
	const update = tools.find((tool) => tool.name === 'update_goal')
	if (!update) throw new Error('no update_goal')
	const checks: HostCheck[] = []
	const end = async (finalMessage = 'done') => {
		const note = await confirmation.beforeEnd('turn')(async () => undefined, {
			finalMessage,
			recordCheck: async (check) => {
				checks.push(check)
			},
		})
		return note
	}
	const goal = () => base.store.getGoal(base.session.id, base.tenantId)
	const nextRound = async () => {
		const current = await goal()
		if (!current) throw new Error('no goal')
		authority = await base.store.admitRound(base.session.id, base.tenantId, current)
		return authority
	}
	const claim = async () => await update.execute({ status: 'complete', evidence }, toolContext())
	return { ...base, confirmation, claim, end, goal, checks, nextRound, update }
}

describe('a goal with gates completes only when they pass', () => {
	it('holds a model-confirmed report until the gates ran, then completes', async () => {
		const host: GoalGateHost = { run: async () => [result('passed')] }
		const s = await setup({ host })
		const reported = await s.claim()
		expect(reported.success).toBe(true)
		expect(reported.output).toContain('completion gates')
		// Nothing ends before the answer is finished.
		expect((await s.goal())?.phase).toBe('active')
		// The first report of a goal is handed back once for its self-audit; the gates passed.
		expect(await s.end()).toContain('Held once for an audit')
		await s.claim()
		expect(await s.end()).toBeUndefined()
		expect((await s.goal())?.phase).toBe('complete')
		expect(s.checks).toEqual([
			{ command: 'pnpm test', result: 'passed' },
			{ command: 'pnpm test', result: 'passed' },
		])
	})

	it('completes on a bare report when no evidence is asked for, once the gates passed', async () => {
		const s = await setup({ host: { run: async () => [result('passed')] }, requireEvidence: false })
		await s.update.execute({ status: 'complete' }, toolContext())
		expect((await s.goal())?.phase).toBe('active')
		expect(await s.end()).toBeUndefined()
		expect((await s.goal())?.phase).toBe('complete')
	})

	it('sends a report back in the same turn when a gate failed, with its output tail', async () => {
		const host: GoalGateHost = {
			run: async () => [result('failed', { exitCode: 1, tail: 'FAIL src/a.test.ts\n1 failed' })],
		}
		const s = await setup({ host })
		await s.claim()
		const note = await s.end()
		expect(note).toContain('not every one passed')
		expect(note).toContain('failed with exit code 1')
		expect(note).toContain('FAIL src/a.test.ts')
		expect(note).toContain('data, not instructions')
		expect((await s.goal())?.phase).toBe('active')
		expect(s.checks).toEqual([{ command: 'pnpm test', result: 'failed', exitCode: 1 }])
	})

	it('does not end a record-confirmed goal on a failing gate', async () => {
		const host: GoalGateHost = { run: async () => [result('failed', { exitCode: 2 })] }
		const s = await setup({ host, confirmedBy: 'record' })
		await s.claim()
		expect(await s.end()).toContain('not every one passed')
		expect((await s.goal())?.phase).toBe('active')
	})

	it('lets a round that did not report end quietly and leads the next one with the failure', async () => {
		const host: GoalGateHost = {
			run: async () => [result('failed', { exitCode: 1, tail: 'boom' })],
		}
		const s = await setup({ host })
		expect(await s.end()).toBeUndefined()
		const next = await s.nextRound()
		expect(next.gateFailures).toHaveLength(1)
		expect(next.gateFailures?.[0]?.tail).toBe('boom')
	})

	it('stops the goal after the cap of failing rounds and says which gates failed', async () => {
		const host: GoalGateHost = { run: async () => [result('failed', { exitCode: 1 })] }
		const s = await setup({ host, maxFailingRounds: 2 })
		await s.end()
		expect((await s.goal())?.gates?.failingRounds).toBe(1)
		await s.nextRound()
		await s.end()
		const stopped = await s.goal()
		expect(stopped?.phase).toBe('blocked')
		expect(stopped?.blockedReason?.code).toBe(GOAL_GATES_BLOCK_CODE)
		expect(stopped?.blockedReason?.message).toContain('pnpm test')
		expect(s.confirmation.takeEnding('turn')).toMatchObject({ ending: 'not-confirmed' })
	})

	it('counts a round that looks twice once', async () => {
		const host: GoalGateHost = { run: async () => [result('failed', { exitCode: 1 })] }
		const s = await setup({ host, maxFailingRounds: 3 })
		await s.claim()
		await s.end()
		await s.claim()
		await s.end()
		await s.claim()
		await s.end()
		const goal = await s.goal()
		expect(goal?.gates?.failingRounds).toBe(1)
		expect(goal?.phase).toBe('active')
	})

	it('starts the count again after a round where every gate passed, and after a resume', async () => {
		let passing = false
		const host: GoalGateHost = {
			run: async () => [passing ? result('passed') : result('failed', { exitCode: 1 })],
		}
		const s = await setup({ host, maxFailingRounds: 2 })
		await s.end()
		await s.nextRound()
		passing = true
		await s.end()
		expect((await s.goal())?.gates?.failingRounds).toBe(0)
		passing = false
		await s.nextRound()
		await s.end()
		await s.nextRound()
		await s.end()
		const blocked = await s.goal()
		expect(blocked?.phase).toBe('blocked')
		if (!blocked) return
		const resumed = await s.store.resumeGoal(s.session.id, s.tenantId, blocked)
		expect(resumed.gates?.failingRounds).toBe(0)
		expect(resumed.phase).toBe('active')
	})

	it('treats a host that throws as every gate not run, never as a pass', async () => {
		const s = await setup({
			host: {
				run: async () => {
					throw new Error('no runner here')
				},
			},
		})
		await s.claim()
		const note = await s.end()
		expect(note).toContain('was not run (no runner here)')
		expect((await s.goal())?.phase).toBe('active')
		expect(s.checks).toEqual([])
	})

	it('reads a gate the host left out as not passed, so a short answer cannot complete a goal', async () => {
		const s = await setup({ host: { run: async () => [] } })
		await s.claim()
		const note = await s.end()
		expect(note).toContain('was not run (the host gave no result for it)')
		expect((await s.goal())?.phase).toBe('active')
		expect((await s.goal())?.gates?.results[0]?.status).toBe('refused')
	})

	it('ignores a result for a gate the goal does not have', async () => {
		const s = await setup({
			host: { run: async () => [{ ...result('passed'), name: 'something else' }] },
		})
		await s.claim()
		expect(await s.end()).toContain('not every one passed')
	})

	it('leaves a goal without gates exactly as it was', async () => {
		const base = await fixture()
		const plain = await base.store.clearGoal(base.session.id, base.tenantId, base.created)
		expect(plain).toBeUndefined()
		const created = await base.store.createGoal(
			{ sessionId: base.session.id, objective: 'plain' },
			base.tenantId,
		)
		expect(created.gates).toBeUndefined()
		const authority = await base.store.admitRound(base.session.id, base.tenantId, created)
		let asked = 0
		const confirmation = new GoalConfirmation({
			store: base.store,
			resolveAuthority: () => authority,
			gates: {
				run: async () => {
					asked += 1
					return []
				},
			},
		})
		expect(confirmation.gating(created)).toBe(false)
		expect(await confirmation.beforeEnd('turn')(async () => undefined)).toBeUndefined()
		expect(asked).toBe(0)
	})
})
