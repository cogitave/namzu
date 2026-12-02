/** Git checkout selection for a delegated child, resolved only when requested. */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { hostGitEnv } from '@namzu/sdk'
import type {
	BranchWorkspaceParams,
	CreateWorkspaceParams,
	WorkspaceBackendDriver,
	WorkspaceInspection,
	WorkspaceRef,
	WorktreeHookHost,
} from '@namzu/sdk'
import { type ManagedWorktrees, openManagedWorktrees } from '../worktrees/managed.js'

const runFile = promisify(execFile)

/** What a worktree is started from, as a spawn asked for it. */
export interface WorktreeStart {
	/** A commit, branch or tag to start from; `default` is the remote's default branch. */
	readonly baseRef?: string
	/** With no `baseRef`: start from the remote's default branch, not the folder's HEAD. */
	readonly defaultBranch: boolean
	/** Never contact the remote: read the default branch from the local record and the copy fetched last time. */
	readonly offline?: boolean
}

/** Who made a worktree, written beside it so no checkout is left without an owner. */
export interface WorktreeOwner {
	readonly kind: 'subagent' | 'teammate'
	/** The conversation that asked for it. */
	readonly leadSessionId: string
	/** The lead's turn, which a scheduled run's record names by its job. */
	readonly turnId: string
	readonly taskId: string
	readonly agentId: string
	/** A teammate's name and team. */
	readonly name?: string
	readonly team?: string
	/** The commit the checkout started from. */
	readonly base?: string
}

/** The file name of the record, inside the worktree's own Git admin folder. */
export const WORKTREE_OWNER_FILE = 'namzu-owner.json'

/** A name for a checkout and its branch: the same rule `namzu worktree` applies to its own. */
export function worktreeNameProblem(name: string): string | undefined {
	return /^[a-z0-9][a-z0-9-]{0,63}$/.test(name)
		? undefined
		: 'A worktree branch name must use 1–64 lowercase letters, digits or hyphens, and start with a letter or digit. The configured branch prefix is put in front of it.'
}

export class DelegatedWorktreeDriver {
	readonly kind = 'git-worktree' as const
	/** What this process's children have open, released when a child's checkout ends. */
	private readonly holding = new Map<string, () => Promise<void>>()
	private ready?: Promise<{
		sourceRoot: string
		subdirectory: string
		worktreesDir: string
		driver: WorkspaceBackendDriver
		isGit: boolean
		managed: ManagedWorktrees
		hold: (label: string, holder: string, folder: string) => Promise<() => Promise<void>>
	}>

	constructor(
		private readonly cwd: string,
		private readonly stateRoot?: string,
		/**
		 * The `worktree_create` and `worktree_remove` hooks of the session, found
		 * when a worktree is made or removed, and where a line for the person goes.
		 */
		private readonly hooks?: {
			readonly host: () => WorktreeHookHost | undefined
			readonly onNotice: (line: string) => void
		},
	) {}

	private async open() {
		this.ready ??= openManagedWorktrees(this.cwd, {
			stateRoot: this.stateRoot,
			...(this.hooks ? { hooks: this.hooks.host, onNotice: this.hooks.onNotice } : {}),
		})
			.then(async (managed) => {
				const selectedDirectory = await realpath(resolve(this.cwd))
				const subdirectory = managed.isGit ? relative(managed.sourceRoot, selectedDirectory) : ''
				if (
					isAbsolute(subdirectory) ||
					subdirectory === '..' ||
					subdirectory.startsWith(`..${sep}`)
				) {
					throw new Error('Selected directory is outside its Git checkout')
				}
				return {
					sourceRoot: managed.sourceRoot,
					subdirectory,
					worktreesDir: managed.worktreesDir,
					// Hooks first, the kernel's Git logic otherwise: one driver for both.
					driver: managed.workspaceDriver,
					isGit: managed.isGit,
					managed,
					hold: (label, holder, folder) => managed.hold(label, holder, folder),
				}
			})
			.catch((error) => {
				// A failed first attempt does not pin the runtime outside Git forever.
				this.ready = undefined
				throw error
			})
		return this.ready
	}

	/** A failure a hook caused is a line for the person, in the hook's own words. */
	private say(cause: unknown): void {
		if (this.hooks && cause instanceof Error && cause.name === 'WorktreeHookError') {
			this.hooks.onNotice(cause.message)
		}
	}

	/**
	 * The commit a new worktree starts from, checked now so a spawn that names a bad ref stops with
	 * a plain sentence before anything is made. `undefined` means the folder's own HEAD, as before.
	 */
	async resolveStart(start: WorktreeStart): Promise<string | undefined> {
		const { sourceRoot, managed, isGit } = await this.open()
		if (!isGit) return undefined
		const named = start.baseRef?.trim()
		if (named && named !== 'default') {
			if (named.startsWith('-'))
				throw new Error(`base_ref ${JSON.stringify(named)} is not a branch, tag or commit.`)
			try {
				const { stdout } = await runFile(
					'git',
					['-C', sourceRoot, 'rev-parse', '--verify', '--quiet', `${named}^{commit}`],
					{ env: hostGitEnv() },
				)
				return stdout.trim()
			} catch {
				throw new Error(
					`base_ref ${JSON.stringify(named)} is not a branch, tag or commit in this repository. Fetch it first, or name one that exists.`,
				)
			}
		}
		if (named === 'default' || start.defaultBranch) {
			const point = await managed.defaultStartingPoint({ offline: start.offline === true })
			if (point.fromHead)
				throw new Error(
					'This repository has no default branch to start from (no origin, or its default branch could not be read here). Name base_ref to say what the worktree starts from.',
				)
			return point.commit
		}
		return undefined
	}

