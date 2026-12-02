/**
 * Git, run the way a download from a stranger has to be.
 *
 * The system `git` is started with `execFile`-style arguments (never a shell),
 * in an environment with every `GIT_*` variable removed and these set: no
 * system or global Git configuration, no terminal prompt, no askpass program, ssh in batch mode with host keys
 * checked, protocols limited to https and ssh (file only when a test says so),
 * and LFS content never downloaded. The command line adds: no credential
 * helper, no hooks, no
 * fsmonitor, links checked out as plain files, `ext::` refused, and every
 * object checked on receipt. Credentials are whatever the person's own Git
 * is set up with; a prompt cannot appear.
 *
 * A run is stopped after a timeout (120 s, or NAMZU_PLUGIN_GIT_TIMEOUT_MS up
 * to 600 s) by killing its whole process group, or its process tree on
 * Windows, and its result is given only once Git has really ended (or five
 * seconds after the kill). The folder it writes into is measured while it
 * runs and the run is stopped past 512 MiB or 100,000 files. Output is kept
 * to 1 MiB. Git runs in a group of its own, which a Ctrl+C at the terminal
 * does not reach, so the process stops every live Git and removes the folder it
 * was filling when it is told to stop by SIGINT, SIGTERM or SIGHUP, and when it
 * exits.
 */

import { type SpawnOptions, execFile, spawn } from 'node:child_process'
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	rmSync,
} from 'node:fs'
import { isIP } from 'node:net'
import { dirname, join } from 'node:path'

import { checkedAddresses, proxyConfigured } from '@namzu/sdk'

import {
	EXIT_DATAERR,
	EXIT_FAIL,
	EXIT_NOINPUT,
	EXIT_UNAVAILABLE,
	EXIT_UNTRUSTED,
	EXIT_USAGE,
} from '../../../exit-codes.js'
import type { PolicyEntry } from './policy.js'
import { gitUrlProblem, isCommitId, repoPathProblem } from './source.js'

/** A fetch that did not work, with the exit status it maps to and a sentence for a person. */
export class FetchError extends Error {
	override readonly name = 'FetchError'
	constructor(
		readonly code: number,
		message: string,
		readonly kind: string,
	) {
		super(message)
	}
}

/** What a fetch throws when its signal aborted: a stop the person asked for is not a failure to explain. */
export function cancelledFetch(): FetchError {
	return new FetchError(EXIT_FAIL, 'Cancelled.', 'cancelled')
}

export const DEFAULT_GIT_TIMEOUT_MS = 120_000
export const MAX_GIT_TIMEOUT_MS = 600_000
export const GIT_OUTPUT_CAP = 1024 * 1024
/** Most a repository may write into its folder while it is being fetched, `.git` included. */
export const GIT_WRITE_MAX_BYTES = 512 * 1024 * 1024
export const GIT_WRITE_MAX_FILES = 100_000
/** How often the folder is measured, and how long after a kill the result is given without waiting for Git. */
export const GIT_WATCH_MS = 1000
export const GIT_KILL_GRACE_MS = 5000

/** The timeout from the environment, clamped; anything unreadable is the default. */
export function gitTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
	const raw = env.NAMZU_PLUGIN_GIT_TIMEOUT_MS
	if (raw === undefined || !/^\d+$/.test(raw)) return DEFAULT_GIT_TIMEOUT_MS
	const value = Number(raw)
	if (!Number.isSafeInteger(value) || value < 1) return DEFAULT_GIT_TIMEOUT_MS
	return Math.min(value, MAX_GIT_TIMEOUT_MS)
}

export interface GitRun {
	readonly code: number | null
	readonly stdout: string
	readonly stderr: string
	readonly timedOut: boolean
	/** The `git` program was not found. */
	readonly missing: boolean
	/** The run was stopped because its folder grew past the limits. */
	readonly oversize?: boolean
}

export interface GitRunOptions {
	readonly cwd?: string
	readonly env: NodeJS.ProcessEnv
	readonly timeoutMs: number
	/** A folder the run writes into: measured while it runs, the run is stopped past the limits. */
	readonly watch?: { readonly dir: string; readonly maxBytes: number; readonly maxFiles: number }
	/** Stops the run (the process tree is killed) when it aborts. */
	readonly signal?: AbortSignal
}

