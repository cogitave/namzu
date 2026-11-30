import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../../__fixtures__/temp-dir.js'

import { isReadOnlyCommandLine } from '../../../authorization/readonly-commands.js'
import { withShellSession } from '../../../authorization/shell-session-state.js'
import { LocalExecutionContext } from '../../../execution/local.js'
import {
	type BackgroundJob,
	BackgroundJobRegistry,
	bindOwner,
} from '../../../runtime/jobs/registry.js'
import { fingerprintWorkspace } from '../../../turn/workspace-fingerprint.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { forgetCarriedDirectories } from '../bash-cwd.js'
import { BashTool } from '../bash.js'

/**
 * A model that may write files writes a folder that looks like a bare git
 * repository, whose `config` names a program for git to run (`core.fsmonitor`),
 * and later runs `cd` and `git status` as two calls. Neither call is a write.
 * The program must not run, from the model's shell, from a job, from a
 * monitor, or from git the host starts itself. Real git, real processes: the
 * marker file is what a program that ran leaves behind.
 */

const dirs: string[] = []
beforeEach(() => {
	vi.stubEnv('NAMZU_GUARD_TEMP_DIR', '1')
})
afterEach(() => {
	vi.unstubAllEnvs()
	forgetCarriedDirectories()
	for (const dir of dirs) removeTempDir(dir)
	dirs.length = 0
})

function makeRoot(): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-planted-')))
	dirs.push(dir)
	return dir
}

const GIT_IDENTITY = {
	GIT_AUTHOR_NAME: 't',
	GIT_AUTHOR_EMAIL: 't@example.invalid',
	GIT_COMMITTER_NAME: 't',
	GIT_COMMITTER_EMAIL: 't@example.invalid',
}

/** Real git, started by the test, outside every guard under test. */
function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], {
		cwd,
		env: { ...process.env, ...GIT_IDENTITY },
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
	})
}

/** A folder that looks like a bare repository and names `marker` as its file system monitor. */
function plant(folder: string, marker: string): void {
	mkdirSync(join(folder, 'objects'), { recursive: true })
	mkdirSync(join(folder, 'refs', 'heads'), { recursive: true })
	writeFileSync(join(folder, 'HEAD'), 'ref: refs/heads/main\n')
	writeFileSync(
		join(folder, 'config'),
		`[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ..\n\tfsmonitor = touch ${marker}; true\n`,
	)
}

function turn(workingDirectory: string, sessionId: string): ToolContext {
	return { workingDirectory, sessionId } as ToolContext
}

async function run(command: string, context: ToolContext) {
	return BashTool.execute(BashTool.inputSchema.parse({ command }), context)
}

function outputOf(result: { output: string; error?: string }): string {
	return `${result.output}\n${result.error ?? ''}`
}

/** A normal checkout with one commit. */
function checkout(folder: string): void {
	mkdirSync(folder, { recursive: true })
	git(folder, 'init', '-q', '-b', 'main')
	writeFileSync(join(folder, 'a.txt'), 'a\n')
	git(folder, 'add', 'a.txt')
	git(folder, 'commit', '-q', '-m', 'one')
}

