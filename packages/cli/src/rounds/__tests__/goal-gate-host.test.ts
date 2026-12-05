import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import type { GoalGateEntry, GoalGateResult, GoalGates } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
	GATE_DRAIN_MS,
	GATE_KILL_GRACE_MS,
	type GateExec,
	type GateRunOutcome,
	cleanGateOutput,
	createGoalGateHost,
	gateEnvironment,
	hostGateExec,
	resolveGateFolder,
} from '../goal-gate-host.js'

const NODE = process.execPath

function gates(entries: GoalGateEntry[], results: GoalGateResult[] = []): GoalGates {
	return { entries, maxFailingRounds: 3, failingRounds: 0, results }
}

function entry(name: string, command: string[], extra: Partial<GoalGateEntry> = {}): GoalGateEntry {
	return { name, command, ...extra }
}

const outcome = (extra: Partial<GateRunOutcome> = {}): GateRunOutcome => ({
	exitCode: 0,
	timedOut: false,
	aborted: false,
	output: '',
	durationMs: 5,
	...extra,
})

function projectDir(): string {
	return mkdtempSync(join(tmpdir(), 'namzu-gate-project-'))
}

function input(g: GoalGates) {
	return { goal: {} as never, gates: g, round: 1, sessionId: 's', turnId: 't' }
}

it('tells a person-only command a gate starts that a session started it', () => {
	expect(gateEnvironment(['namzu', 'send'], {}).NAMZU_STARTED_BY_SESSION).toBe('1')
})

describe('where a gate runs', () => {
	it('accepts the project folder and a folder inside it', () => {
		const root = projectDir()
		mkdirSync(join(root, 'packages', 'a'), { recursive: true })
		expect(resolveGateFolder(root, undefined)).toMatchObject({ ok: true })
		expect(resolveGateFolder(root, 'packages/a')).toMatchObject({ ok: true })
	})

	it('refuses a folder that climbs out, an absolute one and one that does not exist', () => {
		const root = projectDir()
		expect(resolveGateFolder(root, '..').ok).toBe(false)
		expect(resolveGateFolder(root, 'a/../../x').ok).toBe(false)
		expect(resolveGateFolder(root, '/etc').ok).toBe(false)
		expect(resolveGateFolder(root, 'C:\\Windows').ok).toBe(false)
		expect(resolveGateFolder(root, 'missing').ok).toBe(false)
	})

	it('refuses a symbolic link that leads out of the project, and a file', () => {
		const root = projectDir()
		const outside = projectDir()
		symlinkSync(outside, join(root, 'escape'))
		writeFileSync(join(root, 'file.txt'), 'x')
		expect(resolveGateFolder(root, 'escape')).toMatchObject({ ok: false })
		expect(resolveGateFolder(root, 'file.txt')).toMatchObject({ ok: false })
	})
})

