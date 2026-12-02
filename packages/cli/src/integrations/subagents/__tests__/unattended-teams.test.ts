import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	type ChatCompletionParams,
	FileTaskStore,
	type LLMProvider,
	MockLLMProvider,
	type MockTurn,
	SessionPaths,
	TeamStore,
	asTaskId,
	defineTool,
	getBuiltinTools,
	mcpJsonSchemaToZod,
	toolset,
} from '@namzu/sdk'
import { afterEach, expect, it } from 'vitest'

import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import type { PermissionMode } from '../../../permissions/mode.js'
import { makeResumeHandler } from '../../../tui/agent.js'
import { teamNameFor } from '../../teams/runner.js'
import { subagentParentFixture } from '../__fixtures__/parent.js'
import { SAVE_NOTICE, createSubagentRuntime } from '../runtime.js'
import { WORKTREE_OWNER_FILE } from '../worktree-driver.js'

// A run with nobody at it (exec, print mode, a scheduled job) can start teammates. Each one that writes
// files gets a checkout of its own from the repository's default branch; a teammate's ask for a yes is
// decided by the run's permission set; the run's budget, limits and save grace are the teammates' too.

const roots: string[] = []
afterEach(() => {
	for (const root of roots.splice(0)) removeTempDir(root)
})

function deferred<T = void>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((settle) => {
		resolve = settle
	})
	return { promise, resolve }
}

function git(cwd: string, ...args: string[]): string {
	return execFileSync(
		'git',
		[
			'-C',
			cwd,
			'-c',
			'user.name=Namzu Test',
			'-c',
			'user.email=namzu-test@example.invalid',
			...args,
		],
		{ encoding: 'utf8' },
	).trim()
}

/**
 * An `origin` whose default branch is `main`, and the lead's clone, which stands on a branch of its own
 * with a commit origin does not have: a worktree that started from the lead's HEAD would carry it.
 */
function repository() {
	const root = mkdtempSync(join(tmpdir(), 'namzu-unattended-teams-'))
	roots.push(root)
	const origin = join(root, 'origin.git')
	const seed = join(root, 'seed')
	const lead = join(root, 'lead')
	mkdirSync(origin)
	git(origin, 'init', '--quiet', '--bare', '--initial-branch=main')
	execFileSync('git', ['clone', '--quiet', origin, seed])
	writeFileSync(join(seed, 'base.txt'), 'base\n')
	git(seed, 'add', 'base.txt')
	git(seed, 'commit', '--quiet', '-m', 'base')
	git(seed, 'push', '--quiet', 'origin', 'HEAD:main')
	execFileSync('git', ['clone', '--quiet', origin, lead])
	git(lead, 'checkout', '--quiet', '-b', 'work')
	writeFileSync(join(lead, 'lead-only.txt'), 'only here\n')
	git(lead, 'add', 'lead-only.txt')
	git(lead, 'commit', '--quiet', '-m', 'lead work')
	return {
		root,
		lead,
		stateRoot: join(root, 'state'),
		mainCommit: git(origin, 'rev-parse', 'refs/heads/main'),
		leadHead: git(lead, 'rev-parse', 'HEAD'),
	}
}

const LOOKUP = '{"mode":"direct","time":"unspecified","termIds":[],"basis":[]}'

const tool = (
	name: string,
	properties: Record<string, unknown>,
	run: (input: Record<string, string>, cwd: string) => string | Promise<string>,
) =>
	defineTool({
		name,
		description: name,
		inputSchema: mcpJsonSchemaToZod({ type: 'object', properties, required: [] }),
		category: 'custom',
		permissions: [],
		readOnly: false,
		destructive: false,
		concurrencySafe: false,
		async execute(input, context) {
			return {
				success: true,
				output: await run(input as Record<string, string>, context.workingDirectory),
			}
		},
	})

/** Commits what the teammate wrote, in the folder it works in. */
const commitTool = tool('commit', { message: { type: 'string' } }, (input, cwd) => {
	git(cwd, 'add', '-A')
	git(cwd, 'commit', '--quiet', '-m', input.message ?? 'work')
	return 'committed'
})
/** Something the run's permission set has to decide: it writes `deployed.txt` where the teammate works. */
const deployTool = tool('deploy', {}, (_input, cwd) => {
	writeFileSync(join(cwd, 'deployed.txt'), 'yes')
	return 'deployed'
})

