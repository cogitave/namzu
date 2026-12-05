import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	type ChatCompletionParams,
	type LLMProvider,
	LocalTaskScheduler,
	MockLLMProvider,
	SessionPaths,
	type ToolContext,
	type Toolset,
	TurnCancelled,
	getBuiltinTools,
	toolset,
} from '@namzu/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import { subagentParentFixture } from '../__fixtures__/parent.js'
import { childTurnRecords } from '../__fixtures__/session-logs.js'
import { hardStopReason, resetHardStopForTests } from '../hard-stop.js'
import { SAVE_NOTICE, createSubagentRuntime } from '../runtime.js'

/**
 * A helper's own limits, and the save grace a helper gets before it is cancelled.
 *
 * Nothing here races the clock. A limit is checked against numbers the test sets; the grace is
 * driven by fake timers advanced by hand, or ends because the helper finished, an event the test
 * waits for. A test that is wrong hangs and fails on Vitest's own timeout.
 */

function deferred<T = void>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((settle) => {
		resolve = settle
	})
	return { promise, resolve }
}

const workdirs: string[] = []
afterEach(() => {
	resetHardStopForTests()
	vi.useRealTimers()
	vi.restoreAllMocks()
	for (const cwd of workdirs.splice(0)) removeTempDir(cwd)
})

function scratch(): string {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-child-limits-'))
	workdirs.push(cwd)
	return cwd
}

type Parent = Awaited<ReturnType<typeof subagentParentFixture>>

function toolContext(parent: Parent, cwd: string, signal?: AbortSignal): ToolContext {
	return {
		sessionId: parent.scope.sessionId,
		turnId: parent.scope.turnId,
		workingDirectory: cwd,
		abortSignal: signal ?? new AbortController().signal,
		env: {},
		log() {},
	} as unknown as ToolContext
}

async function agentCall(
	runtime: Awaited<ReturnType<typeof createSubagentRuntime>>,
	parent: Parent,
	cwd: string,
	input: Record<string, unknown>,
	signal?: AbortSignal,
) {
	return runtime.agentTool.execute(
		{ description: 'helper', prompt: 'do the work', ...input },
		toolContext(parent, cwd, signal),
	)
}