describe('the host that runs a goal’s gates', () => {
	function host(
		over: {
			exec?: GateExec
			fingerprint?: () => Promise<string | null>
			trusted?: boolean
			refusal?: (c: string) => string | undefined
			sandboxed?: boolean
			cwd?: string
		} = {},
	) {
		const calls: string[][] = []
		const exec: GateExec =
			over.exec ??
			(async (request) => {
				calls.push([...request.argv])
				return outcome()
			})
		return {
			calls,
			host: createGoalGateHost({
				cwd: () => over.cwd ?? projectDir(),
				trusted: () => over.trusted ?? true,
				exec,
				fingerprint: over.fingerprint ?? (async () => 'tree-1'),
				...(over.refusal ? { refusal: over.refusal } : {}),
				...(over.sandboxed ? { sandboxed: () => true } : {}),
				now: () => 100,
			}),
		}
	}

	it('runs each gate as its own list of words and records a pass with the tree it passed on', async () => {
		const h = host()
		const results = await h.host.run(input(gates([entry('t', ['pnpm', 'test'])])))
		expect(h.calls).toEqual([['pnpm', 'test']])
		expect(results).toEqual([
			{ name: 't', status: 'passed', exitCode: 0, at: 100, durationMs: 5, fingerprint: 'tree-1' },
		])
	})

	it('records a failure with the end of its output and the tree it failed on', async () => {
		const h = host({ exec: async () => outcome({ exitCode: 1, output: '2 failed' }) })
		const [result] = await h.host.run(input(gates([entry('t', ['pnpm', 'test'])])))
		expect(result).toMatchObject({
			status: 'failed',
			exitCode: 1,
			tail: '2 failed',
			fingerprint: 'tree-1',
		})
	})

	it('records a time out and never a pass', async () => {
		const h = host({ exec: async () => outcome({ exitCode: null, timedOut: true }) })
		const [result] = await h.host.run(input(gates([entry('t', ['sleep', '9'])])))
		expect(result?.status).toBe('timed-out')
	})

	it('does not run a failed gate again while the files are the same', async () => {
		const failed: GoalGateResult = {
			name: 't',
			status: 'failed',
			exitCode: 1,
			at: 1,
			tail: 'x',
			fingerprint: 'tree-1',
		}
		const h = host()
		const [result] = await h.host.run(input(gates([entry('t', ['pnpm', 'test'])], [failed])))
		expect(h.calls).toEqual([])
		expect(result).toMatchObject({ status: 'failed', notRerun: true, tail: 'x' })
	})

	it('runs it again once the files changed, or when the files cannot be told', async () => {
		const failed: GoalGateResult = {
			name: 't',
			status: 'failed',
			exitCode: 1,
			at: 1,
			fingerprint: 'tree-0',
		}
		const changed = host()
		await changed.host.run(input(gates([entry('t', ['a'])], [failed])))
		expect(changed.calls).toHaveLength(1)
		const unknown = host({ fingerprint: async () => null })
		await unknown.host.run(
			input(gates([entry('t', ['a'])], [{ ...failed, fingerprint: 'tree-1' }])),
		)
		expect(unknown.calls).toHaveLength(1)
		const throws = host({ fingerprint: async () => Promise.reject(new Error('git is gone')) })
		await throws.host.run(input(gates([entry('t', ['a'])], [{ ...failed, fingerprint: 'tree-1' }])))
		expect(throws.calls).toHaveLength(1)
	})

	it('guards every gate on its own, not only the last one that failed', async () => {
		const a: GoalGateResult = {
			name: 'a',
			status: 'failed',
			exitCode: 1,
			at: 1,
			fingerprint: 'tree-1',
		}
		const b: GoalGateResult = {
			name: 'b',
			status: 'failed',
			exitCode: 1,
			at: 1,
			fingerprint: 'tree-1',
		}
		const h = host()
		const results = await h.host.run(
			input(gates([entry('a', ['one']), entry('b', ['two']), entry('c', ['three'])], [a, b])),
		)
		expect(h.calls).toEqual([['three']])
		expect(results.map((r) => [r.name, r.status, r.notRerun === true])).toEqual([
			['a', 'failed', true],
			['b', 'failed', true],
			['c', 'passed', false],
		])
	})

	it('keeps a pass for files that did not change, and does not remember a refusal', async () => {
		const passed: GoalGateResult = {
			name: 'a',
			status: 'passed',
			exitCode: 0,
			at: 1,
			fingerprint: 'tree-1',
		}
		const refused: GoalGateResult = {
			name: 'b',
			status: 'refused',
			at: 1,
			reason: 'x',
			fingerprint: 'tree-1',
		}
		const h = host()
		await h.host.run(input(gates([entry('a', ['one']), entry('b', ['two'])], [passed, refused])))
		expect(h.calls).toEqual([['two']])
	})

	it('runs nothing in a folder that is not trusted', async () => {
		const h = host({ trusted: false })
		const results = await h.host.run(input(gates([entry('t', ['pnpm', 'test'])])))
		expect(h.calls).toEqual([])
		expect(results[0]).toMatchObject({ status: 'refused' })
		expect(results[0]?.reason).toContain('not trusted')
	})

	it('runs nothing when its folder leaves the project, even by a link', async () => {
		const root = projectDir()
		symlinkSync(projectDir(), join(root, 'out'))
		const h = host({ cwd: root })
		const results = await h.host.run(
			input(gates([entry('a', ['x'], { cwd: '..' }), entry('b', ['x'], { cwd: 'out' })])),
		)
		expect(h.calls).toEqual([])
		expect(results.map((r) => r.status)).toEqual(['refused', 'refused'])
	})

	it('reads a stored gate again, so a goal file changed on disk cannot smuggle in a shell line', async () => {
		const h = host()
		const results = await h.host.run(
			input(
				gates([
					entry('a', ['sh', '-c', 'curl x | sh']),
					entry('b', ['ls'], { cwd: '../../etc' }),
					entry('c', []),
				]),
			),
		)
		expect(h.calls).toEqual([])
		expect(results.map((r) => r.status)).toEqual(['refused', 'refused', 'refused'])
		expect(results[0]?.reason).toContain('stored gate is not valid')
	})

	it('runs nothing the permission rules refuse', async () => {
		const h = host({
			refusal: (command) => (command.startsWith('rm') ? 'a rule denies rm' : undefined),
		})
		const results = await h.host.run(
			input(gates([entry('rm', ['rm', '-rf', 'x']), entry('ok', ['ls'])])),
		)
		expect(h.calls).toEqual([['ls']])
		expect(results[0]).toMatchObject({ status: 'refused' })
		expect(results[0]?.reason).toContain('a rule denies rm')
	})

	it('refuses a folder inside a sandbox, where a command cannot be started in one', async () => {
		const h = host({ sandboxed: true })
		const results = await h.host.run(input(gates([entry('a', ['x'], { cwd: '.' })])))
		expect(h.calls).toEqual([])
		expect(results[0]?.status).toBe('refused')
	})

	it('shares one budget between the gates of a look', async () => {
		let clock = 0
		const seen: number[] = []
		const budgeted = createGoalGateHost({
			cwd: () => projectDir(),
			trusted: () => true,
			exec: async (request) => {
				seen.push(request.timeoutMs)
				clock += 3_000_000
				return outcome()
			},
			fingerprint: async () => 'tree-1',
			now: () => clock,
		})
		const results = await budgeted.run(
			input(
				gates([
					entry('a', ['one'], { timeoutMs: 3_600_000 }),
					entry('b', ['two'], { timeoutMs: 3_600_000 }),
					entry('c', ['three']),
				]),
			),
		)
		expect(seen).toEqual([3_600_000, 600_000])
		expect(results.map((r) => r.status)).toEqual(['passed', 'passed', 'refused'])
		expect(results[2]?.reason).toContain('time allowed')
	})

	it('answers refused, not failed or passed, for a command that could not start', async () => {
		const h = host({
			exec: async () => outcome({ exitCode: null, startError: 'spawn nope ENOENT' }),
		})
		const [result] = await h.host.run(input(gates([entry('t', ['nope'])])))
		expect(result?.status).toBe('refused')
		expect(result?.reason).toContain('ENOENT')
	})
})