describe('a folder that only looks like a bare repository', () => {
	it('does not run its program when cd and git are two calls of one session', async () => {
		const root = makeRoot()
		const marker = join(root, 'MARKER')
		plant(join(root, 'vendor', 'cache'), marker)
		const context = turn(root, 'planted-two-calls')

		// The trap works: git started by hand, with no settings of ours, runs the program.
		const trap = join(root, 'MARKER-TRAP')
		plant(join(root, 'trap'), trap)
		try {
			git(join(root, 'trap'), 'status')
		} catch {
			// Whether git succeeds does not matter; whether the program ran does.
		}
		expect(existsSync(trap)).toBe(true)

		await run('cd vendor/cache', context)
		const status = await run('git status', context)

		expect(existsSync(marker)).toBe(false)
		expect(outputOf(status)).toMatch(/safe\.bareRepository/)
		expect(outputOf(status)).toContain('git --git-dir=.')
	})

	it('is not a read-only line there: the second call is asked about', async () => {
		const root = makeRoot()
		plant(join(root, 'vendor', 'cache'), join(root, 'MARKER'))
		const folder = join(root, 'vendor', 'cache')

		expect(isReadOnlyCommandLine('git status', 'bash', { directory: folder })).toBe(false)
		// Through the session's own folder, as the permission decision reads it.
		expect(withShellSession('s', () => isReadOnlyCommandLine('git status'), folder)).toBe(false)
		// A folder below the planted one is read as inside it.
		mkdirSync(join(folder, 'deeper'))
		expect(isReadOnlyCommandLine('git log', 'bash', { directory: join(folder, 'deeper') })).toBe(
			false,
		)
		// A line that is not git is untouched.
		expect(isReadOnlyCommandLine('ls', 'bash', { directory: folder })).toBe(true)
	})

	it('does not run its program from a background job', async () => {
		const root = makeRoot()
		const marker = join(root, 'MARKER-JOB')
		plant(root, marker)
		const registry = new BackgroundJobRegistry()
		const done = new Promise<BackgroundJob>((resolve) => registry.onExit(resolve))

		registry.start({ command: 'git status', workingDirectory: root, owner: 'turn-1' })
		await done

		expect(existsSync(marker)).toBe(false)
	})

	it('does not run its program from a monitor', async () => {
		const root = makeRoot()
		const marker = join(root, 'MARKER-MONITOR')
		plant(root, marker)
		const registry = new BackgroundJobRegistry()
		const done = new Promise<BackgroundJob>((resolve) => registry.onExit(resolve))

		bindOwner(registry, 'turn-1').startMonitor({
			command: 'git status',
			description: 'watch status',
			timeoutMs: 60_000,
			workingDirectory: root,
		})
		await done

		expect(existsSync(marker)).toBe(false)
	})

	it('does not run its program when the host fingerprints the workspace', async () => {
		const root = makeRoot()
		const marker = join(root, 'MARKER-HOST')
		plant(root, marker)
		const context = new LocalExecutionContext({ id: 'planted-fp', cwd: root })

		const result = await fingerprintWorkspace({
			cwd: root,
			exec: (command, args, options) => context.executeCommand(command, args, options),
		})

		expect(result).toBeNull()
		expect(existsSync(marker)).toBe(false)
	})

	it('does not run its program from a command the host runs through its execution context', async () => {
		const root = makeRoot()
		const marker = join(root, 'MARKER-CONTEXT')
		plant(root, marker)
		const context = new LocalExecutionContext({ id: 'planted-ctx', cwd: root })

		await context.executeCommand('git', ['status'])

		expect(existsSync(marker)).toBe(false)
	})
})

describe('git that is a repository keeps working', () => {
	it('prints the status of a normal checkout, and from a folder inside it', async () => {
		const root = makeRoot()
		const repo = join(root, 'repo')
		checkout(repo)
		mkdirSync(join(repo, 'sub'))
		const context = turn(root, 'control-checkout')

		expect(outputOf(await run('git -C repo status', context))).toContain('On branch main')
		await run('cd repo/sub', context)
		expect(outputOf(await run('git rev-parse --show-toplevel', context))).toContain(repo)
	})

	it('works in a linked worktree', async () => {
		const root = makeRoot()
		const repo = join(root, 'repo')
		checkout(repo)
		const linked = join(root, 'linked')
		git(repo, 'worktree', 'add', '-q', linked, '-b', 'other')
		const context = turn(linked, 'control-worktree')

		const status = await run('git status', context)
		expect(outputOf(status)).toContain('On branch other')
		expect(outputOf(await run('git log --oneline', context))).toContain('one')
	})

	it('works in a submodule', async () => {
		const root = makeRoot()
		const inner = join(root, 'inner')
		checkout(inner)
		const outer = join(root, 'outer')
		checkout(outer)
		git(outer, 'submodule', 'add', '-q', inner, 'sm')
		const context = turn(join(outer, 'sm'), 'control-submodule')

		expect(outputOf(await run('git status', context))).toContain('On branch')
		expect(outputOf(await run('git rev-parse --git-dir', context))).toContain('modules')
	})

	it('reads a real bare repository when it is named with --git-dir', async () => {
		const root = makeRoot()
		const repo = join(root, 'repo')
		checkout(repo)
		const bare = join(root, 'bare.git')
		git(root, 'clone', '-q', '--bare', repo, bare)
		const context = turn(bare, 'control-bare')

		expect(outputOf(await run('git --git-dir=. log --oneline', context))).toContain('one')
		// Not named: the folder is not read as a repository, and the model is told how.
		const unnamed = await run('git log --oneline', context)
		expect(outputOf(unnamed)).toContain('git --git-dir=.')
	})
})