describe('a helper can be given its own limits, never more than its parent has left', () => {
	async function limited(turn: {
		tokenBudget?: number
		timeoutMs?: number
		turnStartedAt?: number
	}) {
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const stateRoot = join(cwd, 'state')
		const provider = new MockLLMProvider({
			turns: [{ text: 'done', usage: { promptTokens: 700, completionTokens: 50 } }],
		})
		const runtime = await createSubagentRuntime({
			cwd,
			model: 'mock',
			tokenBudget: turn.tokenBudget ?? 0,
			...(turn.timeoutMs !== undefined ? { timeoutMs: turn.timeoutMs } : {}),
			...(turn.turnStartedAt !== undefined
				? { resolveTurnStartedAt: () => turn.turnStartedAt }
				: {}),
			resolveLimits: () => ({
				tokenBudget: turn.tokenBudget ?? 0,
				timeoutMs: turn.timeoutMs ?? 0,
			}),
			resolveParent: parent.resolveParent,
			paths: new SessionPaths({ home: stateRoot, slug: '-work-child-limits' }),
			buildProvider: () => provider,
			buildTools: () => [],
		})
		const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
		return { cwd, parent, runtime, gateway, provider, stateRoot }
	}

	it('refuses a token limit above what the parent has left, in one sentence, and starts nothing', async () => {
		const t = await limited({ tokenBudget: 10_000 })
		try {
			const outcome = await agentCall(t.runtime, t.parent, t.cwd, { token_budget: 50_000 }).then(
				(result) => result,
				(error: unknown) => ({ success: false, error: String(error) }),
			)
			expect(outcome.success).toBe(false)
			expect(JSON.stringify(outcome)).toContain(
				'This helper cannot get 50000 tokens: you have 10000 left.',
			)
			expect(t.provider.requests).toHaveLength(0)
			expect(t.gateway.listTasks()).toHaveLength(0)
		} finally {
			await t.runtime.close()
		}
	})

	it('hands the child the limits it asked for, and its spend counts in the parent record', async () => {
		const t = await limited({ tokenBudget: 100_000, timeoutMs: 600_000 })
		try {
			const before = t.gateway.budget?.remaining ?? 0
			const result = await agentCall(t.runtime, t.parent, t.cwd, {
				token_budget: 5_000,
				timeout_ms: 90_000,
			})
			expect(result.success).toBe(true)
			const [child] = await childTurnRecords(t.stateRoot)
			expect(child?.started?.config).toMatchObject({ tokenBudget: 5_000, timeoutMs: 90_000 })
			// What the child spent is taken from the parent's ledger, not from nowhere.
			const after = t.gateway.budget?.remaining ?? 0
			expect(after).toBeLessThan(before)
			expect(before - after).toBeLessThanOrEqual(5_000)
		} finally {
			await t.runtime.close()
		}
	})

	it('refuses a time limit longer than the parent turn has left, and accepts one that fits', async () => {
		const now = vi.spyOn(Date, 'now')
		const started = 1_000_000
		now.mockReturnValue(started)
		const t = await limited({ timeoutMs: 10_000 })
		try {
			now.mockReturnValue(started + 9_000)
			const refused = await agentCall(t.runtime, t.parent, t.cwd, { timeout_ms: 5_000 }).then(
				(result) => result,
				(error: unknown) => ({ success: false, error: String(error) }),
			)
			expect(refused.success).toBe(false)
			expect(JSON.stringify(refused)).toContain(
				'This helper cannot run for 5000 ms: your turn has 1000 ms left.',
			)
			expect(t.gateway.listTasks()).toHaveLength(0)

			const fits = await agentCall(t.runtime, t.parent, t.cwd, { timeout_ms: 800 })
			expect(fits.success).toBe(true)
			const [child] = await childTurnRecords(t.stateRoot)
			expect(child?.started?.config).toMatchObject({ timeoutMs: 800 })
		} finally {
			await t.runtime.close()
		}
	})

	it('refuses a limit the turn no longer has when its first helper starts late', async () => {
		const now = vi.spyOn(Date, 'now')
		const turnStart = 1_000_000
		now.mockReturnValue(turnStart + 50_000)
		const t = await limited({ timeoutMs: 60_000, turnStartedAt: turnStart })
		try {
			const refused = await agentCall(t.runtime, t.parent, t.cwd, { timeout_ms: 30_000 }).then(
				(result) => result,
				(error: unknown) => ({ success: false, error: String(error) }),
			)
			expect(refused.success).toBe(false)
			expect(JSON.stringify(refused)).toContain(
				'This helper cannot run for 30000 ms: your turn has 10000 ms left.',
			)
			expect(t.gateway.listTasks()).toHaveLength(0)
		} finally {
			await t.runtime.close()
		}
	})
})

