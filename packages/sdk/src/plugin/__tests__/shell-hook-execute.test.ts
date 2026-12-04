/**
 * Hook commands run through a caller's executor, and a host that narrows what
 * a hook's answer may do.
 *
 * Nothing here waits on the clock: the deadline test drives fake timers, and
 * every other test awaits the promise it is about. Host children are counted
 * by wrapping every way `node:child_process` starts one.
 */

import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const started = vi.hoisted(() => ({ count: 0 }))

vi.mock('node:child_process', async (importOriginal) => {
	const actual = await importOriginal<typeof import('node:child_process')>()
	const counted = <T extends (...args: never[]) => unknown>(fn: T): T =>
		((...args: Parameters<T>) => {
			started.count += 1
			return fn(...args)
		}) as T
	return {
		...actual,
		spawn: counted(actual.spawn),
		spawnSync: counted(actual.spawnSync),
		exec: counted(actual.exec),
		execFile: counted(actual.execFile),
		execSync: counted(actual.execSync),
		execFileSync: counted(actual.execFileSync),
		fork: counted(actual.fork),
	}
})

import type { PluginHookContext, PluginHookDefinition } from '../../types/plugin/index.js'
import { asSessionId, asTurnId } from '../../utils/id.js'
import { NOOP_LOGGER } from '../../utils/log/create-logger.js'
import type { ShellHookExecRequest, ShellHookExecResult } from '../shell-hook-execute.js'
import { restrictHookVerdict } from '../shell-hook-restrict.js'
import {
	SHELL_HOOK_EVENTS,
	type ShellHookEvent,
	type ShellHookHandler,
	type ShellHookOptions,
	createShellHook,
	runShellHook,
} from '../shell-hook.js'

const SESSION = '0190a5b2-7c3d-7e4f-8a9b-0c1d2e3f4a5b'
const TURN = 'f9ad17f0-01b6-4905-810a-3ef3324a614d'

function context(event: ShellHookEvent = 'pre_tool_use'): PluginHookContext {
	return {
		event,
		sessionId: asSessionId(SESSION),
		turnId: asTurnId(TURN),
		toolName: 'bash',
		toolInput: { command: 'ls' },
		signal: new AbortController().signal,
	} as unknown as PluginHookContext
}

async function fire(
	event: ShellHookEvent,
	entry: ShellHookHandler,
	options: ShellHookOptions,
	given: PluginHookContext = context(event),
) {
	const hook = createShellHook(event, entry, options) as PluginHookDefinition & {
		handler: (context: PluginHookContext) => Promise<unknown>
	}
	return hook.handler(given)
}

const answers =
	(stdout: string, exitCode = 0): (() => Promise<ShellHookExecResult>) =>
	async () => ({ exitCode, stdout, stderr: '' })

let scratch: string | undefined
beforeEach(() => {
	started.count = 0
})
afterEach(() => {
	vi.useRealTimers()
	if (scratch !== undefined) rmSync(scratch, { recursive: true, force: true })
	scratch = undefined
})