export type GitRunner = (args: readonly string[], options: GitRunOptions) => Promise<GitRun>

export interface FetchOptions {
	/** Test only: let `file://` and plain-path repositories be cloned. Never set by a command. */
	readonly allowFileProtocol?: boolean
	/** Test only: where a remote address really points. */
	readonly rewriteUrl?: (url: string) => string
	/** Test only: plain `http://127.0.0.1` for the fake server of a catalog or archive. */
	readonly allowLoopbackHttp?: boolean
	/** Test only: replaces `fetch`. */
	readonly fetchImpl?: typeof fetch
	/** Test only: how a host name becomes addresses for the private-address check. */
	readonly resolve?: (hostname: string, signal?: AbortSignal) => Promise<readonly string[]>
	/** Test only: whether web requests go through a proxy; read from the environment when absent. */
	readonly proxied?: boolean
	/**
	 * The marketplace block list. A download checks every address it is sent to against it. Git is
	 * never allowed to follow an HTTP redirect, since its own hops cannot be checked.
	 */
	readonly blockedMarketplaces?: readonly PolicyEntry[]
	readonly timeoutMs?: number
	/** The person asked to stop: Git is killed, a download is dropped, nothing is kept. */
	readonly signal?: AbortSignal
	readonly runner?: GitRunner
	readonly env?: NodeJS.ProcessEnv
}

export interface RunnerDeps {
	readonly spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildLike
	readonly killTree?: (pid: number) => void | Promise<void>
	readonly sizeOf?: (dir: string, maxFiles: number) => { bytes: number; files: number }
	readonly setTimeout?: (fn: () => void, ms: number) => unknown
	readonly clearTimeout?: (handle: unknown) => void
	readonly platform?: NodeJS.Platform
}

export interface ChildLike {
	readonly pid?: number
	readonly stdout: { on(event: 'data', fn: (chunk: Buffer | string) => void): unknown } | null
	readonly stderr: { on(event: 'data', fn: (chunk: Buffer | string) => void): unknown } | null
	on(event: 'error', fn: (error: NodeJS.ErrnoException) => void): unknown
	on(event: 'close', fn: (code: number | null) => void): unknown
	kill(signal?: NodeJS.Signals): unknown
}

/** Stop a process and everything it started: the group on POSIX, the tree on Windows. */
function killProcessTree(pid: number, platform: NodeJS.Platform): void | Promise<void> {
	if (platform === 'win32') {
		return new Promise<void>((resolve) => {
			execFile(
				join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
				['/PID', String(pid), '/T', '/F'],
				{ windowsHide: true, timeout: 5000 },
				() => resolve(),
			)
		})
	}
	try {
		process.kill(-pid, 'SIGKILL')
	} catch {
		try {
			process.kill(pid, 'SIGKILL')
		} catch {
			// Already gone.
		}
	}
}

/** The bytes and files under a folder, stopping once `maxFiles` is passed. */
export function measureFolder(dir: string, maxFiles: number): { bytes: number; files: number } {
	let bytes = 0
	let files = 0
	const walk = (path: string): void => {
		let entries: import('node:fs').Dirent[]
		try {
			entries = readdirSync(path, { withFileTypes: true })
		} catch {
			return
		}
		for (const entry of entries) {
			if (files > maxFiles) return
			const child = join(path, entry.name)
			if (entry.isDirectory()) walk(child)
			else {
				files += 1
				try {
					bytes += lstatSync(child).size
				} catch {
					// Gone meanwhile.
				}
			}
		}
	}
	walk(dir)
	return { bytes, files }
}

interface LiveGit {
	readonly kill: () => void
	readonly dir: string | undefined
}

const live = new Map<number, LiveGit>()
let hooked = false

/** Stop every Git this process started and remove the folders they were filling. */
export function stopLiveGits(): void {
	for (const [pid, entry] of [...live]) {
		try {
			entry.kill()
		} catch {
			// Already gone.
		}
		live.delete(pid)
		if (entry.dir !== undefined) {
			try {
				rmSync(entry.dir, { recursive: true, force: true })
			} catch {
				// Left for `namzu plugin prune`.
			}
		}
	}
}

