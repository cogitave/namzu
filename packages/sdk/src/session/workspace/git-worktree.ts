/**
 * GitWorktreeDriver — reference implementation of
 * {@link WorkspaceBackendDriver} backed by `git worktree`.
 *
 * See session-hierarchy.md §7.2 (Git-worktree reference backend).
 *
 * Safety: every subprocess invocation uses `execFile` with an argv array and
 * separates caller-controlled positional arguments from Git options with
 * `--`. Filesystem paths are canonicalized and confined to the configured
 * worktree root before Git receives them. Failures surface as
 * {@link WorkspaceBackendError} carrying the underlying cause.
 */

import { execFile } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { lstat, open, readdir, readlink, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { NAMZU } from '../../constants/telemetry/index.js'
import { hostGitEnv } from '../../tools/git-config-env.js'
import type { GitWorktreeBackendMeta, WorkspaceRef } from '../../types/workspace/ref.js'
import { generateWorkspaceId } from '../../utils/id.js'
import { SCOPE_ATTRIBUTE } from '../../utils/log/types.js'
import type { Logger } from '../../utils/logger.js'
import { WorkspaceBackendError } from '../errors.js'
import { resolveNamzuHome } from '../home.js'
import { hashedSlugForCwd, slugForCwd } from '../paths.js'
import type {
	BranchWorkspaceParams,
	CreateWorkspaceParams,
	WorkspaceBackendDriver,
	WorkspaceInspection,
} from './driver.js'
import {
	DiskWorkspaceHoldStore,
	type WorkspaceHold,
	type WorkspaceHoldStore,
	WorkspaceInUseError,
} from './holds.js'

const execFileAsync = promisify(execFile)

/**
 * Minimal shape of `execFile`'s promisified result — allows tests to stub
 * via dependency injection without pulling in the full `ChildProcess` type.
 */
export interface ExecFileResult {
	stdout: string
	stderr: string
}

/**
 * Async exec callable used by {@link GitWorktreeDriver}. Matches the shape
 * of `promisify(execFile)` for the argv-array overload. Injected via the
 * constructor so tests can stub without touching `child_process`.
 */
export type ExecFile = (file: string, args: readonly string[]) => Promise<ExecFileResult>

const defaultExecFile: ExecFile = async (file, args) =>
	execFileAsync(file, [...args], file === 'git' ? { env: hostGitEnv() } : {})

/**
 * Configuration for {@link GitWorktreeDriver}.
 */
export interface GitWorktreeDriverConfig {
	/** Absolute path to the repo root whose `.git` backs the worktrees. */
	repoRoot: string
	/**
	 * Directory (absolute) where worktree checkouts live. Defaults to
	 * `<NAMZU_HOME>/projects/<slug>/worktrees/` for the repo root's project:
	 * namzu never writes under the working directory.
	 */
	worktreesDir?: string
	logger: Logger
	/**
	 * The first part of every branch this driver makes: `<branchPrefix>/<label>`.
	 * One safe component (letters, digits, `.`, `_`, `-`; at most 40 characters).
	 * Defaults to `namzu`. A worktree made under another prefix is still owned
	 * and still found, because Git, not the prefix, vouches for the branch.
	 */
	branchPrefix?: string
	/** Test-seam: inject a stub `execFile` implementation. */
	execFile?: ExecFile
	/**
	 * Who is working in a checkout right now. `dispose` asks it before removing
	 * anything and refuses a path a live session or subagent still has. Absent,
	 * the machine's own hold directory is read.
	 */
	holds?: WorkspaceHoldStore
}

const DEFAULT_BRANCH_PREFIX = 'namzu'

/**
 * The refusal creating a worktree reports when the checkout it was asked to
 * branch from does not own the Git directory it uses.
 *
 * `git worktree add` writes into the repository it runs in. When the Git
 * directory is reached through a link, or is a `cp -al` copy whose files are
 * hard links, those writes land in the checkout on the other end: the command
 * succeeds, the new checkout looks right, and the refs and object store being
 * changed belong to somebody else's repository. The message names what was
 * found and what to do about it, because this is read by a person whose
 * checkout is not what it appears to be.
 */
export class LinkedCheckoutError extends Error {
	override readonly name = 'LinkedCheckoutError'

	constructor(
		readonly repoRoot: string,
		readonly found: string,
	) {
		super(
			`The checkout ${repoRoot} is not a plain clone: ${found}. Creating a worktree in it would write into the repository it shares its Git directory with. Clone the repository again and work in that clone.`,
		)
	}
}

/** One safe branch component: no slash, no leading dot or hyphen, no Git syntax. */
function isBranchPrefix(value: string): boolean {
	return (
		/^[A-Za-z0-9_][A-Za-z0-9._-]{0,39}$/.test(value) &&
		!value.endsWith('.') &&
		!value.includes('..') &&
		!value.endsWith('.lock')
	)
}

export class GitWorktreeDriver implements WorkspaceBackendDriver {
	readonly kind = 'git-worktree' as const

	private readonly repoRoot: string
	private readonly worktreesDir: string
	private readonly log: Logger
	private readonly exec: ExecFile
	private readonly branchPrefix: string
	private readonly holds: WorkspaceHoldStore

	constructor(config: GitWorktreeDriverConfig) {
		this.repoRoot = resolve(config.repoRoot)
		this.worktreesDir = resolve(config.worktreesDir ?? defaultWorktreesDir(config.repoRoot))
		this.log = config.logger.child({ [SCOPE_ATTRIBUTE]: 'session/workspace/git-worktree' })
		this.exec = config.execFile ?? defaultExecFile
		this.holds = config.holds ?? new DiskWorkspaceHoldStore()
		const prefix = config.branchPrefix ?? DEFAULT_BRANCH_PREFIX
		if (!isBranchPrefix(prefix)) {
			throw new Error(
				'A worktree branch prefix must be 1 to 40 letters, digits, dots, underscores or hyphens, and must not start with a dot or hyphen.',
			)
		}
		this.branchPrefix = prefix
	}

	async create(params: CreateWorkspaceParams): Promise<WorkspaceRef> {
		const id = generateWorkspaceId()
		const label = params.label ?? id
		let repoRoot: string
		let worktreesDir: string
		let worktreePath: string
		try {
			repoRoot = await canonicalizeThroughExisting(this.repoRoot)
			worktreesDir = await canonicalizeThroughExisting(this.worktreesDir)
			const lexicalPath = resolve(worktreesDir, label)
			if (!isStrictDescendant(worktreesDir, lexicalPath)) {
				throw new Error(`Workspace label escapes the managed worktree directory: ${label}`)
			}
			worktreePath = await canonicalizeThroughExisting(lexicalPath)
			if (!isStrictDescendant(worktreesDir, worktreePath)) {
				throw new Error(
					`Workspace label resolves through a link outside the managed worktree directory: ${label}`,
				)
			}
			if (relative(worktreesDir, lexicalPath) !== relative(worktreesDir, worktreePath)) {
				throw new Error(
					`Workspace label resolves through a link to a different managed path: ${label}`,
				)
			}
		} catch (cause) {
			throw new WorkspaceBackendError({ op: 'create:ownership', kind: this.kind, cause })
		}

		// Before Git runs: a checkout that does not own the Git directory it
		// uses would have its new worktree registered in another repository.
		await assertSoleGitDirectory(repoRoot)

		const relativePath = relative(worktreesDir, worktreePath).split(sep).join('/')
		const branch = `${this.branchPrefix}/${relativePath}`

		// `--` belongs before caller-controlled positional arguments. Without it,
		// a base ref such as `--no-checkout` is accepted as a Git option and the
		// driver publishes a checkout containing only its `.git` link.
		const argv = ['-C', repoRoot, 'worktree', 'add', '-b', branch, '--', worktreePath]
		if (params.baseRef !== undefined) {
			argv.push(params.baseRef)
		}

		try {
			await this.exec('git', argv)
		} catch (cause) {
			// A non-zero exit here does not mean the worktree was not created.
			// `git worktree add` runs the repository's post-checkout hook AFTER
			// the checkout has completed, so a hook that fails — or that a
			// timeout kills — reports failure over a worktree that is finished
			// and usable. Treating the status as the answer throws away a good
			// checkout AND leaks it: the path stays registered, and the next
			// attempt fails differently, with "already exists".
			//
			// So the exit code is a hint and the repository is the evidence.
			// The bar is deliberately high: registered under this exact path
			// AND carrying the branch this call asked for. A registered path
			// alone can be a half-finished checkout, or somebody else's.
			if (!(await this.createdDespite(repoRoot, worktreePath, branch))) {
				throw new WorkspaceBackendError({ op: 'create', kind: this.kind, cause })
			}
			this.log.warn('git-worktree add reported failure but the worktree is present', {
				'namzu.session.branch': branch,
				'namzu.session.worktree_path': worktreePath,
				'namzu.session.cause': cause instanceof Error ? cause.message : String(cause),
			})
		}

		// The commit the checkout starts on, so a later look can tell a child that
		// committed from one that did not. Left out when it cannot be read: a ref
		// without it is always treated as changed.
		const baseCommit = await this.exec('git', ['-C', worktreePath, 'rev-parse', 'HEAD'])
			.then((r) => r.stdout.trim() || undefined)
			.catch(() => undefined)

		const meta: GitWorktreeBackendMeta = {
			backend: 'git-worktree',
			repoRoot,
			branch,
			worktreePath,
			...(baseCommit ? { baseCommit } : {}),
		}

		this.log.info('git-worktree created', {
			[NAMZU.SESSION_ID]: id,
			'namzu.session.branch': branch,
			'namzu.session.worktree_path': worktreePath,
		})
		return {
			id,
			meta,
			createdAt: new Date(),
		}
	}

	async branch(source: WorkspaceRef, params: BranchWorkspaceParams): Promise<WorkspaceRef> {
		// Branch from the source worktree's current branch. The source's
		// `meta.branch` is the ref we base off.
		const owned = await this.requireOwnedRef(source, 'branch')
		return this.create({ baseRef: owned.branch, label: params.label })
	}

	async dispose(ref: WorkspaceRef): Promise<void> {
		const owned = await this.requireOwnedRef(ref, 'dispose')
		const registered = await this.registeredEntry(owned, 'dispose:list')
		if (!registered) {
			this.log.debug('git-worktree already gone; dispose idempotent', {
				[NAMZU.SESSION_ID]: ref.id,
				'namzu.session.path': owned.worktreePath,
			})
			return
		}

		// A checkout another live process has open is not this call's to remove:
		// `worktree remove --force` would take that process's uncommitted files
		// with it. The refusal names the folder asked for and every folder its
		// holders work in, so a person can see which session to close.
		const holders = await this.liveHolders(owned.worktreePath)
		if (holders.length > 0) {
			this.log.info('git-worktree kept; another session has it', {
				[NAMZU.SESSION_ID]: ref.id,
				'namzu.session.path': owned.worktreePath,
				'namzu.session.holder_count': holders.length,
			})
			throw new WorkspaceInUseError(owned.worktreePath, holders)
		}

		// Tolerate missing directories per roadmap Risk #3 mitigation: the
		// broadcast-rollback compensating step calls dispose on partially
		// provisioned refs and must not propagate "already gone" errors. The
		// repository list, rather than an error-message regex, is the evidence:
		// an unavailable repository can contain the same "No such file" words.
		try {
			await this.exec('git', [
				'-C',
				owned.repoRoot,
				'worktree',
				'remove',
				owned.worktreePath,
				'--force',
			])
			this.log.info('git-worktree disposed', {
				[NAMZU.SESSION_ID]: ref.id,
				'namzu.session.path': owned.worktreePath,
			})
			// A branch still on its starting commit holds nothing, so it goes with
			// its checkout. Compare and delete under Git's ref lock: a branch that
			// advanced after the worktree listing must keep its new commits.
			if (owned.baseCommit !== undefined && registered.head === owned.baseCommit) {
				await this.exec('git', [
					'-C',
					owned.repoRoot,
					'update-ref',
					'--no-deref',
					'-d',
					`refs/heads/${owned.branch}`,
					owned.baseCommit,
				]).catch((cause) =>
					this.log.warn('git-worktree branch left behind', {
						'namzu.session.branch': owned.branch,
						'namzu.session.cause': cause instanceof Error ? cause.message : String(cause),
					}),
				)
			}
		} catch (cause) {
			// Two concurrent disposals can both observe the entry before one wins.
			// Re-read after failure and accept only repository evidence that the
			// exact owned branch/path pair is now absent.
			const nowRegistered = await this.registeredEntry(owned, 'dispose:recheck').catch(
				() => undefined,
			)
			if (nowRegistered === null) {
				this.log.debug('git-worktree already gone; dispose idempotent', {
					[NAMZU.SESSION_ID]: ref.id,
					'namzu.session.path': owned.worktreePath,
				})
				return
			}
			throw new WorkspaceBackendError({ op: 'dispose', kind: this.kind, cause })
		}
	}

	/**
	 * Who is working in `worktreePath` right now.
	 *
	 * A hold store that cannot be read is not a "nobody": answering that on a
	 * guess is how an in-use checkout gets deleted, so it refuses the removal
	 * and says what it could not read.
	 */
	private async liveHolders(worktreePath: string): Promise<readonly WorkspaceHold[]> {
		try {
			return await this.holds.holders(worktreePath)
		} catch (cause) {
			throw new WorkspaceBackendError({
				op: 'dispose:holders',
				kind: this.kind,
				cause: new Error(
					`The worktree ${worktreePath} was not removed: Namzu could not read who is working in it (${cause instanceof Error ? cause.message : String(cause)}).`,
				),
			})
		}
	}

	/**
	 * Did the worktree arrive despite the command reporting failure?
	 *
	 * Answers only for the branch this call created. A path registered
	 * without that branch is not this call's worktree — it is a leftover
	 * from a killed attempt, or a checkout somebody else owns, and the two
	 * are indistinguishable from here. Claiming either would mean handing
	 * a caller a workspace whose contents nobody vouched for, so both are
	 * left to surface as the failure they are.
	 *
	 * Any error while checking is itself a "no". This runs on a path that
	 * has already gone wrong once, and guessing optimistically there is how
	 * a recovery turns a bad situation into a wrong one.
	 */
	private async createdDespite(
		repoRoot: string,
		worktreePath: string,
		branch: string,
	): Promise<boolean> {
		try {
			const { stdout } = await this.exec('git', ['-C', repoRoot, 'worktree', 'list', '--porcelain'])
			const entry = parseWorktreeList(stdout, worktreePath)
			// `--porcelain` writes the branch as a full ref (`refs/heads/x`),
			// and `branch` here is the short name this call passed to `-b`.
			// Comparing them directly is a check that can never pass, which
			// would make this whole recovery path silently dead — the exact
			// shape it exists to catch.
			return entry?.branch === `refs/heads/${branch}`
		} catch {
			return false
		}
	}

	async inspect(ref: WorkspaceRef): Promise<WorkspaceInspection> {
		const owned = await this.requireOwnedRef(ref, 'inspect')
		let listStdout: string
		try {
			const result = await this.exec('git', [
				'-C',
				owned.repoRoot,
				'worktree',
				'list',
				'--porcelain',
			])
			listStdout = result.stdout
		} catch (cause) {
			throw new WorkspaceBackendError({ op: 'inspect:list', kind: this.kind, cause })
		}

		const entry = parseWorktreeList(listStdout, owned.worktreePath)
		if (!entry || entry.branch !== `refs/heads/${owned.branch}`) {
			return { exists: false, currentRef: owned.branch, isDirty: false }
		}

		let statusStdout: string
		try {
			const result = await this.exec('git', ['-C', owned.worktreePath, 'status', '--porcelain'])
			statusStdout = result.stdout
		} catch (cause) {
			throw new WorkspaceBackendError({ op: 'inspect:status', kind: this.kind, cause })
		}

		const baseCommit = owned.baseCommit
		return {
			exists: true,
			currentRef: entry.branch ?? entry.head ?? ref.meta.branch,
			isDirty: statusStdout.trim().length > 0,
			// Unknown (no recorded start, or HEAD unreadable) reads as "has commits".
			hasNewCommits: baseCommit === undefined || entry.head !== baseCommit,
		}
	}

	/**
	 * Turn persisted metadata back into an owned driver capability.
	 *
	 * A WorkspaceRef is recovery data, not authority to make this driver act on
	 * any worktree registered in the same repository. Existing links are
	 * resolved before the boundary is decided, and every Git call receives the
	 * canonical path that was checked. This closes static symlink escapes. It
	 * does not claim protection from a host process concurrently swapping path
	 * components or mount points; the Git CLI exposes no descriptor-relative
	 * removal primitive with which to make that guarantee.
	 */
	private async requireOwnedRef(ref: WorkspaceRef, op: string): Promise<GitWorktreeBackendMeta> {
		try {
			if (ref.meta.backend !== this.kind) {
				throw new Error(`Workspace backend ${ref.meta.backend} does not belong to ${this.kind}`)
			}

			const repoRoot = await canonicalizeThroughExisting(this.repoRoot)
			const refRepoRoot = await canonicalizeThroughExisting(ref.meta.repoRoot)
			if (refRepoRoot !== repoRoot) {
				throw new Error('Workspace reference belongs to a different repository')
			}

			const worktreesDir = await canonicalizeThroughExisting(this.worktreesDir)
			const worktreePath = await canonicalizeThroughExisting(ref.meta.worktreePath)
			if (!isStrictDescendant(worktreesDir, worktreePath)) {
				throw new Error('Workspace reference escapes the managed worktree directory')
			}

			const label = relative(worktreesDir, worktreePath).split(sep).join('/')
			// The prefix is whatever the host chose when the worktree was made, so
			// it may differ from the one set now. Ownership rests on the path and
			// on Git registering exactly this branch there, not on the prefix.
			const branch = ref.meta.branch
			const suffix = `/${label}`
			if (!branch.endsWith(suffix) || !isBranchPrefix(branch.slice(0, -suffix.length))) {
				throw new Error('Workspace reference branch does not match its managed path')
			}

			return {
				backend: 'git-worktree',
				repoRoot,
				branch,
				worktreePath,
				...(ref.meta.baseCommit ? { baseCommit: ref.meta.baseCommit } : {}),
			}
		} catch (cause) {
			throw new WorkspaceBackendError({ op: `${op}:ownership`, kind: this.kind, cause })
		}
	}

	private async registeredEntry(
		owned: GitWorktreeBackendMeta,
		op: string,
	): Promise<{ path: string; head?: string; branch?: string } | null> {
		let stdout: string
		try {
			const result = await this.exec('git', [
				'-C',
				owned.repoRoot,
				'worktree',
				'list',
				'--porcelain',
			])
			stdout = result.stdout
		} catch (cause) {
			throw new WorkspaceBackendError({ op, kind: this.kind, cause })
		}

		const entry = parseWorktreeList(stdout, owned.worktreePath)
		return entry?.branch === `refs/heads/${owned.branch}` ? entry : null
	}
}

/**
 * The entries of a Git directory that decide where a repository's state lives.
 *
 * A link on one of these hands that state to another directory, and Git run in
 * this checkout then writes through it. A link elsewhere — `hooks`, for
 * instance, which some setups point at a shared folder — changes nothing about
 * where the repository is, so it is left alone.
 */
const SHARED_STATE_ENTRIES = new Set([
	'HEAD',
	'ORIG_HEAD',
	'FETCH_HEAD',
	'MERGE_HEAD',
	'commondir',
	'config',
	'logs',
	'objects',
	'packed-refs',
	'refs',
	'worktrees',
])

/**
 * Refuse a checkout whose Git directory does not belong to it alone.
 *
 * `git worktree add` writes into the repository it runs in: the entry under
 * `<git dir>/worktrees`, the branch under `refs/heads`, and the checkout's own
 * files. That is correct only when the Git directory belongs to this checkout.
 * A `git-new-workdir` layout — a `.git` that is a link, or a directory whose
 * state entries are links into another repository — and a `cp -al` copy, whose
 * files are hard links to the originals, both hand Git a directory it does not
 * own: the command succeeds, the new checkout looks right, and the writes land
 * in the other repository, whose refs and object store are the ones changed.
 *
 * Runs before Git does, and judges the Git directory and its own entries only,
 * never the object store below them: `git clone --local` hard-links object
 * files by design and is an ordinary, independent clone. A checkout with no
 * `.git` at all is left to Git, which reports it better than this can.
 */
async function assertSoleGitDirectory(repoRoot: string): Promise<void> {
	const gitDir = join(repoRoot, '.git')
	const node = await lstat(gitDir).catch((cause) => {
		if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return undefined
		throw cause
	})
	if (node === undefined) return

	if (node.isSymbolicLink()) {
		const target = await readlink(gitDir).catch(() => undefined)
		throw new LinkedCheckoutError(
			repoRoot,
			`its .git is a symbolic link${target === undefined ? '' : ` to ${target}`}, so it uses another checkout's Git directory`,
		)
	}
	if (!node.isDirectory()) {
		const named = node.isFile() ? await firstLine(gitDir) : undefined
		throw new LinkedCheckoutError(
			repoRoot,
			`its .git is a file${named === undefined ? '' : ` (${named})`} naming another checkout's Git directory, not this checkout's own`,
		)
	}

	for (const name of await readdir(gitDir)) {
		const entryPath = join(gitDir, name)
		const entry = await lstat(entryPath)
		if (entry.isSymbolicLink() && SHARED_STATE_ENTRIES.has(name)) {
			const target = await readlink(entryPath).catch(() => undefined)
			throw new LinkedCheckoutError(
				repoRoot,
				`its .git/${name} is a symbolic link${target === undefined ? '' : ` to ${target}`}, so Git would write through it into another checkout`,
			)
		}
		if (entry.isFile() && entry.nlink > 1) {
			throw new LinkedCheckoutError(
				repoRoot,
				`its .git/${name} is one of ${entry.nlink} hard links, so another checkout holds the same file`,
			)
		}
	}
}

/** The first line of a small file, or `undefined` when it cannot be read. */
async function firstLine(path: string): Promise<string | undefined> {
	try {
		const handle = await open(path, 'r')
		try {
			const buffer = Buffer.alloc(512)
			const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
			return buffer.subarray(0, bytesRead).toString('utf8').split('\n', 1)[0]?.trim() || undefined
		} finally {
			await handle.close()
		}
	} catch {
		return undefined
	}
}

/** Resolve every existing path component, preserving only a missing suffix. */
async function canonicalizeThroughExisting(input: string): Promise<string> {
	let existing = resolve(input)
	const remainder: string[] = []

	for (;;) {
		try {
			const canonical = await realpath(existing)
			return resolve(canonical, ...remainder)
		} catch (cause) {
			const code = (cause as NodeJS.ErrnoException).code
			if (code !== 'ENOENT' && code !== 'ENOTDIR') throw cause
		}

		const parent = dirname(existing)
		if (parent === existing) return resolve(existing, ...remainder)
		remainder.unshift(basename(existing))
		existing = parent
	}
}

function isStrictDescendant(root: string, candidate: string): boolean {
	const rel = relative(root, candidate)
	return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Parses `git worktree list --porcelain` output, returning the record for
 * `worktreePath` or `null` when absent. Exported for tests.
 */
export function parseWorktreeList(
	stdout: string,
	worktreePath: string,
): { path: string; head?: string; branch?: string } | null {
	const blocks = stdout.split(/\n\n+/)
	for (const block of blocks) {
		const lines = block.split('\n').filter((l) => l.length > 0)
		let path: string | undefined
		let head: string | undefined
		let branch: string | undefined
		for (const line of lines) {
			if (line.startsWith('worktree ')) path = line.slice('worktree '.length)
			else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length)
			else if (line.startsWith('branch ')) branch = line.slice('branch '.length)
		}
		if (path === worktreePath) {
			return {
				path,
				...(head !== undefined && { head }),
				...(branch !== undefined && { branch }),
			}
		}
	}
	return null
}

/**
 * `<NAMZU_HOME>/projects/<slug>/worktrees/` for a repository: the project's
 * slug, or its hashed form when `project.json` under the plain slug belongs
 * to a different directory (the rule `ensureProject` applies).
 */
export function defaultWorktreesDir(repoRoot: string): string {
	let cwd: string
	try {
		cwd = realpathSync(repoRoot)
	} catch {
		cwd = resolve(repoRoot)
	}
	const home = resolveNamzuHome()
	let slug = slugForCwd(cwd)
	try {
		const document = JSON.parse(
			readFileSync(join(home, 'projects', slug, 'project.json'), 'utf8'),
		) as { cwd?: unknown }
		if (document.cwd !== cwd) slug = hashedSlugForCwd(cwd)
	} catch {
		// No project document yet: the plain slug is the project's.
	}
	return join(home, 'projects', slug, 'worktrees')
}