interface Teammates {
	mode?: PermissionMode
	tokenBudget?: number
	saveGraceMs?: number
	/** What a teammate whose brief holds `HOLD` waits for before its next step. */
	hold?: Promise<void>
	extraTools?: ReturnType<typeof tool>[]
	/** The run's answer to every ask, in place of the permission set (a set that holds its asks). */
	reviewAnswer?: ReturnType<typeof makeResumeHandler>
}

async function setup(options: Teammates = {}) {
	const repo = repository()
	const parent = await subagentParentFixture(repo.lead)
	const store = new TeamStore({ rootDir: join(repo.root, 'teams') })
	const tasks = new FileTaskStore({
		listId: teamNameFor(String(parent.scope.sessionId)),
		rootDir: join(repo.root, 'tasks'),
	})
	const requests: ChatCompletionParams[] = []
	const write = getBuiltinTools().find((t) => t.name === 'write')
	if (!write) throw new Error('write tool fixture is missing')
	const hold = tool('hold', {}, async () => {
		await options.hold
		return 'released'
	})

	const script = (params: ChatCompletionParams): MockTurn => {
		requests.push(params)
		if (requests.length > 80) return { text: 'script ran away' }
		const first = String(params.messages[0]?.content ?? '')
		if (first.includes('Resolve a conversation-history search query')) return { text: LOOKUP }
		const everything = JSON.stringify(params.messages)
		const results = params.messages.filter((m) => m.role === 'tool').length
		const userText = params.messages
			.filter((m) => m.role === 'user')
			.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
			.join('\n')
		const brief = /^Work ([A-Z]+)/m.exec(userText)?.[1]
		// The notice a run about to end gives its helpers: save, then stop.
		if (everything.includes(SAVE_NOTICE.slice(0, 40)) && brief === 'HOLD')
			return results < 2
				? { toolCalls: [{ id: 's1', name: 'commit', args: { message: 'saved before the stop' } }] }
				: { text: 'saved' }
		switch (brief) {
			case 'A':
			case 'B': {
				const file = brief === 'A' ? 'a.txt' : 'b.txt'
				if (results === 0)
					return { toolCalls: [{ id: 'w', name: 'write', args: { path: file, content: brief } }] }
				if (results === 1)
					return { toolCalls: [{ id: 'c', name: 'commit', args: { message: `work ${brief}` } }] }
				return { text: `${brief} done` }
			}
			case 'CLEAN':
				return {
					text: 'looked, changed nothing',
					usage: { promptTokens: 700, completionTokens: 50 },
				}
			case 'DIRTY':
				return results === 0
					? { toolCalls: [{ id: 'w', name: 'write', args: { path: 'dirty.txt', content: 'x' } }] }
					: { text: 'left a change' }
			case 'INTRUDE': {
				// The folders it must not be able to write, named in its own brief.
				const targets = [...userText.matchAll(/TARGET=(\S+)/g)].map((m) => m[1])
				const target = targets[results]
				return target
					? {
							toolCalls: [
								{ id: `i${results}`, name: 'write', args: { path: target, content: 'intruder' } },
							],
						}
					: { text: 'tried' }
			}
			case 'DEPLOY':
				return results === 0
					? { toolCalls: [{ id: 'd', name: 'deploy', args: {} }] }
					: { text: 'asked' }
			case 'HOLD':
				if (results === 0)
					return {
						toolCalls: [{ id: 'w', name: 'write', args: { path: 'wip.txt', content: 'w' } }],
					}
				return results === 1
					? { toolCalls: [{ id: 'h', name: 'hold', args: {} }] }
					: { text: 'held' }
			default:
				return { text: 'ready' }
		}
	}

	const runtime = await createSubagentRuntime({
		cwd: repo.lead,
		model: 'mock',
		resolveParent: parent.resolveParent,
		buildTools: () => [
			toolset('test', [write, commitTool, deployTool, hold, ...(options.extraTools ?? [])]),
		],
		worktreeStateRoot: repo.stateRoot,
		paths: new SessionPaths({ home: repo.stateRoot, slug: '-work-unattended-teams' }),
		unattendedTeams: true,
		...(options.saveGraceMs ? { saveGraceMs: options.saveGraceMs } : {}),
		...(options.tokenBudget !== undefined
			? {
					tokenBudget: options.tokenBudget,
					resolveLimits: () => ({ tokenBudget: options.tokenBudget ?? 0, timeoutMs: 0 }),
				}
			: {}),
		// The run's permission set: no prompt behind it, so a call that needs a yes is decided at once.
		resolveResumeHandler: () =>
			options.reviewAnswer ??
			makeResumeHandler({ all: false }, undefined, options.mode ?? 'auto', (name) =>
				['search_tools', 'task_update', 'task_create', 'commit', 'hold'].includes(name),
			),
		teams: {
			enabled: () => ({ enabled: true, source: 'setting' }),
			limits: () => ({ maxTeammates: 5, idleExitMinutes: 30, shutdownGraceSeconds: 20 }),
			store,
			taskStoreFor: () => tasks,
			setTimer: () => 0,
			clearTimer: () => {},
		},
		buildProvider: () => {
			const mock = new MockLLMProvider({
				nextTurn: (params) => script(params),
			})
			return {
				id: 'worker',
				name: 'Worker',
				chatStream: (params) => mock.chatStream(params),
			} satisfies LLMProvider
		},
	})
	const context = {
		sessionId: parent.scope.sessionId,
		turnId: parent.scope.turnId,
		workingDirectory: repo.lead,
		abortSignal: new AbortController().signal,
		env: {},
		log() {},
	} as never
	const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
	const spawn = (name: string, brief: string, extra: Record<string, unknown> = {}) =>
		runtime.agentTool.execute(
			{ description: `${name} works`, prompt: brief, name, workspace: 'worktree', ...extra },
			context,
		)
	/** Wait for a teammate's task to end and say where it worked. */
	const finish = async (result: { data?: unknown }) => {
		const { task_id } = result.data as { task_id: string }
		const done = await gateway.waitForTask(asTaskId(task_id))
		return { done, meta: done.workspace?.meta }
	}
	return {
		...repo,
		runtime,
		parent,
		gateway,
		requests,
		store,
		spawn,
		finish,
		team: teamNameFor(String(parent.scope.sessionId)),
		close: () => runtime.close(),
	}
}