const HOOK_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

function onSignal(signal: NodeJS.Signals): void {
	stopLiveGits()
	unhook()
	// Another listener (a command that answers the signal itself) keeps the process; otherwise end as the signal would have.
	if (process.listenerCount(signal) === 0) process.kill(process.pid, signal)
}
const signalListeners = {
	SIGINT: () => onSignal('SIGINT'),
	SIGTERM: () => onSignal('SIGTERM'),
	SIGHUP: () => onSignal('SIGHUP'),
} as const

function hook(): void {
	if (hooked) return
	hooked = true
	process.on('exit', stopLiveGits)
	for (const signal of HOOK_SIGNALS) process.on(signal, signalListeners[signal])
}

function unhook(): void {
	if (!hooked) return
	hooked = false
	process.removeListener('exit', stopLiveGits)
	for (const signal of HOOK_SIGNALS) process.removeListener(signal, signalListeners[signal])
}

/** The runner that starts the system `git`. Its parts can be replaced so a test never needs a real process or a real clock. */
export function createGitRunner(deps: RunnerDeps = {}): GitRunner {
	const platform = deps.platform ?? process.platform
	const start =
		deps.spawn ??
		((command, args, options) => spawn(command, [...args], options) as unknown as ChildLike)
	const kill = deps.killTree ?? ((pid: number) => killProcessTree(pid, platform))
	const later = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms))
	const cancel = deps.clearTimeout ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout))
	const sizeOf = deps.sizeOf ?? measureFolder
	return (args, options) =>
		new Promise<GitRun>((resolve) => {
			let stdout = ''
			let stderr = ''
			let done = false
			let timedOut = false
			let oversize = false
			let stopping = false
			let watcher: unknown
			let grace: unknown
			let pid: number | undefined
			const finish = (code: number | null, missing = false): void => {
				if (done) return
				done = true
				cancel(timer)
				if (watcher !== undefined) cancel(watcher)
				if (grace !== undefined) cancel(grace)
				options.signal?.removeEventListener('abort', stop)
				if (pid !== undefined) {
					live.delete(pid)
					if (live.size === 0) unhook()
				}
				resolve({ code, stdout, stderr, timedOut, missing, ...(oversize ? { oversize } : {}) })
			}
			// Kill, then give the result once Git has really ended: its files are still being written until then.
			const stop = (): void => {
				if (stopping) return
				stopping = true
				if (child.pid === undefined) {
					child.kill('SIGKILL')
					finish(null)
					return
				}
				void Promise.resolve(kill(child.pid)).then(() => {
					if (!done) grace = later(() => finish(null), GIT_KILL_GRACE_MS)
				})
			}
			const child = start('git', args, {
				...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
				env: options.env,
				shell: false,
				detached: platform !== 'win32',
				windowsHide: true,
				stdio: ['ignore', 'pipe', 'pipe'],
			})
			if (options.signal?.aborted) stop()
			else options.signal?.addEventListener('abort', stop, { once: true })
			const take = (current: string, chunk: Buffer | string): string =>
				current.length >= GIT_OUTPUT_CAP
					? current
					: (current + String(chunk)).slice(0, GIT_OUTPUT_CAP)
			child.stdout?.on('data', (chunk) => {
				stdout = take(stdout, chunk)
			})
			child.stderr?.on('data', (chunk) => {
				stderr = take(stderr, chunk)
			})
			child.on('error', (error) => {
				if (error.code === 'ENOENT') finish(null, true)
				else {
					stderr = take(stderr, error.message)
					finish(null)
				}
			})
			child.on('close', (code) => finish(code))
			const timer = later(() => {
				timedOut = true
				stop()
			}, options.timeoutMs)
			if (child.pid !== undefined) {
				pid = child.pid
				const childPid = child.pid
				live.set(childPid, {
					kill: () => void kill(childPid),
					dir: options.watch?.dir,
				})
				hook()
			}
			const watch = options.watch
			if (watch !== undefined) {
				const poll = (): void => {
					if (done || stopping) return
					const size = sizeOf(watch.dir, watch.maxFiles)
					if (size.bytes > watch.maxBytes || size.files > watch.maxFiles) {
						oversize = true
						stop()
						return
					}
					watcher = later(poll, GIT_WATCH_MS)
				}
				watcher = later(poll, GIT_WATCH_MS)
			}
		})
}

