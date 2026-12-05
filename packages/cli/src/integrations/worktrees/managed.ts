/** CLI-owned, durable Git worktrees. The SDK driver enforces path and branch ownership. */

import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { Dirent } from 'node:fs'
import {
	appendFile,
	lstat,
	mkdir,
	readFile,
	readdir,
	realpath,
	rmdir,
	symlink,
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { hostGitEnv } from '@namzu/sdk'
import {
	DiskWorkspaceHoldStore,
	GitWorktreeDriver,
	HookedWorkspaceDriver,
	asSessionId,
	defaultWorkspaceHoldsDir,
	generateWorkspaceId,
} from '@namzu/sdk'
import type {
	WorkspaceBackendDriver,
	WorkspaceHold,
	WorkspaceHoldStore,
	WorkspaceRef,
	WorktreeHookHost,
} from '@namzu/sdk'
import {
	DEFAULT_BRANCH_PREFIX,
	type WorktreeSettings,
	sparseFolderPath,
	sparseFolderProblem,
	symlinkDirectoryProblem,
	worktreeLocationProblem,
} from '../../config/worktree-settings.js'
import { cliLogger } from '../../logging.js'
import {
	activeConversationTurn,
	closeSessions,
	forkConversationInto,
	listRecent,
	loadResumableConversation,
	openSessions,
} from '../sessions/store.js'
import { readWorktreeSettings } from './settings.js'

const runFile = promisify(execFile)

export interface ManagedWorktree {
	readonly label: string
	readonly path: string
	readonly branch: string
	readonly dirty: boolean
}

/** What the person is told of a worktree a `worktree_create` hook made. */
export const HOOK_MADE_BRANCH = '(made by a worktree_create hook)'

export interface CreatedWorktree extends ManagedWorktree {
	readonly sourceDirty: boolean
	/** Cleanup for a launch that stopped before using this new Git checkout. */
	readonly discardIfUnused?: () => Promise<boolean>
	/** A `worktree_create` hook made the folder; Namzu does not manage it and `list` does not show it. */
	readonly madeByHook?: boolean
}

export interface WorktreeFork extends CreatedWorktree {
	readonly conversationId: string
	readonly title: string
	readonly copied: number
}

export interface WorktreeResume {
	readonly worktree: ManagedWorktree
	readonly conversationId?: string
	readonly title?: string
}

/** A managed checkout that a folder sits in. */
export interface ManagedCheckout {
	readonly label: string
	readonly path: string
}

export interface ManagedWorktreesOptions {
	/** Exact Namzu state root for an embedding or integration test. */
	readonly stateRoot?: string
	/**
	 * The hooks on `worktree_create` and `worktree_remove`, found when a worktree
	 * is made or removed. Absent, or answering `undefined`, the kernel's own Git
	 * logic does the work, as it always did.
	 */
	readonly hooks?: () => WorktreeHookHost | undefined
	/**
	 * Where new worktrees go, what their branches are called and which folders they hold. Absent,
	 * the user's own settings are read; an embedding that wants the defaults passes `{}`.
	 */
	readonly settings?: WorktreeSettings
	/** A line for the person: a folder a hook made and nothing removed, a second answer ignored. */
	readonly onNotice?: (line: string) => void
}

/** A copyable command for the host shell; no path is interpreted by the agent. */
export function worktreeOpenHint(path: string, conversationId?: string): string {
	const quoted =
		process.platform === 'win32'
			? `'${path.replaceAll("'", "''")}'`
			: `'${path.replaceAll("'", "'\\''")}'`
	const launch = `namzu${conversationId ? ` resume ${conversationId}` : ''}`
	return process.platform === 'win32'
		? `Set-Location -LiteralPath ${quoted}; if ($?) { ${launch} }`
		: `cd ${quoted} && ${launch}`
}

/** Only one path component and one branch component; no Git or shell syntax. */
function checkedLabel(value: string): string {
	if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(value)) {
		throw new Error('A worktree name must use 1–64 lowercase letters, digits or hyphens.')
	}
	return value
}

async function git(cwd: string, ...args: string[]): Promise<string> {
	const { stdout } = await runFile('git', ['-C', cwd, ...args], { env: hostGitEnv() })
	return stdout
}