it('starts two teammates in two worktrees from the default branch, each committing in its own', async () => {
	const t = await setup()
	try {
		const a = await t.spawn('alice', 'Work A', { branch: 'dev-a' })
		const b = await t.spawn('bob', 'Work B', { branch: 'dev-b' })
		expect(a.success, a.error).toBe(true)
		expect(b.success, b.error).toBe(true)
		const [ra, rb] = [await t.finish(a), await t.finish(b)]
		if (!ra.meta || !rb.meta) throw new Error('a teammate in a worktree has a workspace')
		expect(ra.meta.branch).toBe('namzu/dev-a')
		expect(rb.meta.branch).toBe('namzu/dev-b')
		expect(ra.meta.worktreePath).not.toBe(rb.meta.worktreePath)
		for (const meta of [ra.meta, rb.meta]) {
			// Origin's default branch, not the folder the lead stands in: the lead's own commit is absent.
			expect(git(meta.worktreePath, 'rev-parse', 'HEAD~1')).toBe(t.mainCommit)
			expect(existsSync(join(meta.worktreePath, 'lead-only.txt'))).toBe(false)
			expect(existsSync(join(meta.worktreePath, 'base.txt'))).toBe(true)
		}
		expect(git(ra.meta.worktreePath, 'show', 'HEAD:a.txt')).toBe('A')
		expect(git(rb.meta.worktreePath, 'show', 'HEAD:b.txt')).toBe('B')
		expect(existsSync(join(ra.meta.worktreePath, 'b.txt'))).toBe(false)
		expect(existsSync(join(rb.meta.worktreePath, 'a.txt'))).toBe(false)
		expect(existsSync(join(t.lead, 'a.txt'))).toBe(false)
		expect(existsSync(join(t.lead, 'b.txt'))).toBe(false)
		expect(git(t.lead, 'rev-parse', 'HEAD')).toBe(t.leadHead)
		// Who made each checkout is written beside it, in Git's own folder for the worktree.
		const gitDir = git(ra.meta.worktreePath, 'rev-parse', '--absolute-git-dir')
		const owner = JSON.parse(readFileSync(join(gitDir, WORKTREE_OWNER_FILE), 'utf8')) as Record<
			string,
			unknown
		>
		expect(owner).toMatchObject({
			kind: 'teammate',
			name: 'alice',
			team: t.team,
			branch: 'namzu/dev-a',
			base: t.mainCommit,
		})
		expect(existsSync(join(ra.meta.worktreePath, WORKTREE_OWNER_FILE))).toBe(false)
		expect(git(ra.meta.worktreePath, 'status', '--porcelain')).toBe('')
		// One piece of work: the member left the team, so its name is free for the next one.
		expect(t.store.readTeam(t.team)?.members.map((m) => m.name) ?? []).toEqual([])
	} finally {
		await t.close()
	}
})