const defaultRunner = createGitRunner()

/** The environment git runs in: the person's own, with every `GIT_*` variable removed and ours set. */
export function gitEnvironment(
	base: NodeJS.ProcessEnv,
	allowFile: boolean,
	platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {}
	for (const [key, value] of Object.entries(base))
		if (value !== undefined && !/^GIT_/i.test(key)) env[key] = value
	env.GIT_TERMINAL_PROMPT = '0'
	env.GIT_ASKPASS = ''
	env.SSH_ASKPASS = ''
	env.SSH_ASKPASS_REQUIRE = 'never'
	env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes'
	env.GIT_ALLOW_PROTOCOL = allowFile ? 'https:ssh:file' : 'https:ssh'
	// The person's own Git configuration (system, global, XDG) is not read: an `insteadOf` rule
	// could send a clone elsewhere, a credential helper or a filter driver would run a program.
	// ssh still finds the person's keys through HOME and the agent.
	env.GIT_CONFIG_NOSYSTEM = '1'
	env.GIT_CONFIG_GLOBAL = platform === 'win32' ? 'NUL' : '/dev/null'
	env.GIT_LFS_SKIP_SMUDGE = '1'
	env.GIT_OPTIONAL_LOCKS = '0'
	env.LC_ALL = 'C'
	env.LANG = 'C'
	return env
}

/** The `-c` settings every run carries. */
export function gitSettings(
	allowFile: boolean,
	platform: NodeJS.Platform = process.platform,
): string[] {
	const nullDevice = platform === 'win32' ? 'NUL' : '/dev/null'
	const settings = [
		`core.hooksPath=${nullDevice}`,
		'core.fsmonitor=false',
		'core.symlinks=false',
		'protocol.ext.allow=never',
		`protocol.file.allow=${allowFile ? 'always' : 'never'}`,
		'transfer.fsckObjects=true',
		'fetch.fsckObjects=true',
		'receive.fsckObjects=true',
		'submodule.recurse=false',
		'fetch.recurseSubmodules=false',
		'core.autocrlf=false',
		// Empty resets the list: no credential helper runs, whatever a configuration file says.
		'credential.helper=',
		// A redirect from the first request would send Git to an address nothing here has checked.
		'http.followRedirects=false',
	]
	return settings.flatMap((setting) => ['-c', setting])
}

/** The host a remote Git address names (https, ssh or the scp form), or `undefined` for a path. */
function gitHostOf(url: string): string | undefined {
	const scp = /^[^@/\s]+@([^:/\s]+):/.exec(url)
	if (scp !== null && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) return scp[1]
	if (!/^(https|ssh):\/\//i.test(url)) return undefined
	try {
		return new URL(url).hostname
	} catch {
		return undefined
	}
}

/** What stops a remote's name being resolved a second time: extra `-c` settings and an ssh option string. */
export interface GitPin {
	readonly settings: readonly string[]
	readonly sshOptions: string
}

/**
 * Make Git connect to the addresses that were checked. https gets `http.curloptResolve`
 * (the name stays in the URL, so TLS and `Host` are unchanged); ssh gets `HostName` set to the
 * first checked address with `HostKeyAlias` keeping the known-hosts lookup on the name.
 * A host written as an address, or one with nothing checked (a proxy resolves it), needs none.
 */
export function gitPinFor(
	url: string,
	host: string,
	addresses: readonly string[],
): GitPin | undefined {
	if (addresses.length === 0 || isIP(host.replace(/^\[|\]$/g, '')) !== 0) return undefined
	const https = /^https:\/\//i.test(url)
	let port = ''
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
		try {
			port = new URL(url).port
		} catch {
			return undefined
		}
	}
	if (https)
		return {
			settings: ['-c', `http.curloptResolve=${host}:${port || '443'}:${addresses.join(',')}`],
			sshOptions: '',
		}
	const first = addresses[0] as string
	const alias = port !== '' && port !== '22' ? `[${host}]:${port}` : host
	return { settings: [], sshOptions: ` -o HostName=${first} -o HostKeyAlias=${alias}` }
}