describe('helpers still working when the turn closes are told to save, then cancelled after a grace', () => {
	const GRACE_MS = 30_000

	/** A child held on its first model call until `hold` resolves; later calls follow `script`. */
	function heldChild(options: { script: MockLLMProvider; abortable?: boolean }) {
		const requests: ChatCompletionParams[] = []
		const started = deferred()
		const hold = deferred()
		let aborted: AbortSignal | undefined
		const provider: LLMProvider = {
			id: 'held-child',
			name: 'Held child',
			chatStream(params: ChatCompletionParams) {
				requests.push(params)
				const first = requests.length === 1
				if (first) {
					started.resolve()
					aborted = params.signal as AbortSignal
				}
				return (async function* () {
					if (first) {
						await new Promise<void>((resolve, reject) => {
							hold.promise.then(resolve)
							if (options.abortable) {
								params.signal?.addEventListener('abort', () => reject(params.signal?.reason), {
									once: true,
								})
							}
						})
					}
					yield* options.script.chatStream(params)
				})()
			},
		}
		return { provider, requests, started, hold, signal: () => aborted }
	}

	/** Resolves when the save notice has reached a child. */
	function watchNotice() {
		const noticed = deferred()
		const original = LocalTaskScheduler.prototype.continueTask
		const spy = vi
			.spyOn(LocalTaskScheduler.prototype, 'continueTask')
			.mockImplementation(async function (this: LocalTaskScheduler, id, message) {
				await original.call(this, id, message)
				if (message === SAVE_NOTICE) noticed.resolve()
			})
		return { noticed, spy }
	}

	async function runtimeWith(
		cwd: string,
		parent: Parent,
		provider: LLMProvider,
		extra: { saveGraceMs?: number; tools?: readonly Toolset[] } = {},
	) {
		return createSubagentRuntime({
			cwd,
			model: 'mock',
			tokenBudget: 1_000_000,
			...(extra.saveGraceMs !== undefined ? { saveGraceMs: extra.saveGraceMs } : {}),
			resolveParent: parent.resolveParent,
			resolveResumeHandler: () => async () => ({ action: 'continue' }),
			buildProvider: () => provider,
			buildTools: () => extra.tools ?? writeTool(),
		})
	}

	function writeTool(): readonly Toolset[] {
		const write = getBuiltinTools().find((tool) => tool.name === 'write')
		if (!write) throw new Error('write tool fixture is missing')
		return [toolset('test', [write])]
	}

	it('tells the child to save, and keeps what it writes in the grace', async () => {
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const script = new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'w1', name: 'write', args: { path: 'wip.txt', content: 'one' } }] },
				{ toolCalls: [{ id: 'w2', name: 'write', args: { path: 'saved.txt', content: 'kept' } }] },
				{ text: 'saved what I had' },
			],
		})
		const child = heldChild({ script })
		const runtime = await runtimeWith(cwd, parent, child.provider, { saveGraceMs: GRACE_MS })
		const { noticed } = watchNotice()
		try {
			const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
			await agentCall(runtime, parent, cwd, { run_in_background: true })
			await child.started.promise

			const released = runtime.releaseTurn(parent.scope.turnId)
			await noticed.promise
			// Told, and still running: the cancel waits for the grace.
			expect(gateway.listTasks()[0]?.state).toBe('running')
			expect(child.signal()?.aborted).toBe(false)

			child.hold.resolve()
			// Resolves because the child finished, not because the grace ran out.
			await released
			expect(gateway.listTasks()[0]?.state).toBe('completed')
			expect(child.signal()?.aborted).toBe(false)
			expect(existsSync(join(cwd, 'saved.txt'))).toBe(true)
			expect(readFileSync(join(cwd, 'saved.txt'), 'utf8')).toBe('kept')
			// The notice is what the child read before its next model call.
			expect(JSON.stringify(child.requests[1]?.messages)).toContain('Save your work now')
		} finally {
			child.hold.resolve()
			await runtime.close()
		}
	})

	it('cancels a child that is still working once the grace has run out, and not before', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const child = heldChild({
			script: new MockLLMProvider({ turns: [{ text: 'late' }] }),
			abortable: true,
		})
		const runtime = await runtimeWith(cwd, parent, child.provider, { saveGraceMs: GRACE_MS })
		const { noticed } = watchNotice()
		try {
			const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
			await agentCall(runtime, parent, cwd, { run_in_background: true })
			await child.started.promise

			let settled = false
			const released = runtime.releaseTurn(parent.scope.turnId).then(() => {
				settled = true
			})
			await noticed.promise
			await vi.advanceTimersByTimeAsync(GRACE_MS - 1)
			expect(settled).toBe(false)
			expect(child.signal()?.aborted).toBe(false)
			expect(gateway.listTasks()[0]?.state).toBe('running')

			await vi.advanceTimersByTimeAsync(1)
			await released
			expect(child.signal()?.aborted).toBe(true)
			expect(gateway.listTasks()[0]?.state).toBe('canceled')
		} finally {
			child.hold.resolve()
			await runtime.close()
		}
	})

	it('stops at once, with no notice, when no grace is set', async () => {
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const child = heldChild({
			script: new MockLLMProvider({ turns: [{ text: 'late' }] }),
			abortable: true,
		})
		const runtime = await runtimeWith(cwd, parent, child.provider)
		const { spy } = watchNotice()
		try {
			const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
			await agentCall(runtime, parent, cwd, { run_in_background: true })
			await child.started.promise
			await runtime.releaseTurn(parent.scope.turnId)
			expect(spy).not.toHaveBeenCalled()
			expect(child.signal()?.aborted).toBe(true)
			expect(gateway.listTasks()[0]?.state).toBe('canceled')
		} finally {
			child.hold.resolve()
			await runtime.close()
		}
	})

	it('cancels a blocking call at once when the abort is a hard stop', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const child = heldChild({
			script: new MockLLMProvider({ turns: [{ text: 'late' }] }),
			abortable: true,
		})
		const runtime = await runtimeWith(cwd, parent, child.provider, { saveGraceMs: GRACE_MS })
		try {
			const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
			const turnSignal = new AbortController()
			const call = agentCall(runtime, parent, cwd, {}, turnSignal.signal)
			const ended = call.then(
				() => 'ended',
				() => 'ended',
			)
			await child.started.promise

			turnSignal.abort(hardStopReason())
			// No timer is advanced: the grace is not waited for.
			expect(await ended).toBe('ended')
			expect(child.signal()?.aborted).toBe(true)
			expect(gateway.listTasks()[0]?.state).toBe('canceled')
		} finally {
			child.hold.resolve()
			await runtime.close()
		}
	})

	it('also holds back the cancel of a blocking call whose turn was aborted', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		const cwd = scratch()
		const parent = await subagentParentFixture(cwd)
		const child = heldChild({
			script: new MockLLMProvider({ turns: [{ text: 'late' }] }),
			abortable: true,
		})
		const runtime = await runtimeWith(cwd, parent, child.provider, { saveGraceMs: GRACE_MS })
		const { noticed } = watchNotice()
		try {
			const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
			const turnSignal = new AbortController()
			const call = agentCall(runtime, parent, cwd, {}, turnSignal.signal)
			// Cancelled, the call comes back with the child's outcome, or fails: either ends it.
			const ended = call.then(
				() => 'ended',
				() => 'ended',
			)
			await child.started.promise

			turnSignal.abort(new TurnCancelled('user'))
			await noticed.promise
			await vi.advanceTimersByTimeAsync(GRACE_MS - 1)
			expect(child.signal()?.aborted).toBe(false)
			expect(gateway.listTasks()[0]?.state).toBe('running')

			await vi.advanceTimersByTimeAsync(1)
			expect(await ended).toBe('ended')
			expect(child.signal()?.aborted).toBe(true)
			expect(gateway.listTasks()[0]?.state).toBe('canceled')
		} finally {
			child.hold.resolve()
			await runtime.close()
		}
	})

	it.skipIf(process.platform === 'win32')(
		'leaves no process behind: a command the child started is gone after the cancel',
		async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const cwd = scratch()
			const parent = await subagentParentFixture(cwd)
			const bash = getBuiltinTools().find((tool) => tool.name === 'bash')
			if (!bash) throw new Error('bash tool fixture is missing')
			const script = new MockLLMProvider({
				turns: [
					{
						toolCalls: [
							{
								id: 'b1',
								name: 'bash',
								// A grandchild of the child: the shell's own background process.
								args: { command: 'sleep 600 & echo $! > grandchild.pid; wait' },
							},
						],
					},
					{ text: 'unreachable' },
				],
			})
			const requests: ChatCompletionParams[] = []
			const provider: LLMProvider = {
				id: 'shell-child',
				name: 'Shell child',
				chatStream(params) {
					requests.push(params)
					return script.chatStream(params)
				},
			}
			const runtime = await runtimeWith(cwd, parent, provider, {
				saveGraceMs: GRACE_MS,
				tools: [toolset('test', [bash])],
			})
			const { noticed } = watchNotice()
			// An event-driven wait with no deadline: the file appears when the shell has started
			// its process, and a run where it never does fails on Vitest's own timeout.
			const untilTrue = async (predicate: () => boolean) => {
				while (!predicate()) await new Promise<void>((resolve) => setImmediate(resolve))
			}
			const alive = (pid: number): boolean => {
				try {
					process.kill(pid, 0)
					return true
				} catch {
					return false
				}
			}
			let pid = 0
			try {
				const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
				await agentCall(runtime, parent, cwd, { run_in_background: true })
				const pidFile = join(cwd, 'grandchild.pid')
				await untilTrue(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
				pid = Number(readFileSync(pidFile, 'utf8').trim())
				expect(alive(pid)).toBe(true)

				const released = runtime.releaseTurn(parent.scope.turnId)
				await noticed.promise
				// Inside the grace the command is untouched.
				expect(alive(pid)).toBe(true)
				await vi.advanceTimersByTimeAsync(GRACE_MS)
				await released
				expect(gateway.listTasks()[0]?.state).toBe('canceled')
				await untilTrue(() => !alive(pid))
				expect(alive(pid)).toBe(false)
			} finally {
				if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL')
				await runtime.close()
			}
		},
	)

	it.skipIf(process.platform === 'win32')(
		'a hard stop cancels a background child at once on release: no notice, no grace, its command is gone',
		async () => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
			const cwd = scratch()
			const parent = await subagentParentFixture(cwd)
			const bash = getBuiltinTools().find((tool) => tool.name === 'bash')
			if (!bash) throw new Error('bash tool fixture is missing')
			const script = new MockLLMProvider({
				turns: [
					{
						toolCalls: [
							{
								id: 'b1',
								name: 'bash',
								// A grandchild of the child: the shell's own background process.
								args: { command: 'sleep 600 & echo $! > grandchild.pid; wait' },
							},
						],
					},
					{ text: 'unreachable' },
				],
			})
			const requests: ChatCompletionParams[] = []
			const provider: LLMProvider = {
				id: 'shell-child',
				name: 'Shell child',
				chatStream(params) {
					requests.push(params)
					return script.chatStream(params)
				},
			}
			const runtime = await runtimeWith(cwd, parent, provider, {
				saveGraceMs: GRACE_MS,
				tools: [toolset('test', [bash])],
			})
			const { noticed } = watchNotice()
			void noticed
			// An event-driven wait with no deadline: the file appears when the shell has started
			// its process, and a run where it never does fails on Vitest's own timeout.
			const untilTrue = async (predicate: () => boolean) => {
				while (!predicate()) await new Promise<void>((resolve) => setImmediate(resolve))
			}
			const alive = (pid: number): boolean => {
				try {
					process.kill(pid, 0)
					return true
				} catch {
					return false
				}
			}
			let pid = 0
			try {
				const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
				await agentCall(runtime, parent, cwd, { run_in_background: true })
				const pidFile = join(cwd, 'grandchild.pid')
				await untilTrue(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '')
				pid = Number(readFileSync(pidFile, 'utf8').trim())
				expect(alive(pid)).toBe(true)

				// The watchdog's abort: raised, then the turn is released. No timer is advanced, so a
				// release that waited for the grace would never come back.
				hardStopReason()
				await runtime.releaseTurn(parent.scope.turnId)
				expect(gateway.listTasks()[0]?.state).toBe('canceled')
				await untilTrue(() => !alive(pid))
				expect(alive(pid)).toBe(false)
			} finally {
				if (pid > 1 && alive(pid)) process.kill(pid, 'SIGKILL')
				await runtime.close()
			}
		},
	)
})