it('starts from the ref a spawn names, and refuses one that is not a commit', async () => {
	const t = await setup()
	try {
		const named = await t.spawn('carol', 'Work CLEAN', { base_ref: 'work' })
		expect(named.success, named.error).toBe(true)
		const bad = await t.spawn('dave', 'Work CLEAN', { base_ref: 'no-such-ref' }).then(
			(r) => r,
			(e: unknown) => ({ success: false, error: String(e) }),
		)
		expect(bad.success).toBe(false)
		expect(JSON.stringify(bad)).toContain('is not a branch, tag or commit')
		const dashed = await t.spawn('erin', 'Work CLEAN', { base_ref: '--no-checkout' }).then(
			(r) => r,
			(e: unknown) => ({ success: false, error: String(e) }),
		)
		expect(JSON.stringify(dashed)).toContain('is not a branch, tag or commit')
		const name = await t.spawn('fred', 'Work CLEAN', { branch: 'Bad/Name' }).then(
			(r) => r,
			(e: unknown) => ({ success: false, error: String(e) }),
		)
		expect(JSON.stringify(name)).toContain('lowercase letters, digits or hyphens')
		const loose = await t.runtime.agentTool
			.execute({ description: 'x', prompt: 'Work CLEAN', name: 'gina', branch: 'x' }, {
				sessionId: 's',
				turnId: t.parent.scope.turnId,
				abortSignal: new AbortController().signal,
			} as never)
			.then(
				(r) => r,
				(e: unknown) => ({ success: false, error: String(e) }),
			)
		expect((loose as { error?: string }).error).toContain('go with workspace "worktree"')
	} finally {
		await t.close()
	}
})

it('keeps a worktree that has a change and removes one that has none', async () => {
	const t = await setup()
	try {
		const clean = await t.finish(await t.spawn('clean', 'Work CLEAN', { branch: 'clean-one' }))
		const dirty = await t.finish(await t.spawn('dirty', 'Work DIRTY', { branch: 'dirty-one' }))
		if (!clean.meta || !dirty.meta) throw new Error('a teammate in a worktree has a workspace')
		expect(existsSync(clean.meta.worktreePath)).toBe(false)
		expect(git(t.lead, 'branch', '--list', 'namzu/clean-one')).toBe('')
		expect(existsSync(dirty.meta.worktreePath)).toBe(true)
		expect(existsSync(join(dirty.meta.worktreePath, 'dirty.txt'))).toBe(true)
		expect(git(t.lead, 'branch', '--list', 'namzu/dirty-one')).toContain('namzu/dirty-one')
		// The lead is told where it is: path and branch on a kept one, and that it went on a clean one.
		expect(dirty.meta.branch).toBe('namzu/dirty-one')
	} finally {
		await t.close()
	}
})