function hostOf(url: string): string {
	const scp = /^[^@/]+@([^:/]+):/.exec(url)
	if (scp !== null) return scp[1] as string
	try {
		return new URL(url).hostname
	} catch {
		return 'that host'
	}
}

/** Git's and the hosts' own words for a missing repository; a bare "not found" or "404" is not enough, an object id or a path can spell both. */
const NOT_FOUND =
	/Repository not found|repository '[^']*' (not found|does not exist)|does not appear to be a git repository|(returned error|HTTP\/[\d.]+|status( code)?):? 404|\b404 Not Found/i

/** The sentence and exit status for a git run that failed. */
export function explainGitFailure(run: GitRun, url: string, timeoutMs: number): FetchError {
	if (run.missing)
		return new FetchError(
			EXIT_UNAVAILABLE,
			'Git is needed for this address. Install Git and run the command again.',
			'git-missing',
		)
	if (run.oversize)
		return new FetchError(
			EXIT_DATAERR,
			`The repository is larger than Namzu takes (more than ${GIT_WRITE_MAX_BYTES / (1024 * 1024)} MiB or ${GIT_WRITE_MAX_FILES} files), so it was stopped and nothing was taken from it.`,
			'too-large',
		)
	if (run.timedOut)
		return new FetchError(
			EXIT_UNAVAILABLE,
			`Git took longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Try again, or raise NAMZU_PLUGIN_GIT_TIMEOUT_MS (at most 600000).`,
			'timeout',
		)
	const text = run.stderr
	// First, so that a failed integrity check wins: its lines carry object ids and paths that
	// can spell "404" or "not found", and a clean-up line after the abort can say the same.
	if (
		/fsck|bad object|corrupt|object .* is (broken|invalid)|invalid .* in (commit|tree)/i.test(text)
	)
		return new FetchError(
			EXIT_DATAERR,
			'The repository failed Git’s integrity checks, so nothing was taken from it.',
			'fsck',
		)
	if (
		/could not read (Username|Password)|terminal prompts disabled|Authentication failed|Permission denied \(publickey|Host key verification failed|no (supported )?authentication/i.test(
			text,
		)
	)
		return new FetchError(
			EXIT_NOINPUT,
			`Repository not found or not accessible: ${hostOf(url)} asked for a sign-in. Namzu uses your own Git setup and cannot ask for a password.`,
			'auth',
		)
	if (
		/Remote branch .* not found|couldn't find remote ref|not our ref|did not match any|invalid reference|reference is not a tree|unadvertised object/i.test(
			text,
		)
	)
		return new FetchError(
			EXIT_NOINPUT,
			'That branch, tag or commit does not exist in the repository.',
			'ref',
		)
	if (NOT_FOUND.test(text))
		return new FetchError(
			EXIT_NOINPUT,
			'Repository not found or not accessible. Check the address, and that your own Git setup may read it.',
			'not-found',
		)
	if (
		/Could not resolve host|Failed to connect|Connection (timed out|refused|reset)|Network is unreachable|unable to access|Could not resolve hostname|Operation timed out/i.test(
			text,
		)
	)
		return new FetchError(EXIT_UNAVAILABLE, `Could not reach ${hostOf(url)}.`, 'network')
	if (/protocol .* is not allowed|transport .* not allowed/i.test(text))
		return new FetchError(EXIT_DATAERR, 'That kind of address is not allowed.', 'protocol')
	const first = text
		.split('\n')
		.map((line) => line.trim())
		.find((line) => line !== '')
	return new FetchError(
		EXIT_FAIL,
		`Git could not fetch the repository${
			first !== undefined
				? ` (${[...first]
						.map((c) => (c.charCodeAt(0) < 32 ? ' ' : c))
						.join('')
						.slice(0, 200)})`
				: ''
		}.`,
		'git',
	)
}