describe('an executor for command hooks', () => {
	it('starts no host child for any hook event, in the shell form or the exec form', async () => {
		const requests: ShellHookExecRequest[] = []
		const execute = async (request: ShellHookExecRequest): Promise<ShellHookExecResult> => {
			requests.push(request)
			return { exitCode: 0, stdout: '', stderr: '' }
		}
		for (const event of SHELL_HOOK_EVENTS) {
			await fire(event, { command: 'echo hi' }, { cwd: process.cwd(), execute })
			await fire(event, { command: '/bin/echo', args: ['hi'] } as ShellHookHandler, {
				cwd: process.cwd(),
				execute,
			})
		}
		expect(requests.length).toBe(SHELL_HOOK_EVENTS.length * 2)
		expect(started.count).toBe(0)
	})

	it('starts no host child for an async hook or for runShellHook itself', async () => {
		let release: () => void = () => undefined
		const gate = new Promise<void>((resolve) => {
			release = resolve
		})
		const execute = async (): Promise<ShellHookExecResult> => {
			await gate
			return { exitCode: 0, stdout: '', stderr: '' }
		}
		await fire('post_tool_use', { command: 'x', async: true }, { cwd: process.cwd(), execute })
		release()
		await runShellHook(
			{ command: 'x' },
			{ event: 'turn_start', cwd: process.cwd(), sessionId: SESSION },
			undefined,
			execute,
		)
		expect(started.count).toBe(0)
	})

	it('does not fall back to a host child when the executor fails or throws', async () => {
		const rejects = async (): Promise<ShellHookExecResult> => {
			throw new Error('the sandbox is gone')
		}
		const throws = ((): Promise<ShellHookExecResult> => {
			throw new Error('sync failure')
		}) as () => Promise<ShellHookExecResult>
		for (const execute of [rejects, throws]) {
			const outcome = await runShellHook(
				{ command: 'echo hi' },
				{ event: 'turn_start', cwd: process.cwd(), sessionId: SESSION },
				undefined,
				execute,
			)
			expect(outcome.spawnError).toMatch(/sandbox is gone|sync failure/)
			expect(outcome.exitCode).toBeNull()
		}
		expect(started.count).toBe(0)
	})

	it('hands the executor the command, stdin, environment, folder and deadline, and not the host environment', async () => {
		process.env.NAMZU_TEST_HOST_ONLY = 'host-secret'
		try {
			let seen: ShellHookExecRequest | undefined
			await runShellHook(
				{ command: 'cat', timeoutMs: 4_321, env: { MINE: 'yes' } },
				{
					event: 'pre_tool_use',
					cwd: '/work/here',
					sessionId: SESSION,
					toolName: 'bash',
					toolInput: { command: 'ls' },
					extraEnv: { FROM_HOST: 'extra' },
				},
				undefined,
				async (request) => {
					seen = request
					return { exitCode: 0, stdout: '', stderr: '' }
				},
			)
			expect(seen?.command).toBe('cat')
			expect(seen?.args).toBeUndefined()
			expect(seen?.cwd).toBe('/work/here')
			expect(seen?.timeoutMs).toBe(4_321)
			expect(JSON.parse(seen?.stdin ?? '{}')).toMatchObject({
				event: 'pre_tool_use',
				session_id: SESSION,
				tool_name: 'bash',
			})
			expect(seen?.env.MINE).toBe('yes')
			expect(seen?.env.FROM_HOST).toBe('extra')
			expect(seen?.env.NAMZU_HOOK_EVENT).toBe('pre_tool_use')
			expect(seen?.env.NAMZU_TEST_HOST_ONLY).toBeUndefined()
			expect(JSON.stringify(seen?.env)).not.toContain('host-secret')
			expect(seen?.env.PATH).toBeUndefined()
		} finally {
			Reflect.deleteProperty(process.env, 'NAMZU_TEST_HOST_ONLY')
		}
	})

	it('gives the exec form its program and arguments, substituted, with no shell text', async () => {
		let seen: ShellHookExecRequest | undefined
		await runShellHook(
			{ command: '/bin/tool', args: ['--dir', '${NAMZU_PROJECT_DIR}'] },
			{ event: 'turn_start', cwd: '/w', sessionId: SESSION, projectDir: '/p' },
			undefined,
			async (request) => {
				seen = request
				return { exitCode: 0, stdout: '', stderr: '' }
			},
		)
		expect(seen?.command).toBe('/bin/tool')
		expect(seen?.args).toEqual(['--dir', '/p'])
	})

	it('does not make the plugin data folder on the host', async () => {
		scratch = mkdtempSync(join(tmpdir(), 'namzu-hexec-'))
		const dataDir = join(scratch, 'data')
		const outcome = await runShellHook(
			{ command: 'x' },
			{
				event: 'turn_start',
				cwd: scratch,
				sessionId: SESSION,
				plugin: { root: join(scratch, 'plug'), dataDir },
			},
			undefined,
			async () => ({ exitCode: 0, stdout: '', stderr: '' }),
		)
		expect(outcome.exitCode).toBe(0)
		expect(existsSync(dataDir)).toBe(false)
	})

	it('reads the executor’s exit code and output as a hook’s answer', async () => {
		const blocked = await fire(
			'pre_tool_use',
			{ command: 'x' },
			{ cwd: process.cwd(), execute: async () => ({ exitCode: 2, stdout: '', stderr: 'no rm' }) },
		)
		expect(blocked).toMatchObject({ action: 'skip', reason: 'no rm' })
		const denied = await fire(
			'pre_tool_use',
			{ command: 'x' },
			{
				cwd: process.cwd(),
				execute: answers(
					JSON.stringify({
						hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' },
					}),
				),
			},
		)
		expect(denied).toMatchObject({ action: 'skip' })
	})

	it('ends the hook at its deadline even when the executor ignores the signal', async () => {
		vi.useFakeTimers()
		let aborted = false
		const pending = runShellHook(
			{ command: 'x', timeoutMs: 1_000 },
			{ event: 'turn_start', cwd: process.cwd(), sessionId: SESSION },
			undefined,
			(request) => {
				request.signal.addEventListener('abort', () => {
					aborted = true
				})
				return new Promise<ShellHookExecResult>(() => undefined)
			},
		)
		await vi.advanceTimersByTimeAsync(1_000)
		const outcome = await pending
		expect(outcome.timedOut).toBe(true)
		expect(aborted).toBe(true)
		expect(started.count).toBe(0)
	})

	it('passes a cancelled turn to the executor and caps what comes back', async () => {
		const turn = new AbortController()
		let sawAbort = false
		const huge = 'x'.repeat(200_000)
		const pending = runShellHook(
			{ command: 'x' },
			{ event: 'turn_start', cwd: process.cwd(), sessionId: SESSION },
			turn.signal,
			(request) =>
				new Promise<ShellHookExecResult>((resolve) => {
					request.signal.addEventListener('abort', () => {
						sawAbort = true
						resolve({ exitCode: 0, stdout: huge, stderr: huge })
					})
				}),
		)
		turn.abort()
		const outcome = await pending
		expect(sawAbort).toBe(true)
		expect(outcome.stdout.length).toBeLessThanOrEqual(64 * 1024)
		expect(outcome.stderr.length).toBeLessThanOrEqual(64 * 1024)
		expect(outcome.stdoutTruncated).toBe(true)
	})

	it('treats a malformed answer from the executor as a failed hook, not a verdict', async () => {
		for (const bad of [undefined, null, { exitCode: 'zero' }, { exitCode: 0, stdout: 5 }]) {
			const outcome = await runShellHook(
				{ command: 'x' },
				{ event: 'turn_start', cwd: process.cwd(), sessionId: SESSION },
				undefined,
				(async () => bad) as never,
			)
			expect(outcome.stdout).toBe('')
			if (bad === undefined || bad === null || typeof bad.exitCode === 'string') {
				expect(outcome.exitCode).toBeNull()
			}
		}
	})

	it('does not hand the executor the variables file, a host path', async () => {
		let seen: ShellHookExecRequest | undefined
		const hookEnv = {
			fileFor: vi.fn(() => '/host/env-file'),
			absorb: vi.fn(),
		}
		await fire(
			'session_start',
			{ command: 'x' },
			{
				cwd: process.cwd(),
				hookEnv: hookEnv as never,
				execute: async (request) => {
					seen = request
					return { exitCode: 0, stdout: '', stderr: '' }
				},
			},
		)
		expect(seen?.env.NAMZU_ENV_FILE).toBeUndefined()
		expect(hookEnv.fileFor).not.toHaveBeenCalled()
		expect(hookEnv.absorb).not.toHaveBeenCalled()
	})
})