it('refuses a branch name that is already in use, and starts nothing', async () => {
	const t = await setup()
	try {
		await t.finish(await t.spawn('one', 'Work A', { branch: 'same' }))
		const again = await t.spawn('two', 'Work B', { branch: 'same' }).then(
			(r) => r,
			(e: unknown) => ({ success: false, error: String(e) }),
		)
		expect(again.success).toBe(false)
		expect(t.store.readTeam(t.team)?.members.map((m) => m.name) ?? []).not.toContain('two')
	} finally {
		await t.close()
	}
})

it('cannot write the other teammate’s worktree or the lead’s folder', async () => {
	// The test folders sit in the system temporary directory, which every turn may reach by design; the
	// guard that makes it a root is switched off so the folders stand where a real run's would.
	const before = process.env.NAMZU_GUARD_TEMP_DIR
	process.env.NAMZU_GUARD_TEMP_DIR = '1'
	const t = await setup()
	try {
		const bob = await t.finish(await t.spawn('bob', 'Work B', { branch: 'dev-b' }))
		if (!bob.meta) throw new Error('a teammate in a worktree has a workspace')
		const intruder = join(t.lead, 'intruder.txt')
		const sibling = join(bob.meta.worktreePath, 'intruder.txt')
		const result = await t.spawn('mallory', `Work INTRUDE TARGET=${intruder} TARGET=${sibling}`, {
			branch: 'dev-m',
		})
		expect(result.success, result.error).toBe(true)
		const mallory = await t.finish(result)
		expect(existsSync(intruder)).toBe(false)
		expect(existsSync(sibling)).toBe(false)
		// Its own folder is the only place a path resolves to: a relative write lands there.
		if (!mallory.meta) throw new Error('a teammate in a worktree has a workspace')
		expect(git(t.lead, 'status', '--porcelain')).toBe('')
		const refused = t.requests
			.flatMap((r) => r.messages)
			.filter((m) => m.role === 'tool')
			.map((m) => String(m.content))
			.join('\n')
		expect(refused).toMatch(/escapes the working directory|outside/i)
	} finally {
		if (before === undefined) Reflect.deleteProperty(process.env, 'NAMZU_GUARD_TEMP_DIR')
		else process.env.NAMZU_GUARD_TEMP_DIR = before
		await t.close()
	}
})

it('decides a teammate’s ask by the permission set: refused under strict, allowed under auto', async () => {
	const strict = await setup({ mode: 'strict' })
	try {
		const ended = await strict.finish(
			await strict.spawn('ops', 'Work DEPLOY', { branch: 'ops-one' }),
		)
		// Nobody was asked and nothing waited: the ask was answered at once, with a no.
		expect(ended.done.state).toBe('completed')
		if (ended.meta) expect(existsSync(join(ended.meta.worktreePath, 'deployed.txt'))).toBe(false)
		expect(
			strict.requests
				.flatMap((r) => r.messages)
				.some((m) => m.role === 'tool' && /deployed/.test(String(m.content))),
		).toBe(false)
	} finally {
		await strict.close()
	}
	const auto = await setup({ mode: 'auto' })
	try {
		const ended = await auto.finish(await auto.spawn('ops', 'Work DEPLOY', { branch: 'ops-one' }))
		expect(ended.done.state).toBe('completed')
		if (!ended.meta) throw new Error('the change keeps its worktree')
		expect(existsSync(join(ended.meta.worktreePath, 'deployed.txt'))).toBe(true)
	} finally {
		await auto.close()
	}
})

it('gives a teammate of an unattended run no plan to send, and says nobody is there', async () => {
	const t = await setup()
	try {
		await t.finish(await t.spawn('quiet', 'Work CLEAN', { branch: 'quiet-one' }))
		const mine = t.requests.filter((r) =>
			JSON.stringify(r.messages).includes('teammate in the team'),
		)
		expect(mine.length).toBeGreaterThan(0)
		const names = mine.flatMap((r) => (r.tools ?? []).map((tl) => tl.function.name))
		expect(names).toContain('send_message')
		expect(names).not.toContain('exit_plan_mode')
		expect(JSON.stringify(mine[0]?.messages)).toContain('Nobody is at this run')
	} finally {
		await t.close()
	}
})