export interface CloneRequest {
	readonly url: string
	readonly ref?: string
	/** The commit the result must be at. Fetched by id, so a moved branch cannot satisfy it. */
	readonly sha?: string
	readonly sparsePaths?: readonly string[]
	/** A folder that does not exist yet, or is empty. */
	readonly dest: string
}

export interface CloneResult {
	readonly commit: string
	/** Files that are Git LFS pointers: their content was not downloaded. */
	readonly lfsPointers: number
	/** Submodules the repository lists: none was downloaded. */
	readonly submodules: number
}

class Git {
	readonly env: NodeJS.ProcessEnv
	readonly settings: string[]
	readonly timeoutMs: number
	readonly runner: GitRunner
	constructor(
		readonly options: FetchOptions,
		readonly dest: string,
		pin?: GitPin,
	) {
		const allowFile = options.allowFileProtocol === true
		const env = gitEnvironment(options.env ?? process.env, allowFile)
		if (pin !== undefined && pin.sshOptions !== '')
			env.GIT_SSH_COMMAND = `${env.GIT_SSH_COMMAND ?? 'ssh'}${pin.sshOptions}`
		this.env = env
		this.settings = [...gitSettings(allowFile, process.platform), ...(pin?.settings ?? [])]
		this.timeoutMs = options.timeoutMs ?? gitTimeoutMs(options.env ?? process.env)
		this.runner = options.runner ?? defaultRunner
	}
	async run(args: readonly string[], url: string, cwd?: string): Promise<GitRun> {
		const run = await this.runner([...this.settings, ...args], {
			...(cwd !== undefined ? { cwd } : {}),
			env: this.env,
			timeoutMs: this.timeoutMs,
			watch: { dir: this.dest, maxBytes: GIT_WRITE_MAX_BYTES, maxFiles: GIT_WRITE_MAX_FILES },
			...(this.options.signal !== undefined ? { signal: this.options.signal } : {}),
		})
		if (this.options.signal?.aborted) throw cancelledFetch()
		if (run.code !== 0) throw explainGitFailure(run, url, this.timeoutMs)
		return run
	}
}

const LFS_HEADER = 'version https://git-lfs.github.com/spec/v1'

/** Count files that are Git LFS pointers (small, starting with the pointer header). */
export function countLfsPointers(root: string): number {
	let count = 0
	let seen = 0
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === '.git') continue
			const path = join(dir, entry.name)
			if (entry.isDirectory()) walk(path)
			else if (entry.isFile()) {
				if (++seen > 50_000) return
				try {
					const stat = lstatSync(path)
					if (stat.size < 20 || stat.size > 1024) continue
					const fd = openSync(path, 'r')
					try {
						const head = Buffer.alloc(LFS_HEADER.length)
						readSync(fd, head, 0, head.length, 0)
						if (head.toString('utf8') === LFS_HEADER) count += 1
					} finally {
						closeSync(fd)
					}
				} catch {
					// A file that cannot be read is not counted.
				}
			}
		}
	}
	try {
		walk(root)
	} catch {
		// A tree that cannot be walked has no counted pointers.
	}
	return count
}

/**
 * Clone a repository into `request.dest`, shallow when it can be, never
 * running anything from it and never fetching its submodules or LFS content.
 * A pinned `sha` is fetched by id and checked. Refusals are {@link FetchError}.
 */