/** Resolve the same main checkout from either it or one of its linked worktrees. */
export async function openManagedWorktrees(
	cwd: string,
	options: ManagedWorktreesOptions = {},
): Promise<ManagedWorktrees> {
	const directory = await realpath(resolve(cwd))
	let sourceRoot: string
	let repoRoot: string
	let notGit: Error | undefined
	try {
		sourceRoot = await realpath((await git(directory, 'rev-parse', '--show-toplevel')).trim())
		const listing = await git(directory, 'worktree', 'list', '--porcelain', '-z')
		const first = listing.split('\0', 1)[0]
		if (!first?.startsWith('worktree ')) throw new Error('Git did not report a main checkout.')
		repoRoot = await realpath(first.slice('worktree '.length))
		const sourceCommon = await realpath(
			(await git(sourceRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim(),
		)
		const mainCommon = await realpath(
			(await git(repoRoot, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trim(),
		)
		if (sourceCommon !== mainCommon)
			throw new Error('The selected checkout belongs to another repository.')
	} catch (cause) {
		const failure = new Error(
			`Cannot manage worktrees here: ${cause instanceof Error ? cause.message : String(cause)}`,
		)
		// A person whose checkouts are not Git's puts a hook on `worktree_create`.
		// Outside Git the folder itself stands for the repository, and the kernel's
		// own Git logic says what is wrong if no hook takes the creation.
		if (options.hooks === undefined) throw failure
		notGit = failure
		sourceRoot = directory
		repoRoot = directory
	}
	const settings = options.settings ?? readWorktreeSettings()
	const sessions = await openSessions(repoRoot, options)
	const standardDir = sessions.paths.worktrees()
	const slug = sessions.slug
	closeSessions(sessions)
	// Who is working in a checkout is held beside the project state, so a removal
	// in this process and one in another both read the same answer.
	const holds: WorkspaceHoldStore = new DiskWorkspaceHoldStore({
		root:
			options.stateRoot !== undefined
				? join(options.stateRoot, 'workspace-holds')
				: defaultWorkspaceHoldsDir(),
	})
	// A chosen folder holds one folder per project, so two projects with the same worktree name
	// never meet. It is looked at again here: it may have gone since it was saved.
	let worktreesDir = standardDir
	if (settings.location !== undefined) {
		const problem = worktreeLocationProblem(settings.location)
		if (problem) {
			throw new Error(
				`The worktree location setting points at ${settings.location}. ${problem} Change it in Settings, or clear it to keep worktrees in the Namzu home (${standardDir}).`,
			)
		}
		worktreesDir = join(await realpath(settings.location), slug)
	}
	try {
		const node = await lstat(worktreesDir)
		if (!node.isDirectory()) throw new Error('The managed worktree path is not a directory.')
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
	}
	const kernel: WorkspaceBackendDriver =
		notGit === undefined
			? new GitWorktreeDriver({
					repoRoot,
					worktreesDir,
					logger: cliLogger(),
					branchPrefix: settings.branchPrefix ?? DEFAULT_BRANCH_PREFIX,
					holds,
				})
			: withoutGit(notGit)
	return new ManagedWorktrees(
		repoRoot,
		sourceRoot,
		worktreesDir,
		new HookedWorkspaceDriver({
			inner: kernel,
			hooks: options.hooks ?? (() => undefined),
			root: () => worktreesDir,
			repoRoot: () => repoRoot,
			...(options.onNotice ? { onNotice: options.onNotice } : {}),
		}),
		options,
		notGit === undefined,
		settings,
		holds,
	)
}

/**
 * Record that this process is working in the checkout it was started in, when
 * it was started in a managed one. Resolves to a release, or `undefined` in a
 * folder that is not a managed checkout.
 *
 * This is the evidence a removal asks for: a delegated child's checkout that a
 * person resumed in another terminal is kept, and the refusal names both
 * folders. It asks the same manager a removal goes through, built from the same
 * state root and settings, so a holding is written where that manager's driver
 * reads it instead of at the default home — an embedding with a state root of
 * its own is the case that used to be missed. It runs after the first frame, so
 * a session's screen is not held up by it, and a failure to record a holding
 * never stops a session from starting.
 */
export async function holdSessionCheckout(
	cwd: string,
	holder: string,
	options: ManagedWorktreesOptions = {},
): Promise<(() => Promise<void>) | undefined> {
	try {
		const managed = await openManagedWorktrees(cwd, options)
		const checkout = await managed.checkoutAt(cwd)
		if (!checkout) return undefined
		return await managed.hold(checkout.label, holder, await realpath(resolve(cwd)))
	} catch {
		// Not a Git checkout, a chosen folder that has gone, an unreadable state
		// root: nothing to hold here, and the session goes ahead.
		return undefined
	}
}

/** The driver of a folder that is not a Git checkout: it can only say so. */
function withoutGit(failure: Error): WorkspaceBackendDriver {
	const refuse = async (): Promise<never> => {
		throw failure
	}
	return {
		kind: 'git-worktree',
		create: refuse,
		branch: refuse,
		dispose: refuse,
		inspect: refuse,
	}
}

export class ManagedWorktrees {
	constructor(
		readonly repoRoot: string,
		readonly sourceRoot: string,
		readonly worktreesDir: string,
		private readonly driver: WorkspaceBackendDriver,
		private readonly options: ManagedWorktreesOptions,
		/** False when this folder is not a Git checkout and only a hook can make worktrees. */
		readonly isGit = true,
		private readonly settings: WorktreeSettings = {},
		private readonly holds: WorkspaceHoldStore = new DiskWorkspaceHoldStore(),
	) {}

	/** The branch a worktree of this name carries: the configured prefix and the name. */
	branchName(label: string): string {
		return `${this.settings.branchPrefix ?? DEFAULT_BRANCH_PREFIX}/${checkedLabel(label)}`
	}

	/**
	 * The managed checkout `folder` sits in, when it sits in one. Used to tell a
	 * session started in a checkout from one started in the main tree.
	 */
	async checkoutAt(folder: string): Promise<ManagedCheckout | null> {
		const root = await realpath(this.worktreesDir).catch(() => resolve(this.worktreesDir))
		const here = await realpath(resolve(folder)).catch(() => resolve(folder))
		const below = relative(root, here)
		if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) {
			return null
		}
		const label = below.split(sep)[0] ?? ''
		if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(label)) return null
		return { label, path: join(root, label) }
	}

	/**
	 * Publish that `holder` is working in a checkout, until the returned release
	 * runs. A removal of that checkout is refused while the process is alive.
	 */
	async hold(label: string, holder: string, folder?: string): Promise<() => Promise<void>> {
		const checked = checkedLabel(label)
		const path = join(this.worktreesDir, checked)
		return this.holds.add({ path, folder: folder ?? path, holder })
	}

	/** Live sessions and subagents working in a named checkout. */
	async holders(label: string): Promise<readonly WorkspaceHold[]> {
		return this.holds.holders(join(this.worktreesDir, checkedLabel(label)))
	}

	/** The driver that makes and removes worktrees: hooks first, the kernel's Git logic otherwise. */
	get workspaceDriver(): WorkspaceBackendDriver {
		return this.driver
	}

	/**
	 * The branch a worktree carries. A checkout Git already lists under this path keeps the branch
	 * it was made with, so changing the prefix never strands the worktrees made before it.
	 */
	private async branchOf(label: string, path: string): Promise<string> {
		if (this.isGit) {
			try {
				const listing = await git(this.repoRoot, 'worktree', 'list', '--porcelain', '-z')
				for (const record of listing.split('\0\0')) {
					const fields = record.split('\0')
					const at = fields.find((f) => f.startsWith('worktree '))?.slice('worktree '.length)
					const branch = fields.find((f) => f.startsWith('branch refs/heads/'))
					if (at === undefined || branch === undefined) continue
					if ((await realpath(at).catch(() => at)) !== (await realpath(path).catch(() => path)))
						continue
					// Only a branch named for this label is Namzu's; any other is somebody else's checkout.
					const name = branch.slice('branch refs/heads/'.length)
					if (name.endsWith(`/${label}`)) return name
				}
			} catch {
				// Git's own answer decides below; a prefix from the settings is the fallback.
			}
		}
		return `${this.settings.branchPrefix ?? DEFAULT_BRANCH_PREFIX}/${label}`
	}

	private async ref(label: string): Promise<WorkspaceRef> {
		const checked = checkedLabel(label)
		const path = join(this.worktreesDir, checked)
		return {
			id: generateWorkspaceId(),
			meta: {
				backend: 'git-worktree',
				repoRoot: this.repoRoot,
				branch: await this.branchOf(checked, path),
				worktreePath: join(this.worktreesDir, checked),
			},
			createdAt: new Date(),
		}
	}

	/** Registered Namzu-owned checkouts only; arbitrary folders are omitted. */
	async list(): Promise<ManagedWorktree[]> {
		let entries: Dirent[]
		try {
			entries = await readdir(this.worktreesDir, {
				withFileTypes: true,
				encoding: 'utf8',
			})
		} catch (cause) {
			if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []
			throw cause
		}
		const found: ManagedWorktree[] = []
		for (const entry of entries) {
			if (!entry.isDirectory()) continue
			if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.name)) continue
			try {
				const worktree = await this.inspect(entry.name)
				if (worktree) found.push(worktree)
			} catch {
				// A directory with tampered ownership is never offered as a target.
			}
		}
		return found.sort((a, b) => a.label.localeCompare(b.label))
	}

	/** An exact label must still pass the SDK driver's ownership and Git registration checks. */
	async inspect(label: string): Promise<ManagedWorktree | null> {
		const ref = await this.ref(label)
		const inspection = await this.driver.inspect(ref)
		return inspection.exists
			? {
					label,
					path: ref.meta.worktreePath,
					branch: ref.meta.branch,
					dirty: inspection.isDirty,
				}
			: null
	}

	/** Create at the selected checkout's committed HEAD, leaving its dirty files in place. */
	async create(label?: string): Promise<CreatedWorktree> {
		const name = checkedLabel(label ?? `work-${randomUUID().slice(0, 8)}`)
		const sourceDirty = this.isGit
			? (await git(this.sourceRoot, 'status', '--porcelain')).trim().length > 0
			: false
		const head = this.isGit ? await this.startingPoint() : undefined
		await mkdir(this.worktreesDir, { recursive: true, mode: 0o700 })
		// The SDK driver correctly recovers a new checkout after a failing
		// post-checkout hook, but the same evidence describes a pre-existing
		// checkout after `git worktree add` refused a duplicate. Serialize CLI
		// creators and reject that pre-existing case before asking the driver.
		const lockPath = join(this.worktreesDir, `.${name}.creating`)
		try {
			await mkdir(lockPath)
		} catch (cause) {
			if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
				throw new Error(`Worktree ${name} is already being created. Try another name.`)
			}
			throw cause
		}
		try {
			if (this.isGit && (await this.inspect(name))) {
				throw new Error(`Worktree ${name} already exists.`)
			}
			const ref = await this.driver.create({
				label: name,
				...(head !== undefined ? { baseRef: head } : {}),
			})
			const inspection = await this.driver.inspect(ref)
			if (!inspection.exists) {
				throw new Error(
					ref.meta.hookOwned === true
						? `A worktree_create hook gave ${ref.meta.worktreePath}, which is not a folder that exists.`
						: `Git reported a worktree at ${ref.meta.worktreePath}, but it is not registered.`,
				)
			}
			if (ref.meta.hookOwned !== true) {
				try {
					await this.keepOnlyChosenFolders(ref.meta.worktreePath)
				} catch (cause) {
					// The checkout exists and works in full; refusing here would leave it and its
					// branch behind with no conversation in it. Say so and carry on.
					const line = cause instanceof Error ? cause.message : String(cause)
					if (this.options.onNotice) this.options.onNotice(line)
				}
				await this.linkChosenFolders(ref.meta.worktreePath)
			}
			return {
				label: name,
				path: ref.meta.worktreePath,
				branch: ref.meta.hookOwned === true ? HOOK_MADE_BRANCH : ref.meta.branch,
				madeByHook: ref.meta.hookOwned === true,
				...(ref.meta.hookOwned !== true && ref.meta.baseCommit !== undefined
					? { discardIfUnused: () => this.discardUnused(ref) }
					: {}),
				dirty: inspection.isDirty,
				sourceDirty,
			}
		} finally {
			await rmdir(lockPath)
		}
	}

	private async discardUnused(ref: WorkspaceRef): Promise<boolean> {
		const { branch, worktreePath, baseCommit } = ref.meta
		if (baseCommit === undefined) return false
		const inspection = await this.driver.inspect(ref)
		if (!inspection.exists || inspection.isDirty || inspection.hasNewCommits !== false) return false
		// Git's ordinary worktree removal can delete ignored files.
		if (await git(worktreePath, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard'))
			return false
		if ((await this.holds.holders(worktreePath)).length > 0) return false
		// Git checks the files again at removal. Delete the branch only if its
		// tip is still the commit recorded when this checkout was created.
		await git(this.repoRoot, 'worktree', 'remove', '--', worktreePath)
		await git(
			this.repoRoot,
			'update-ref',
			'--no-deref',
			'-d',
			`refs/heads/${branch}`,
			baseCommit,
		).catch(() => this.options.onNotice?.(`branch ${branch} was left in place`))
		return true
	}

	/**
	 * The commit a new worktree starts from. `head` (the default) is the committed HEAD of the
	 * checkout it was asked from. `default` is the remote's default branch, fetched first; without
	 * the network the last fetched copy stands, and without one HEAD does, each said in a notice.
	 */
	private async startingPoint(): Promise<string> {
		if (this.settings.baseRef !== 'default')
			return (await git(this.sourceRoot, 'rev-parse', 'HEAD')).trim()
		return (await this.defaultStartingPoint()).commit
	}

	/**
	 * The commit of the remote's default branch, fetched first, whatever the `worktree.baseRef`
	 * setting says: for a worktree that must not start from the folder someone happens to be in.
	 * Without the network the last fetched copy stands, and without one HEAD does (`fromHead`), each
	 * said in a notice.
	 */
	async defaultStartingPoint(
		options: { readonly offline?: boolean } = {},
	): Promise<{ readonly commit: string; readonly fromHead: boolean }> {
		const head = (await git(this.sourceRoot, 'rev-parse', 'HEAD')).trim()
		const notice = (line: string): void => this.options.onNotice?.(line)
		const offline = options.offline === true
		const branch = await this.remoteDefaultBranch(offline)
		if (branch === undefined) {
			notice('This repository has no default branch on origin, so the worktree starts from HEAD.')
			return { commit: head, fromHead: true }
		}
		const tracking = `refs/remotes/origin/${branch}`
		// Offline: only the copy fetched last time is read; nothing here contacts the remote.
		if (!offline)
			try {
				await runFile(
					'git',
					[
						'-C',
						this.sourceRoot,
						'fetch',
						'--quiet',
						'origin',
						`+refs/heads/${branch}:${tracking}`,
					],
					{ timeout: 30_000, env: hostGitEnv({ ...process.env, GIT_TERMINAL_PROMPT: '0' }) },
				)
			} catch {
				notice(`Could not fetch origin/${branch}; using the copy fetched last time.`)
			}
		try {
			return {
				commit: (
					await git(this.sourceRoot, 'rev-parse', '--verify', `${tracking}^{commit}`)
				).trim(),
				fromHead: false,
			}
		} catch {
			notice(`origin/${branch} is not available here, so the worktree starts from HEAD.`)
			return { commit: head, fromHead: true }
		}
	}

	/** The branch origin calls its default, from the local record or, failing that, a usual name. */
	private async remoteDefaultBranch(offline = false): Promise<string | undefined> {
		try {
			const named = (
				await git(this.sourceRoot, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')
			).trim()
			if (named.startsWith('origin/') && named.length > 'origin/'.length)
				return named.slice('origin/'.length)
		} catch {
			// No local record; ask the remote below.
		}
		if (!offline)
			try {
				const listing = await runFile(
					'git',
					['-C', this.sourceRoot, 'ls-remote', '--symref', 'origin', 'HEAD'],
					{ timeout: 30_000, env: hostGitEnv({ ...process.env, GIT_TERMINAL_PROMPT: '0' }) },
				)
				const match = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(listing.stdout)
				if (match?.[1]) return match[1]
			} catch {
				// Unreachable remote: a usual name that exists locally is the last resort.
			}
		for (const name of ['main', 'master']) {
			try {
				await git(
					this.sourceRoot,
					'rev-parse',
					'--verify',
					'--quiet',
					`refs/remotes/origin/${name}`,
				)
				return name
			} catch {
				// Try the next name.
			}
		}
		return undefined
	}

	/**
	 * Link the chosen folders of the main checkout into a new worktree, so a dependency folder is
	 * shared and not copied. A folder that is missing is skipped; one that is already in the
	 * worktree (tracked by Git) is left alone; one whose real place is outside the project, or whose
	 * place in the worktree would resolve outside it, is refused with a notice. Nothing here fails
	 * the worktree: it exists and works without the links.
	 */
	private async linkChosenFolders(worktreePath: string): Promise<void> {
		const folders = (this.settings.symlinkDirectories ?? []).map(sparseFolderPath)
		if (folders.length === 0) return
		const notice = (line: string): void => this.options.onNotice?.(line)
		const mainReal = await realpath(this.repoRoot)
		const treeReal = await realpath(worktreePath)
		const inside = (root: string, path: string): boolean => path.startsWith(root + sep)
		for (const folder of folders) {
			const problem = symlinkDirectoryProblem(folder)
			if (problem) {
				notice(`${problem} It was not linked into ${worktreePath}.`)
				continue
			}
			try {
				let source: string
				try {
					source = await realpath(join(this.repoRoot, folder))
				} catch (cause) {
					if ((cause as NodeJS.ErrnoException).code === 'ENOENT') continue
					throw cause
				}
				if (!inside(mainReal, source)) {
					notice(`${folder} is really ${source}, outside the project, so it was not linked.`)
					continue
				}
				const target = join(worktreePath, folder)
				await mkdir(dirname(target), { recursive: true })
				const parent = await realpath(dirname(target))
				if (parent !== treeReal && !inside(treeReal, parent)) {
					notice(`${folder} would be placed outside the worktree, so it was not linked.`)
					continue
				}
				try {
					await lstat(target)
					continue
				} catch (cause) {
					if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
				}
				await symlink(source, target, process.platform === 'win32' ? 'junction' : 'dir')
				// A trailing-slash ignore pattern does not match a link, so keep the link out of
				// `git status` and out of `git add -A` for this worktree.
				await this.excludeFromStatus(worktreePath, folder)
			} catch (cause) {
				notice(
					`${folder} could not be linked into ${worktreePath}: ${cause instanceof Error ? cause.message : String(cause)}`,
				)
			}
		}
	}

	private async excludeFromStatus(worktreePath: string, folder: string): Promise<void> {
		const file = (
			await git(worktreePath, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude')
		).trim()
		await mkdir(dirname(file), { recursive: true })
		const line = `/${folder.replace(/\\/g, '/').replace(/\/+$/, '')}`
		let current = ''
		try {
			current = await readFile(file, 'utf8')
		} catch {}
		if (current.split('\n').includes(line)) return
		await appendFile(file, `${current === '' || current.endsWith('\n') ? '' : '\n'}${line}\n`)
	}

	/**
	 * Narrow a new checkout to the folders the settings name, with Git's own sparse checkout: the
	 * files at the top of the project and those folders stay, everything else leaves the folder
	 * (it is still in the branch, and a later `git sparse-checkout disable` brings it back).
	 */
	private async keepOnlyChosenFolders(path: string): Promise<void> {
		const folders = (this.settings.sparseFolders ?? []).map(sparseFolderPath)
		if (folders.length === 0) return
		for (const folder of folders) {
			const problem = sparseFolderProblem(folder)
			if (problem) throw new Error(`${problem} The worktree at ${path} was kept in full.`)
		}
		try {
			await git(path, 'sparse-checkout', 'set', '--cone', '--', ...folders)
		} catch (cause) {
			throw new Error(
				`The worktree was made at ${path}, but Git could not limit it to ${folders.join(', ')}: ${cause instanceof Error ? cause.message.split('\n')[0] : String(cause)}. It was kept in full.`,
			)
		}
	}

	/** Fork the source checkout's settled conversation into the new checkout's Project. */
	async fork(sourceConversationId: string, label?: string): Promise<WorktreeFork> {
		const source = await openSessions(this.sourceRoot, this.options)
		try {
			const sourceId = asSessionId(sourceConversationId)
			const messages = await loadResumableConversation(source, sourceId)
			if (messages.length === 0) {
				throw new Error('There is nothing to fork yet — this conversation has no messages.')
			}
			if (await activeConversationTurn(source, sourceId)) {
				throw new Error('Wait for the current turn to finish before forking to a worktree.')
			}
			const created = await this.create(label)
			try {
				const target = await openSessions(created.path, this.options)
				try {
					const forked = await forkConversationInto(source, target, sourceId)
					return {
						...created,
						conversationId: forked.id,
						title: forked.title,
						copied: forked.copied,
					}
				} finally {
					closeSessions(target)
				}
			} catch (cause) {
				throw new Error(
					`Worktree ${created.path} was created, but its conversation copy failed: ${cause instanceof Error ? cause.message : String(cause)}. The worktree was kept for inspection.`,
				)
			}
		} finally {
			closeSessions(source)
		}
	}

	/** Resolve an owned checkout and one of its own conversations for a fresh TUI launch. */
	async resume(label: string, conversationId?: string): Promise<WorktreeResume> {
		const worktree = await this.inspect(label)
		if (!worktree) throw new Error(`No managed worktree named ${label} is registered here.`)
		const sessions = await openSessions(worktree.path, this.options)
		try {
			if (conversationId) {
				await loadResumableConversation(sessions, conversationId)
				return { worktree, conversationId }
			}
			const latest = (await listRecent(sessions, 1))[0]
			return latest ? { worktree, conversationId: latest.id, title: latest.title } : { worktree }
		} finally {
			closeSessions(sessions)
		}
	}
}