it('counts a teammate’s spend in the run’s budget, and refuses a share larger than what is left', async () => {
	const t = await setup({ tokenBudget: 10_000 })
	try {
		const tooMuch = await t.spawn('big', 'Work CLEAN', { token_budget: 50_000 }).then(
			(r) => r,
			(e: unknown) => ({ success: false, error: String(e) }),
		)
		expect(tooMuch.success).toBe(false)
		expect(JSON.stringify(tooMuch)).toContain('This helper cannot get 50000 tokens')
		const before = t.gateway.budget?.remaining ?? 0
		await t.finish(await t.spawn('small', 'Work CLEAN', { token_budget: 5_000 }))
		expect(t.gateway.budget?.remaining ?? 0).toBeLessThan(before)
	} finally {
		await t.close()
	}
})

it('tells a working teammate to save when the run ends, and waits for it within the grace', async () => {
	const release = deferred()
	const t = await setup({ saveGraceMs: 30_000, hold: release.promise })
	try {
		const started = await t.spawn('slow', 'Work HOLD', { branch: 'slow-one' })
		expect(started.success, started.error).toBe(true)
		// The notice is queued before the teammate's step returns, so it reads it at its next round.
		const gateway = t.gateway as unknown as { notifyRunning: (m: string) => Promise<void> }
		const original = gateway.notifyRunning.bind(gateway)
		const queued = deferred()
		gateway.notifyRunning = async (message) => {
			await original(message)
			queued.resolve()
		}
		const ending = t.runtime.releaseTurn(t.parent.scope.turnId)
		await queued.promise
		release.resolve()
		await ending
		const saved = t.requests
			.flatMap((r) => r.messages)
			.some((m) => String(m.content).includes(SAVE_NOTICE.slice(0, 40)))
		expect(saved).toBe(true)
		const { task_id } = started.data as { task_id: string }
		const meta = t.gateway.getTask(asTaskId(task_id))?.workspace?.meta
		if (!meta) throw new Error('a teammate in a worktree has a workspace')
		expect(git(meta.worktreePath, 'log', '-1', '--format=%s')).toBe('saved before the stop')
	} finally {
		release.resolve()
		await t.close()
	}
})

it('turns a held ask into a refusal for the teammate, and keeps nothing parked', async () => {
	const t = await setup({
		reviewAnswer: async () => ({ action: 'pause', reason: 'held for a person' }),
	})
	try {
		const ended = await t.finish(await t.spawn('ops', 'Work DEPLOY', { branch: 'ops-held' }))
		// The teammate was told no and carried on; it did not end in a paused turn that drops its checkout.
		expect(ended.done.state).toBe('completed')
		const toldNo = t.requests
			.flatMap((r) => r.messages)
			.some((m) => m.role === 'tool' && /cannot be approved in this run/.test(String(m.content)))
		expect(toldNo).toBe(true)
		if (ended.meta) expect(existsSync(join(ended.meta.worktreePath, 'deployed.txt'))).toBe(false)
	} finally {
		await t.close()
	}
})

it('starts a teammate from the copy of the default branch fetched last time, never contacting origin', async () => {
	const t = await setup()
	try {
		// Origin moves on after the lead's last fetch; an unattended run must not go and get it.
		const other = join(t.root, 'later')
		execFileSync('git', ['clone', '--quiet', join(t.root, 'origin.git'), other])
		writeFileSync(join(other, 'later.txt'), 'later\n')
		git(other, 'add', 'later.txt')
		git(
			other,
			'-c',
			'user.name=t',
			'-c',
			'user.email=t@example.com',
			'commit',
			'--quiet',
			'-m',
			'later',
		)
		git(other, 'push', '--quiet', 'origin', 'HEAD:main')
		const ended = await t.finish(await t.spawn('alice', 'Work A', { branch: 'dev-offline' }))
		if (!ended.meta) throw new Error('a teammate in a worktree has a workspace')
		expect(git(ended.meta.worktreePath, 'rev-parse', 'HEAD~1')).toBe(t.mainCommit)
		expect(existsSync(join(ended.meta.worktreePath, 'later.txt'))).toBe(false)
	} finally {
		await t.close()
	}
})