export async function cloneRepository(
	request: CloneRequest,
	options: FetchOptions = {},
): Promise<CloneResult> {
	if (options.signal?.aborted) throw cancelledFetch()
	const allowFile = options.allowFileProtocol === true
	const problem = gitUrlProblem(request.url, allowFile)
	if (problem !== undefined)
		throw new FetchError(
			EXIT_USAGE,
			`${hostOf(request.url)} cannot be used: ${problem}.`,
			'address',
		)
	let pin: GitPin | undefined
	if (!allowFile) {
		// The host is resolved and judged the way a download's is: a name that points inside the
		// machine reaches it just as an address written out would. Git is then told to connect to
		// those addresses, so it does not resolve the name again (DNS rebinding).
		const host = gitHostOf(request.url)
		const checked =
			host === undefined
				? undefined
				: await checkedAddresses(host, {
						...(options.resolve !== undefined ? { resolve: options.resolve } : {}),
						// Only Git over https goes through a proxy; ssh resolves the name on this machine.
						proxied: /^https:\/\//i.test(request.url)
							? (options.proxied ?? proxyConfigured(options.env ?? process.env, host))
							: false,
						...(options.signal !== undefined ? { signal: options.signal } : {}),
					})
		if (options.signal?.aborted) throw cancelledFetch()
		const where = checked?.problem
		if (host !== undefined && checked !== undefined)
			pin = gitPinFor(request.url, host, checked.addresses)
		if (where !== undefined)
			throw new FetchError(
				EXIT_UNTRUSTED,
				`${host} was not used: ${where}. Namzu does not clone from inside this computer's own network.`,
				'private-address',
			)
	}
	const sparse = request.sparsePaths ?? []
	for (const path of sparse) {
		const bad = repoPathProblem(path)
		if (bad !== undefined) throw new FetchError(EXIT_USAGE, bad, 'path')
	}
	const url = options.rewriteUrl?.(request.url) ?? request.url
	const git = new Git(options, request.dest, pin)
	const byId =
		request.sha ?? (request.ref !== undefined && isCommitId(request.ref) ? request.ref : undefined)
	const filter = sparse.length > 0 ? ['--filter=blob:none'] : []
	mkdirSync(request.dest, { recursive: true, mode: 0o700 })
	if (byId !== undefined) {
		await git.run(['init', '--quiet'], request.url, request.dest)
		await git.run(['remote', 'add', 'origin', '--', url], request.url, request.dest)
		if (sparse.length > 0)
			await git.run(
				['sparse-checkout', 'set', '--cone', '--', ...sparse],
				request.url,
				request.dest,
			)
		await git.run(
			['fetch', '--depth', '1', '--no-tags', '--no-recurse-submodules', ...filter, 'origin', byId],
			request.url,
			request.dest,
		)
		await git.run(['checkout', '--quiet', '--detach', 'FETCH_HEAD'], request.url, request.dest)
	} else {
		await git.run(
			[
				'clone',
				'--quiet',
				'--depth',
				'1',
				'--no-tags',
				'--single-branch',
				'--no-recurse-submodules',
				...(request.ref !== undefined ? ['--branch', request.ref] : []),
				...(sparse.length > 0 ? [...filter, '--sparse'] : []),
				'--',
				url,
				request.dest,
			],
			request.url,
			// Inside the staging folder, never the folder Namzu was started in.
			dirname(request.dest),
		)
		if (sparse.length > 0)
			await git.run(
				['sparse-checkout', 'set', '--cone', '--', ...sparse],
				request.url,
				request.dest,
			)
	}
	const head = await git.run(['rev-parse', 'HEAD'], request.url, request.dest)
	const commit = head.stdout.trim()
	if (!isCommitId(commit))
		throw new FetchError(EXIT_FAIL, 'Git did not say which commit it fetched.', 'git')
	if (request.sha !== undefined && commit !== request.sha.toLowerCase())
		throw new FetchError(
			EXIT_DATAERR,
			`The repository is at ${commit.slice(0, 7)}, not the commit ${request.sha.slice(0, 7)} it is pinned to. Nothing was taken from it.`,
			'pin',
		)
	let submodules = 0
	try {
		const files = await git.run(['ls-files', '--stage'], request.url, request.dest)
		submodules = files.stdout.split('\n').filter((line) => line.startsWith('160000 ')).length
	} catch {
		// A listing that fails counts none.
	}
	if (submodules === 0 && existsSync(join(request.dest, '.gitmodules'))) {
		try {
			submodules = (
				readFileSync(join(request.dest, '.gitmodules'), 'utf8').match(/^\s*\[submodule /gm) ?? []
			).length
		} catch {
			// Unreadable: not counted.
		}
	}
	return { commit, lfsPointers: countLfsPointers(request.dest), submodules }
}