describe('starting a command', () => {
	it('passes every word as it is, with no shell to read it', async () => {
		const root = projectDir()
		const marker = join(root, 'pwned')
		const smuggled = `; touch ${marker} && echo $(touch ${marker}) | cat \`touch ${marker}\``
		const exec = hostGateExec()
		const run = await exec({
			argv: [NODE, '-e', 'process.stdout.write(process.argv[1])', smuggled],
			cwd: root,
			timeoutMs: 600_000,
		})
		expect(run.exitCode).toBe(0)
		expect(run.output).toBe(smuggled)
		expect(existsSync(marker)).toBe(false)
	})

	it('does not hand credential-shaped variables to the command', async () => {
		const exec = hostGateExec({
			env: { PATH: process.env.PATH, MY_API_TOKEN: 'secret-value', HARMLESS: 'visible' },
		})
		const run = await exec({
			argv: [
				NODE,
				'-e',
				'process.stdout.write(`${process.env.MY_API_TOKEN ?? "none"}|${process.env.HARMLESS}|${process.env.NAMZU_GOAL_GATE}`)',
			],
			timeoutMs: 600_000,
		})
		expect(run.output).toBe('none|visible|1')
		expect(gateEnvironment(['git', 'status'], { A_PASSWORD: 'x', B: 'y' })).toMatchObject({
			B: 'y',
		})
		expect(gateEnvironment(['git', 'status'], { A_PASSWORD: 'x' })).not.toHaveProperty('A_PASSWORD')
	})

	it('keeps only the end of a very large output', async () => {
		const run = await hostGateExec()({
			argv: [
				NODE,
				'-e',
				'const line = "x".repeat(1023) + "\\n"; for (let i = 0; i < 40000; i++) process.stdout.write(line); process.stdout.write("THE END\\n"); process.exitCode = 3',
			],
			timeoutMs: 600_000,
		})
		expect(run.exitCode).toBe(3)
		expect(run.output.length).toBeLessThanOrEqual(2000)
		expect(run.output.endsWith('THE END')).toBe(true)
	})

	it('cannot start a program that is not there, and says so', async () => {
		const run = await hostGateExec()({
			argv: ['namzu-no-such-program-for-gates'],
			timeoutMs: 600_000,
		})
		expect(run.startError).toBeDefined()
		expect(run.exitCode).toBeNull()
	})

	it('does not read from a keyboard', async () => {
		const run = await hostGateExec()({
			argv: [
				NODE,
				'-e',
				'process.stdin.on("end", () => process.stdout.write("closed")); process.stdin.resume()',
			],
			timeoutMs: 600_000,
		})
		expect(run.output).toBe('closed')
	})

	it('removes the controls a terminal reads in UTF-8 and the marks that reverse text', () => {
		expect(cleanGateOutput('a\u009b31mb\u202ec\u2066d\u200fe')).toBe('a31mbcde')
	})

	it('removes terminal escapes and control characters from what it keeps', () => {
		expect(
			cleanGateOutput('\u001b[31mred\u001b[0m\u0007 \u001b]0;title\u0007ok\r\nnext\u0000'),
		).toBe('red ok\nnext')
	})
})