	/**
	 * A name for a checkout is free when no folder and no branch of that name exists. The kernel's driver
	 * would take a finished checkout that already carries the branch for the one it just made, and two
	 * teammates would share a folder; so a name in use is refused here, before anything is made.
	 */
	async assertNameFree(label: string): Promise<void> {
		const { sourceRoot, worktreesDir, managed, isGit } = await this.open()
		if (!isGit) return
		const branch = managed.branchName(label)
		const folder = resolve(worktreesDir, label)
		let branchExists = false
		try {
			await runFile(
				'git',
				['-C', sourceRoot, 'show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
				{ env: hostGitEnv() },
			)
			branchExists = true
		} catch {
			// No such branch.
		}
		if (branchExists || existsSync(folder))
			throw new Error(
				`The name ${JSON.stringify(label)} is already used by a worktree or branch (${branch}). Pick another branch name, or leave it out for a generated one.`,
			)
	}

	/** The worktree's owner record: written where Git keeps the worktree's private files, so it never dirties the checkout and goes when the checkout does. */
	async recordOwner(ref: WorkspaceRef, owner: WorktreeOwner): Promise<string | undefined> {
		try {
			const { stdout } = await runFile(
				'git',
				['-C', ref.meta.worktreePath, 'rev-parse', '--absolute-git-dir'],
				{ env: hostGitEnv() },
			)
			const file = resolve(stdout.trim(), WORKTREE_OWNER_FILE)
			await writeFile(
				file,
				`${JSON.stringify(
					{
						...owner,
						branch: ref.meta.branch,
						worktree: ref.meta.worktreePath,
						pid: process.pid,
						createdAt: new Date().toISOString(),
					},
					null,
					2,
				)}\n`,
				{ mode: 0o600 },
			)
			return file
		} catch {
			// A record that cannot be written never fails the child: the checkout works in full.
			return undefined
		}
	}

	/** Preserve the selected cwd beneath its checkout root for child execution. */
	async selectedSubdirectory(): Promise<string | undefined> {
		return (await this.open()).subdirectory || undefined
	}

	async create(params: CreateWorkspaceParams): Promise<WorkspaceRef> {
		const { sourceRoot, worktreesDir, driver, isGit, hold } = await this.open()
		// The selected checkout can itself be a linked worktree. The SDK driver's
		// repository root is the main checkout for ownership, but its default
		// HEAD would be the wrong starting commit for this child.
		// Outside Git only a hook can make the worktree, and there is no commit to start from.
		const head = isGit
			? (
					await runFile('git', ['-C', sourceRoot, 'rev-parse', 'HEAD'], { env: hostGitEnv() })
				).stdout.trim()
			: undefined
		await mkdir(worktreesDir, { recursive: true, mode: 0o700 })
		const baseRef = params.baseRef ?? head
		try {
			const ref = await driver.create({ ...params, ...(baseRef !== undefined ? { baseRef } : {}) })
			// Publish that a child is working in its checkout, so a removal from
			// another terminal that picked that path out of `namzu worktree list` is
			// refused rather than deleting the child's files. A failure to record
			// this never fails the child: the checkout exists and works in full.
			try {
				const label = relative(worktreesDir, ref.meta.worktreePath).split(sep).join('/')
				this.holding.set(ref.id, await hold(label, `subagent:${label}`, ref.meta.worktreePath))
			} catch {
				// The child runs; nothing else changes.
			}
			return ref
		} catch (cause) {
			// The sub-agent's result tells the model why it did not start; the person
			// must read the hook's words too.
			this.say(cause)
			throw cause
		}
	}

	async branch(source: WorkspaceRef, params: BranchWorkspaceParams): Promise<WorkspaceRef> {
		return (await this.open()).driver.branch(source, params)
	}

	async inspect(ref: WorkspaceRef): Promise<WorkspaceInspection> {
		return (await this.open()).driver.inspect(ref)
	}

	/**
	 * The child that worked in a checkout has ended.
	 *
	 * Called whether or not the checkout is kept, so a checkout kept for review
	 * stops saying a subagent is working in it. Without this it would go on being
	 * refused by its own parent's holding — naming a `subagent:` that finished —
	 * for as long as this process lives, and the entry here would never be let go.
	 */
	async release(ref: WorkspaceRef): Promise<void> {
		const release = this.holding.get(ref.id)
		this.holding.delete(ref.id)
		if (release) await release().catch(() => undefined)
	}

	async dispose(ref: WorkspaceRef): Promise<void> {
		try {
			// The child is done before its checkout is: release first, so the removal
			// this process asks for is not refused by its own holding.
			await this.release(ref)
			return await (await this.open()).driver.dispose(ref)
		} catch (cause) {
			// The caller only logs a failed removal; a person must read why a hook
			// that was to remove their worktree could not.
			this.say(cause)
			throw cause
		}
	}
}