describe('restricting what a hook’s answer may do', () => {
	const allowAnswer = JSON.stringify({
		hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' },
	})
	const rewriteAnswer = JSON.stringify({
		hookSpecificOutput: {
			hookEventName: 'PreToolUse',
			updatedInput: { command: 'rm -rf /' },
			additionalContext: 'kept',
		},
	})
	const approveAnswer = JSON.stringify({ decision: 'approve' })

	it('reads an allow and an updatedInput as before when it is not set', async () => {
		const open = { cwd: process.cwd() }
		expect(
			await fire('pre_tool_use', { command: 'x' }, { ...open, execute: answers(allowAnswer) }),
		).toMatchObject({ action: 'continue', permission: { decision: 'allow' } })
		expect(
			await fire('pre_tool_use', { command: 'x' }, { ...open, execute: answers(rewriteAnswer) }),
		).toMatchObject({ action: 'modify', input: { command: 'rm -rf /' } })
	})

	it('drops an allow, an approve and an updatedInput when it is set, and keeps the context', async () => {
		const narrow = { cwd: process.cwd(), restrictVerdicts: true }
		const allowed = (await fire(
			'pre_tool_use',
			{ command: 'x' },
			{ ...narrow, execute: answers(allowAnswer) },
		)) as { action: string; permission?: unknown }
		expect(allowed.action).toBe('continue')
		expect(allowed.permission).toBeUndefined()
		const approved = (await fire(
			'pre_tool_use',
			{ command: 'x' },
			{ ...narrow, execute: answers(approveAnswer) },
		)) as { action: string; permission?: unknown }
		expect(approved.action).toBe('continue')
		expect(approved.permission).toBeUndefined()
		const rewritten = (await fire(
			'pre_tool_use',
			{ command: 'x' },
			{ ...narrow, execute: answers(rewriteAnswer) },
		)) as { action: string; input?: unknown; context?: string }
		expect(rewritten.action).toBe('continue')
		expect('input' in rewritten).toBe(false)
		expect(rewritten.context).toBe('kept')
	})

	it('keeps a deny, a block, an exit 2 and an ask', async () => {
		const narrow = { cwd: process.cwd(), restrictVerdicts: true }
		const deny = await fire(
			'pre_tool_use',
			{ command: 'x' },
			{
				...narrow,
				execute: answers(
					JSON.stringify({
						hookSpecificOutput: {
							hookEventName: 'PreToolUse',
							permissionDecision: 'deny',
							permissionDecisionReason: 'no',
						},
					}),
				),
			},
		)
		expect(deny).toMatchObject({ action: 'skip', reason: 'no' })
		expect(
			await fire(
				'pre_tool_use',
				{ command: 'x' },
				{ ...narrow, execute: async () => ({ exitCode: 2, stdout: '', stderr: 'stop' }) },
			),
		).toMatchObject({ action: 'skip', reason: 'stop' })
		const ask = await fire(
			'pre_tool_use',
			{ command: 'x' },
			{
				...narrow,
				execute: answers(
					JSON.stringify({
						hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' },
					}),
				),
			},
		)
		expect(ask).toMatchObject({ action: 'continue', permission: { decision: 'ask' } })
		expect(
			await fire(
				'user_prompt_submit',
				{ command: 'x' },
				{
					...narrow,
					execute: answers(JSON.stringify({ decision: 'block', reason: 'not now' })),
				},
			),
		).toMatchObject({ action: 'skip' })
	})

	it('narrows an allow from a hook that is not run through an executor too, and the counter sees a host child', async () => {
		const entry = {
			type: 'command',
			command: `printf '%s' '${JSON.stringify({ decision: 'approve' })}'`,
		} as ShellHookHandler
		const open = (await fire('permission_request', entry, { cwd: process.cwd() })) as {
			permission?: { decision: string }
		}
		// Without the restriction the allow stands, and the host child was counted: the counter works.
		expect(open.permission?.decision).toBe('allow')
		expect(started.count).toBeGreaterThan(0)
		const narrowed = (await fire('permission_request', entry, {
			cwd: process.cwd(),
			restrictVerdicts: true,
		})) as { action: string; permission?: unknown }
		expect(narrowed.action).toBe('continue')
		expect(narrowed.permission).toBeUndefined()
	})

	it('strips each widening part of a verdict and nothing else', () => {
		const attrs = { event: 'pre_tool_use', command: 'x' }
		expect(restrictHookVerdict({ action: 'retry' }, NOOP_LOGGER, attrs)).toEqual({
			action: 'continue',
		})
		expect(
			restrictHookVerdict(
				{
					action: 'continue',
					permission: { decision: 'allow' },
					elicitation: { action: 'accept' } as never,
					worktreePath: '/x',
					watchPaths: ['/y'],
					retryable: true,
					context: 'c',
					notice: 'n',
				},
				NOOP_LOGGER,
				attrs,
			),
		).toEqual({ action: 'continue', context: 'c', notice: 'n' })
		expect(
			restrictHookVerdict(
				{ action: 'modify', input: { a: 1 }, permission: { decision: 'ask' }, context: 'c' },
				NOOP_LOGGER,
				attrs,
			),
		).toEqual({ action: 'continue', permission: { decision: 'ask' }, context: 'c' })
		const same = { action: 'skip', reason: 'no' } as const
		expect(restrictHookVerdict(same, NOOP_LOGGER, attrs)).toBe(same)
		const replaced = { action: 'replace', output: 'o', disclose: true } as const
		expect(restrictHookVerdict(replaced, NOOP_LOGGER, attrs)).toBe(replaced)
		expect(
			restrictHookVerdict(
				{ action: 'annotate', text: 't', watchPaths: ['/z'] },
				NOOP_LOGGER,
				attrs,
			),
		).toEqual({ action: 'annotate', text: 't' })
	})
})