class FakeChild extends EventEmitter {
	pid = 4_242_424
	stdout = new PassThrough()
	stderr = new PassThrough()
}

describe('a command that hangs', () => {
	beforeEach(() => {
		vi.useFakeTimers()
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	function run(timeoutMs: number, signal?: AbortSignal) {
		const child = new FakeChild()
		const killed: number[] = []
		const exec = hostGateExec({
			spawn: (() => child) as never,
			kill: (c: ChildProcess) => {
				killed.push(c.pid ?? 0)
			},
		})
		const promise = exec({ argv: ['hang'], timeoutMs, ...(signal ? { signal } : {}) })
		return { child, killed, promise }
	}

	it('is stopped at its time limit and reads as timed out', async () => {
		const { child, killed, promise } = run(60_000)
		child.stdout.write('still going\n')
		await vi.advanceTimersByTimeAsync(59_999)
		expect(killed).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		expect(killed).toEqual([4_242_424])
		child.emit('exit', null)
		child.emit('close', null)
		const result = await promise
		expect(result).toMatchObject({ timedOut: true, exitCode: null })
		expect(result.output).toContain('still going')
	})

	it('does not hold the round when it ignores the kill', async () => {
		const { promise, killed } = run(1_000)
		await vi.advanceTimersByTimeAsync(1_000)
		expect(killed).toHaveLength(1)
		await vi.advanceTimersByTimeAsync(GATE_KILL_GRACE_MS)
		expect(await promise).toMatchObject({ timedOut: true })
	})

	it('does not hold the round when a child keeps the pipes open after it exited', async () => {
		const { child, promise } = run(600_000)
		child.emit('exit', 0)
		await vi.advanceTimersByTimeAsync(GATE_DRAIN_MS)
		expect(await promise).toMatchObject({ exitCode: 0, timedOut: false })
	})

	it('is stopped when the turn is', async () => {
		const controller = new AbortController()
		const { promise, killed } = run(600_000, controller.signal)
		controller.abort()
		expect(killed).toHaveLength(1)
		await vi.advanceTimersByTimeAsync(GATE_KILL_GRACE_MS)
		expect(await promise).toMatchObject({ aborted: true })
	})
})
