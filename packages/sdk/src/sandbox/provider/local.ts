import { spawn, spawnSync } from 'node:child_process'
import { constants, accessSync, existsSync, realpathSync } from 'node:fs'
import { readFile as fsReadFile, open, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, parse, resolve } from 'node:path'
import { NAMZU } from '../../constants/telemetry/index.js'
import { SCOPE_ATTRIBUTE } from '../../utils/log/types.js'
import { attributeSandboxFailure } from '../denial.js'
import { SandboxLimitError } from '../limit-error.js'

import {
	SANDBOX_DEFAULT_TIMEOUT_MS,
	SANDBOX_KILL_GRACE_MS,
	SANDBOX_MAX_OUTPUT_BYTES,
	SANDBOX_SAFE_ENV_KEYS,
	SANDBOX_TEMP_DIR_PREFIX,
} from '../../constants/sandbox/index.js'
// The process-tree kill lives in its own leaf now: the background job
// registry needs the same one, and a near-copy would reproduce in the copy
// every bug the original's comment was written to record.
import { killTree } from '../../process/kill-tree.js'
import { SESSION_CHILD_ENV } from '../../process/session-child.js'
import { atomicWriteResolvedFile } from '../../tools/builtins/atomic-write-file.js'
import { withSafeGitConfig } from '../../tools/git-config-env.js'
import { resolveWithinAny, resolveWithinAnyReal } from '../../tools/paths.js'
import type { SandboxId } from '../../types/ids/index.js'
import type {
	Sandbox,
	SandboxCreateConfig,
	SandboxDestroyOptions,
	SandboxDetachedProcess,
	SandboxEnvironment,
	SandboxExecOptions,
	SandboxExecResult,
	SandboxFileEntry,
	SandboxIsolationControl,
	SandboxProvider,
	SandboxReadFileOptions,
	SandboxSpawnOptions,
	SandboxStatus,
	SandboxWalkFilesOptions,
} from '../../types/sandbox/index.js'
import { subscribeToAbort } from '../../utils/abort.js'
import { generateSandboxId } from '../../utils/id.js'
import type { Logger } from '../../utils/logger.js'
import { withNodeOnPath } from '../../utils/node-on-path.js'
import {
	WINDOWS_CORE_ENV_KEYS,
	applyEnvironmentOverrides,
	pickEnvironmentEntries,
	setEnvironmentEntry,
} from '../../utils/process-environment.js'
import { createTempDir, resolveTempBase } from '../../utils/temp.js'
import { refuseExecStdin } from '../exec-stdin.js'
import { walkFilesLocally } from '../file-walk.js'
import { assertIsolation, describeIsolation } from '../isolation.js'
import type { PtyLoader } from '../terminal.js'

// ---------------------------------------------------------------------------
// Platform detection
// ---------------------------------------------------------------------------

/**
 * Flags the Linux tier spawns under. Kept next to the probe so detection
 * tests the isolation that will actually be applied, not a weaker subset.
 */
const LINUX_UNSHARE_FLAGS = ['--mount', '--pid', '--fork', '--map-root-user', '--net']

const SPAWN_PROBE_SENTINEL = 'namzu-sandbox-spawn-probe'
const BWRAP_INFO_FD = 3
const BWRAP_BLOCK_FD = 4

interface SpawnProbeObservation {
	readonly error?: unknown
	readonly status: number | null
	readonly signal: NodeJS.Signals | null
	readonly stdout: string | null
}

/**
 * A wrapper is usable only when the same direct-spawn shape as a real command
 * can execute and carry its output back through a pipe.
 *
 * Checking only the exit status is insufficient: a host policy can let a
 * shell launch a namespace helper while refusing or partially virtualising a
 * direct `spawn()` of that helper. In that state the old shell-string probe
 * selected the tier, but production commands returned exit zero with empty
 * output. Treat a spawn error, signal, or damaged pipe as an unavailable tier.
 */
export function acceptsSandboxSpawnProbe(observation: SpawnProbeObservation): boolean {
	return (
		observation.error === undefined &&
		observation.status === 0 &&
		observation.signal === null &&
		observation.stdout === SPAWN_PROBE_SENTINEL
	)
}

function probeSandboxSpawn(command: string, wrapperArgs: readonly string[]): boolean {
	const observation = spawnSync(
		command,
		[
			...wrapperArgs,
			'--',
			process.execPath,
			'-e',
			`process.stdout.write(${JSON.stringify(SPAWN_PROBE_SENTINEL)})`,
		],
		{
			encoding: 'utf8',
			timeout: 5_000,
		},
	)
	return acceptsSandboxSpawnProbe(observation)
}

function readBwrapChildPid(value: string): number | undefined {
	try {
		const record = JSON.parse(value) as { readonly 'child-pid'?: unknown }
		const pid = record['child-pid']
		return typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined
	} catch {
		return undefined
	}
}

/** The bwrap tier is usable only if its child can be addressed after startup. */
function probeBwrapSpawn(command: string, wrapperArgs: readonly string[]): boolean {
	const observation = spawnSync(
		command,
		[
			...wrapperArgs,
			'--info-fd',
			String(BWRAP_INFO_FD),
			'--block-fd',
			String(BWRAP_BLOCK_FD),
			'--',
			process.execPath,
			'-e',
			`process.stdout.write(${JSON.stringify(SPAWN_PROBE_SENTINEL)})`,
		],
		{
			encoding: 'utf8',
			timeout: 5_000,
			// `/dev/null` proves the option is accepted and lets the synchronous
			// probe proceed. Production supplies a live pipe and releases it only
			// after the info record establishes ownership of the inner namespace.
			stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'ignore'],
		},
	)
	const status = observation.output?.[BWRAP_INFO_FD]
	return (
		acceptsSandboxSpawnProbe(observation) &&
		typeof status === 'string' &&
		readBwrapChildPid(status) !== undefined
	)
}

const TRUSTED_WRAPPER_CANDIDATES = {
	bwrap: ['/usr/bin/bwrap', '/bin/bwrap', '/usr/sbin/bwrap'],
	unshare: ['/usr/bin/unshare', '/bin/unshare', '/usr/sbin/unshare'],
	'sandbox-exec': ['/usr/bin/sandbox-exec'],
} as const

function resolveTrustedWrapper(name: keyof typeof TRUSTED_WRAPPER_CANDIDATES): string | undefined {
	for (const candidate of TRUSTED_WRAPPER_CANDIDATES[name]) {
		try {
			accessSync(candidate, constants.X_OK)
			return realpathSync(candidate)
		} catch {
			// Try the next fixed system location. Caller-controlled PATH is not
			// part of wrapper discovery because it is also configurable per turn.
		}
	}
	return undefined
}

/**
 * One output stream, accumulated under a byte cap that it reports hitting.
 *
 * The clipping was inline and the flag was not set, so a turn whose output
 * ran past the cap returned a result that looked whole. The tool layer
 * already renders `stdoutTruncated` when a backend sets it — this one
 * simply never did, which is the silent truncation the contract's own doc
 * says the kernel does not do.
 */
export class CappedStream {
	private chunks = ''
	private bytes = 0

	constructor(private readonly capBytes: number) {}

	push(chunk: Buffer): void {
		if (this.bytes < this.capBytes) {
			this.chunks += chunk.subarray(0, this.capBytes - this.bytes).toString('utf-8')
		}
		this.bytes += chunk.length
	}

	get text(): string {
		return this.chunks
	}

	/** True once more arrived than was kept. */
	get truncated(): boolean {
		return this.bytes > this.capBytes
	}
}

export interface LimitedSpawnRequest {
	readonly environment: SandboxEnvironment
	/** Canonical outer wrapper selected and probed by the provider. */
	readonly wrapperCommand?: string
	readonly command: string
	readonly args: readonly string[]
	readonly rootDir: string
	/** Bound read-write beside the root; see `SandboxCreateConfig.additionalDirectories`. */
	readonly additionalDirectories?: readonly string[]
	readonly darwinUserTempDir?: string
	readonly memoryLimitMb?: number
	readonly maxProcesses?: number
}

function requiredWrapper(request: LimitedSpawnRequest): string {
	if (request.wrapperCommand === undefined || !isAbsolute(request.wrapperCommand)) {
		throw new Error(
			`Sandbox environment ${request.environment} requires the absolute wrapper path that was probed`,
		)
	}
	return request.wrapperCommand
}

/** Single-quote for a shell, escaping any quote already inside. */
function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`
}

/**
 * How one command is spawned under a tier, with the resource caps applied.
 *
 * The caps used to live inside the unconfined tier's branch only, so a host
 * that asked for stronger isolation had its memory and process limits
 * silently dropped — a control failing in the one direction nobody checks.
 * They are the same shell builtin on every tier; the only difference is
 * that the stronger tiers apply them one level in, inside the wrapper they
 * already spawn through.
 */
export function buildLimitedSpawn(request: LimitedSpawnRequest): {
	spawnCommand: string
	spawnArgs: string[]
} {
	const { environment, command, args, rootDir } = request

	const limits: string[] = []
	if (request.memoryLimitMb !== undefined) {
		limits.push(`ulimit -v ${request.memoryLimitMb * 1024}`)
	}
	if (request.maxProcesses !== undefined) {
		limits.push(`ulimit -u ${request.maxProcesses}`)
	}

	// The innermost command: either the target itself, or the target behind
	// a shell that sets the caps first.
	const inner: readonly string[] =
		limits.length > 0
			? [
					'/bin/sh',
					'-c',
					`${limits.join(' && ')} && ${[command, ...args].map(shellQuote).join(' ')}`,
				]
			: [command, ...args]

	switch (environment) {
		case 'linux-bwrap':
			return {
				spawnCommand: requiredWrapper(request),
				spawnArgs: [...buildBwrapArgs(rootDir, request.additionalDirectories), '--', ...inner],
			}

		case 'linux-namespace':
			return {
				spawnCommand: requiredWrapper(request),
				spawnArgs: [...LINUX_UNSHARE_FLAGS, '--', ...inner],
			}

		case 'macos-seatbelt':
			return {
				spawnCommand: requiredWrapper(request),
				spawnArgs: [
					...buildSeatbeltArgs(rootDir, request.additionalDirectories, request.darwinUserTempDir),
					'--',
					...inner,
				],
			}

		case 'basic': {
			const [head, ...rest] = inner
			return { spawnCommand: head as string, spawnArgs: rest }
		}

		default: {
			const _exhaustive: never = environment
			throw new Error(`Unknown sandbox environment: ${_exhaustive}`)
		}
	}
}

type DetectedEnvironment =
	| { readonly environment: 'basic' }
	| {
			readonly environment: Exclude<SandboxEnvironment, 'basic'>
			readonly wrapperCommand: string
	  }

function detectEnvironment(): DetectedEnvironment {
	const { platform } = process

	if (platform === 'linux') {
		// Probe the direct child-process boundary used in production, including
		// its stdout pipe. A shell-string probe is a different capability on
		// hosts that mediate namespace helpers and can claim a tier production
		// cannot actually drive.
		const bwrap = resolveTrustedWrapper('bwrap')
		if (bwrap !== undefined && probeBwrapSpawn(bwrap, buildBwrapArgs(resolveTempBase()))) {
			return { environment: 'linux-bwrap', wrapperCommand: bwrap }
		}

		const unshare = resolveTrustedWrapper('unshare')
		if (unshare !== undefined && probeSandboxSpawn(unshare, LINUX_UNSHARE_FLAGS)) {
			return { environment: 'linux-namespace', wrapperCommand: unshare }
		}
	}

	if (platform === 'darwin') {
		const seatbelt = resolveTrustedWrapper('sandbox-exec')
		if (
			seatbelt !== undefined &&
			probeSandboxSpawn(seatbelt, buildSeatbeltArgs(resolveTempBase()))
		) {
			return { environment: 'macos-seatbelt', wrapperCommand: seatbelt }
		}
	}

	return { environment: 'basic' }
}

// ---------------------------------------------------------------------------
// Seatbelt profile
// ---------------------------------------------------------------------------

/**
 * Resolve a path to its canonical form so seatbelt matches correctly.
 * macOS symlinks like /var → /private/var must be resolved before use
 * in SBPL rules, because the kernel evaluates real paths.
 */
function canonicalizePath(p: string): string {
	try {
		return realpathSync(p)
	} catch {
		// Path may not exist yet — resolve manually for known macOS symlinks
		if (p.startsWith('/var/')) return `/private${p}`
		if (p.startsWith('/tmp/')) return `/private${p}`
		return p
	}
}

/**
 * Build a macOS seatbelt (SBPL) profile for sandbox isolation.
 *
 * Key principle: (deny default) + explicit allows. Network always denied.
 */
/**
 * A mount table containing the sandbox and the system paths a binary needs,
 * and nothing else.
 *
 * The difference from the namespace tier is the whole point: that one unshares
 * a mount table and keeps the host's contents in it, so the child sees
 * everything and this file reports `filesystem: false` for it. Here each path
 * is bound in deliberately, so a path nobody listed is not unreadable — it is
 * absent. `ls /home` fails with ENOENT rather than EACCES, which is the
 * behaviour a caller relying on `filesystem` isolation is entitled to.
 *
 * `--unshare-all` covers the network and process controls in the same call, so
 * all three rows of this tier's isolation report come from one spawn rather
 * than from three mechanisms that could drift apart.
 *
 * The system paths are bound READ-ONLY and only when present: a distribution
 * with a merged `/usr` has no real `/lib`, and binding a path that does not
 * exist is a hard failure rather than a no-op. `/proc` and `/dev` get their
 * own fresh instances instead of a bind, so the child cannot read the host's
 * process table through them — a bound `/proc` would hand back the process
 * isolation the same flag just removed.
 */
export function buildBwrapArgs(
	sandboxRoot: string,
	additionalDirectories: readonly string[] = [],
): string[] {
	const root = canonicalizePath(sandboxRoot)

	const args = [
		'--unshare-all',
		// The child dies with the parent rather than outliving a killed turn.
		// Without it an escaped grandchild keeps the mount namespace alive and
		// the sandbox's temporary root cannot be removed.
		'--die-with-parent',
		'--new-session',
	]

	for (const path of BWRAP_SYSTEM_PATHS) {
		if (existsSync(path)) args.push('--ro-bind', path, path)
	}

	// The runtime this process is running under, when it lives outside those.
	//
	// Found by the tier breaking four existing tests the moment it worked: they
	// spawn `node` inside the sandbox, and a Node installed under a home
	// directory — a tarball, a version manager, anything but the distribution's
	// package — is simply not there once the host filesystem is gone. The
	// failure reads as `execvp: No such file or directory`, which sounds like a
	// broken test rather than a sandbox doing its job.
	//
	// The PREFIX rather than the `bin` directory: `bin` alone is enough to run
	// `node`, but `npm` and `npx` resolve their own code through `../lib`, and a
	// model that runs one of those is not doing anything unusual.
	//
	// Read-only, and skipped when a system path already covers it, so a
	// distribution-packaged runtime adds no second bind.
	const interpreterPrefix = dirname(dirname(canonicalizePath(process.execPath)))
	const alreadyCovered = BWRAP_SYSTEM_PATHS.some(
		(path) => interpreterPrefix === path || interpreterPrefix.startsWith(`${path}/`),
	)
	if (!alreadyCovered && existsSync(interpreterPrefix)) {
		args.push('--ro-bind', interpreterPrefix, interpreterPrefix)
	}

	args.push(
		'--proc',
		'/proc',
		'--dev',
		'/dev',
		// A private /tmp, because the sandbox root is where writes belong and a
		// shared /tmp is a channel between turns.
		'--tmpfs',
		'/tmp',
		'--bind',
		root,
		root,
	)
	// The host's added directories, read-write at their own paths, so a
	// path the model was given on the host means the same thing inside.
	for (const dir of additionalDirectories) {
		const canonical = canonicalizePath(dir)
		if (canonical === root) continue
		args.push('--bind', canonical, canonical)
	}
	args.push('--chdir', root)

	return args
}

/**
 * Read-only host paths a spawned binary needs to run at all.
 *
 * Bound rather than assumed: `/etc` carries the resolver and user database a
 * shell reads on startup, and omitting it produces failures that look like the
 * command is broken rather than like the sandbox is doing its job.
 */
const BWRAP_SYSTEM_PATHS: readonly string[] = [
	'/usr',
	'/bin',
	'/sbin',
	'/lib',
	'/lib64',
	'/etc',
	'/opt',
]

function seatbeltString(value: string): string {
	return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

const DARWIN_USER_TEMP_DIR = /^\/private\/var\/folders\/[a-z0-9_]+\/[a-z0-9_]+\/T$/

async function resolveDarwinUserTempDir(): Promise<string | undefined> {
	const result = spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' })
	if (result.status !== 0 || !isAbsolute(result.stdout.trim())) return undefined
	return realpath(result.stdout.trim()).catch(() => undefined)
}

export function buildSeatbeltProfile(
	additionalDirectories: readonly string[] = [],
	darwinUserTempDir?: string,
): string {
	// The system mktemp can prefer confstr() to TMPDIR. Match its generated
	// names (including contents of mktemp -d), without granting the whole T tree.
	const nativeTempRules =
		darwinUserTempDir !== undefined && DARWIN_USER_TEMP_DIR.test(darwinUserTempDir)
			? ['file-read*', 'file-write*'].map(
					(operation) =>
						`(allow ${operation} (regex #"^${darwinUserTempDir}/[^/]*[.]([A-Za-z0-9]{8}|[A-Za-z0-9]{10})(/.*)?$"))`,
				)
			: []
	return [
		'(version 1)',
		'(deny default)',
		// The host's added directories, read-write, by the same contract as
		// the root. Literal paths rather than params: sandbox-exec takes one
		// -D per name and the count here is the operator's.
		...additionalDirectories.flatMap((dir) => [
			`(allow file-read* (subpath ${seatbeltString(canonicalizePath(dir))}))`,
			`(allow file-write* (subpath ${seatbeltString(canonicalizePath(dir))}))`,
		]),

		// --- Process lifecycle ---
		'(allow process-exec)',
		'(allow process-fork)',
		'(allow process-info* (target same-sandbox))',
		'(allow signal (target same-sandbox))',

		// --- Sandbox workspace — full read/write ---
		'(allow file-read* (subpath (param "NAMZU_SANDBOX_ROOT")))',
		'(allow file-write* (subpath (param "NAMZU_SANDBOX_ROOT")))',

		// --- Root path literal — dyld needs this for path resolution ---
		'(allow file-read* (literal "/"))',

		// --- System binaries and libraries (read-only) ---
		'(allow file-read* (subpath "/usr/lib"))',
		'(allow file-read* (subpath "/usr/bin"))',
		'(allow file-read* (subpath "/bin"))',
		'(allow file-read* (subpath "/sbin"))',
		'(allow file-read* (subpath "/usr/sbin"))',
		'(allow file-read* (subpath "/usr/share"))',
		'(allow file-read* (subpath "/usr/local"))',

		// --- macOS system frameworks and dyld shared cache ---
		'(allow file-read* (subpath "/System"))',
		'(allow file-read* (subpath "/Library/Frameworks"))',
		'(allow file-read* (subpath "/private/var/db/dyld"))',
		'(allow file-read* (subpath "/private/var/select"))',

		// --- Apple developer-tool shims (read-only) ---
		// /usr/bin/python3, git, clang and the other shims in /usr/bin are
		// xcrun stubs: they load libxcrun from the active developer
		// directory and run the real tool from there. Read only, and only the
		// two places xcode-select can point at; xcrun's own lookup cache is
		// read, never written (it works without it).
		'(allow file-read* (subpath "/Library/Developer/CommandLineTools"))',
		'(allow file-read* (subpath "/Applications/Xcode.app/Contents/Developer"))',
		'(allow file-read* (regex #"^/private/var/folders/[^/]+/[^/]+/C/xcrun_db(-[^/]*)?$"))',

		// --- Device files ---
		'(allow file-read* (subpath "/dev"))',
		'(allow file-write* (literal "/dev/null"))',
		'(allow file-ioctl (literal "/dev/null"))',
		'(allow file-ioctl (literal "/dev/zero"))',
		'(allow file-ioctl (literal "/dev/random"))',
		'(allow file-ioctl (literal "/dev/urandom"))',
		'(allow file-ioctl (literal "/dev/tty"))',

		// --- Temp directories (canonical paths) ---
		'(allow file-read* (subpath "/private/tmp"))',
		'(allow file-read* (subpath "/private/var/tmp"))',
		'(allow file-write* (subpath "/private/tmp"))',
		'(allow file-write* (subpath "/private/var/tmp"))',
		...nativeTempRules,

		// --- File metadata — needed for realpath() traversal ---
		'(allow file-read-metadata)',

		// --- System info ---
		'(allow sysctl-read)',
		'(allow user-preference-read)',

		// --- Mach IPC — essential services only ---
		'(allow mach-lookup',
		'  (global-name "com.apple.logd")',
		'  (global-name "com.apple.system.logger")',
		'  (global-name "com.apple.system.notification_center")',
		'  (global-name "com.apple.system.opendirectoryd.libinfo")',
		'  (global-name "com.apple.system.opendirectoryd.membership")',
		'  (global-name "com.apple.bsd.dirhelper")',
		'  (global-name "com.apple.SecurityServer")',
		'  (global-name "com.apple.securityd.xpc")',
		'  (global-name "com.apple.coreservices.launchservicesd")',
		'  (global-name "com.apple.fonts")',
		'  (global-name "com.apple.FontObjectsServer")',
		'  (global-name "com.apple.lsd.mapdb")',
		')',

		// --- POSIX IPC ---
		'(allow ipc-posix-shm)',
		'(allow ipc-posix-sem)',

		// --- Network — deny all ---
		'(deny network*)',
	].join('\n')
}

/**
 * Keep caller-controlled paths out of SBPL source entirely.
 *
 * `sandbox-exec -Dname=value` binds an opaque argv value to `(param "name")`;
 * quotes, newlines, and parentheses in a legal Unix directory name therefore
 * remain path bytes instead of becoming policy syntax. This is the same
 * parameter boundary used by Codex's seatbelt builder.
 */
function buildSeatbeltArgs(
	sandboxRoot: string,
	additionalDirectories: readonly string[] = [],
	darwinUserTempDir?: string,
): string[] {
	return [
		'-p',
		buildSeatbeltProfile(additionalDirectories, darwinUserTempDir),
		`-DNAMZU_SANDBOX_ROOT=${canonicalizePath(sandboxRoot)}`,
	]
}

// ---------------------------------------------------------------------------
// Environment building
// ---------------------------------------------------------------------------

export function buildSafeEnv(
	configEnv?: Record<string, string>,
	optsEnv?: Record<string, string>,
): Record<string, string> {
	const allowed =
		process.platform === 'win32'
			? [...SANDBOX_SAFE_ENV_KEYS, ...WINDOWS_CORE_ENV_KEYS]
			: SANDBOX_SAFE_ENV_KEYS
	const env = pickEnvironmentEntries(allowed)

	applyEnvironmentOverrides(env, configEnv)
	applyEnvironmentOverrides(env, optsEnv)
	// Last: a command in a sandbox is still a command a session started.
	setEnvironmentEntry(env, SESSION_CHILD_ENV, '1')

	// A shell inside the sandbox can run `node` when the user's PATH has none.
	// And git inside it ignores a folder that only looks like a repository.
	return withSafeGitConfig(withNodeOnPath(env))
}

/**
 * Reach bwrap's PID-namespace reaper as well as its outer host wrapper.
 *
 * `--new-session` deliberately moves the inner reaper out of the outer
 * detached process group. `--die-with-parent` normally bridges that boundary,
 * but there is a startup interval before the inner reaper has armed its parent
 * death signal. `--info-fd` gives us the host pid once it exists. Address both
 * its eventual process group and the pid itself: before `setsid` only the pid
 * is valid; afterwards the negative pid reaches the complete inner session.
 */
function killBwrapChild(pid: number | undefined, signal: NodeJS.Signals): void {
	if (pid === undefined || process.platform === 'win32') return
	for (const target of [-pid, pid]) {
		try {
			process.kill(target, signal)
		} catch {
			// The other address may be the valid one, or the namespace is gone.
		}
	}
}

// ---------------------------------------------------------------------------
// LocalSandbox
// ---------------------------------------------------------------------------

class LocalSandbox implements Sandbox {
	readonly id: SandboxId
	readonly rootDir: string
	readonly environment: SandboxEnvironment

	private _status: SandboxStatus
	private readonly config: SandboxCreateConfig
	private readonly log: Logger
	/** The host's added directories, canonical; bound beside the root. */
	private readonly additionalDirectories: readonly string[]
	/** Where this sandbox's own file API may reach: the root, then the added directories. */
	private get roots(): readonly string[] {
		return [this.rootDir, ...this.additionalDirectories]
	}

	get status(): SandboxStatus {
		return this._status
	}

	constructor(
		id: SandboxId,
		rootDir: string,
		environment: SandboxEnvironment,
		private readonly wrapperCommand: string | undefined,
		private readonly removeRootOnDestroy: boolean,
		private readonly seatbeltTempDir: string | undefined,
		private readonly darwinUserTempDir: string | undefined,
		config: SandboxCreateConfig,
		log: Logger,
	) {
		this.id = id
		this.rootDir = rootDir
		this.environment = environment
		this.config = config
		this.additionalDirectories = (config.additionalDirectories ?? [])
			.map((dir) => canonicalizePath(resolve(dir)))
			.filter((dir) => dir !== rootDir)
		this._status = 'ready'
		this.log = log.child({
			[SCOPE_ATTRIBUTE]: 'sandbox/provider/local',
			[NAMZU.SANDBOX_ID]: id,
		})

		this.log.info('Sandbox created', {
			'namzu.sandbox.root_dir': rootDir,
			'namzu.execution.environment': environment,
		})
	}

	async exec(
		command: string,
		args: string[] = [],
		opts?: SandboxExecOptions,
	): Promise<SandboxExecResult> {
		if (this._status === 'destroyed') {
			throw new Error(`Sandbox ${this.id} is destroyed`)
		}
		refuseExecStdin(opts, 'local')

		const maxOutputBytes = opts?.maxOutputBytes
		if (
			maxOutputBytes !== undefined &&
			(!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 0)
		) {
			throw new RangeError('maxOutputBytes must be a non-negative safe integer')
		}
		this._status = 'busy'
		const startTime = Date.now()

		const env = this.buildSpawnEnv(opts?.env)
		const timeout = opts?.timeout ?? this.config.timeoutMs ?? SANDBOX_DEFAULT_TIMEOUT_MS

		const cwd = opts?.cwd ? await resolveWithinAnyReal(this.roots, opts.cwd) : this.rootDir

		const { spawnCommand, spawnArgs, bwrapInfoFd, bwrapBlockFd } = this.buildSpawnArgs(
			command,
			args,
		)

		this.log.debug('Executing command', {
			'namzu.sandbox.command': command,
			'namzu.sandbox.args': args,
			'namzu.sandbox.timeout': timeout,
			'namzu.execution.environment': this.environment,
		})

		// The caller's cancellation and this call's own deadline are separate
		// causes. `spawn({ signal })` cannot own either one here: Node sends that
		// signal only to the direct wrapper pid and removes its abort listener on
		// `exit`, while this promise must wait for `close` so inherited stdout and
		// stderr have drained. A wrapper can therefore exit before a descendant;
		// an abort in that interval would reach nobody and the descendant would
		// keep both pipes — and this call — alive.
		const ac = new AbortController()
		const timeoutId = setTimeout(() => ac.abort(), timeout)

		try {
			const result = await this.spawnProcess(
				spawnCommand,
				spawnArgs,
				cwd,
				env,
				ac.signal,
				opts?.signal,
				bwrapInfoFd,
				bwrapBlockFd,
				maxOutputBytes,
			)
			return { ...result, durationMs: Date.now() - startTime }
		} finally {
			clearTimeout(timeoutId)
			if ((this._status as SandboxStatus) !== 'destroyed') {
				this._status = 'ready'
			}
		}
	}

	async writeFile(path: string, content: string | Buffer): Promise<void> {
		if (this._status === 'destroyed') {
			throw new Error(`Sandbox ${this.id} is destroyed`)
		}

		const resolved = await resolveWithinAnyReal(this.roots, path)
		await atomicWriteResolvedFile(resolved, content)

		this.log.debug('File written', { 'namzu.sandbox.path': resolved })
	}

	/**
	 * `options.offset`/`options.length` are HONOURED, not ignored.
	 *
	 * {@link Sandbox.readFile} is explicit that a backend which takes the
	 * parameter and answers with the whole file has given a WRONG answer
	 * rather than a degraded one, and must reject instead. On a local
	 * filesystem there is nothing to reject: a slice is one positional read,
	 * so this serves it.
	 *
	 * A range that runs past the end returns the bytes that exist, because a
	 * caller resuming from a remembered offset cannot know the answer before
	 * it asks.
	 *
	 * `options.signal` cannot be handed to a positional read — `FileHandle`
	 * takes none — so it is checked on both sides of one bounded slice
	 * instead. That honours the contract's "aborts the read" as far as a
	 * local disk allows: an abort is never answered with data.
	 */
	async readFile(path: string, options?: SandboxReadFileOptions): Promise<Buffer> {
		if (this._status === 'destroyed') {
			throw new Error(`Sandbox ${this.id} is destroyed`)
		}

		const resolved = await resolveWithinAnyReal(this.roots, path)
		const { offset, length, signal, maxBytes } = options ?? {}
		signal?.throwIfAborted()
		if (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes < 0)) {
			throw new RangeError('readFile: maxBytes must be a non-negative safe integer')
		}
		if (offset === undefined && length === undefined && maxBytes === undefined) {
			return await fsReadFile(resolved, signal ? { signal } : undefined)
		}
		if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) {
			throw new Error('readFile: offset must be a non-negative safe integer')
		}
		if (length !== undefined && (!Number.isSafeInteger(length) || length < 0)) {
			throw new Error('readFile: length must be a non-negative safe integer')
		}
		const handle = await open(resolved, 'r')
		try {
			const from = offset ?? 0
			const remaining = Math.max(0, (await handle.stat()).size - from)
			const want = Math.min(length ?? remaining, remaining)
			if (maxBytes !== undefined && want > maxBytes) {
				throw new SandboxLimitError('read-file', maxBytes, want)
			}
			if (want === 0) return Buffer.alloc(0)
			const buf = Buffer.allocUnsafe(want)
			const { bytesRead } = await handle.read(buf, 0, want, from)
			signal?.throwIfAborted()
			return buf.subarray(0, bytesRead)
		} finally {
			await handle.close().catch(() => undefined)
		}
	}

	async listFiles(rootPath: string): Promise<readonly SandboxFileEntry[]> {
		if (this._status === 'destroyed') {
			throw new Error(`Sandbox ${this.id} is destroyed`)
		}

		const resolved = await resolveWithinAnyReal(this.roots, rootPath)
		const root = await stat(resolved).catch(() => null)
		if (!root || !root.isDirectory()) return []

		const entries: SandboxFileEntry[] = []
		const stack: string[] = [resolved]
		while (stack.length > 0) {
			const dir = stack.pop()
			if (!dir) break
			const dirents = await readdir(dir, { withFileTypes: true }).catch(() => [])
			for (const ent of dirents) {
				const full = join(dir, ent.name)
				if (ent.isDirectory()) {
					stack.push(full)
					continue
				}
				if (!ent.isFile()) continue
				const info = await stat(full).catch(() => null)
				if (!info) continue
				entries.push({ path: full, size: info.size })
			}
		}
		return entries
	}

	async *walkFiles(
		rootPath: string,
		options: SandboxWalkFilesOptions,
	): AsyncGenerator<SandboxFileEntry> {
		if (this._status === 'destroyed') throw new Error(`Sandbox ${this.id} is destroyed`)
		options.signal?.throwIfAborted()
		const resolved = await resolveWithinAnyReal(this.roots, rootPath)
		options.signal?.throwIfAborted()
		yield* walkFilesLocally(resolved, options)
	}

	async destroy(_options?: SandboxDestroyOptions): Promise<void> {
		if (this._status === 'destroyed') {
			return
		}

		this._status = 'destroyed'
		// A generated temp root belongs to this allocation. A working-directory
		// root belongs to the caller. Conflating those lifetimes turns normal run
		// teardown into recursive deletion of the project the turn just edited.
		await Promise.all([
			this.removeRootOnDestroy ? rm(this.rootDir, { recursive: true, force: true }) : undefined,
			this.seatbeltTempDir === undefined
				? undefined
				: rm(this.seatbeltTempDir, { recursive: true, force: true }),
		])

		this.log.info('Sandbox destroyed', { 'namzu.sandbox.id': this.id })
	}

	// -----------------------------------------------------------------------
	// Private helpers
	// -----------------------------------------------------------------------

	spawnDetached(
		command: string,
		args: readonly string[] = [],
		opts?: SandboxSpawnOptions,
	): SandboxDetachedProcess {
		if (this._status === 'destroyed') {
			throw new Error(`Sandbox ${this.id} is destroyed`)
		}
		// Lexical containment for the cwd: the caller does not wait, so
		// neither does this. The mounts are the same ones `exec` uses.
		const cwd = opts?.cwd ? resolveWithinAny(this.roots, opts.cwd) : this.rootDir
		const { spawnCommand, spawnArgs, bwrapInfoFd, bwrapBlockFd } = this.buildSpawnArgs(command, [
			...args,
		])
		const env = this.buildSpawnEnv(opts?.env)
		const child = spawn(spawnCommand, spawnArgs, {
			cwd,
			env,
			stdio:
				bwrapInfoFd === undefined
					? ['ignore', 'pipe', 'pipe']
					: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
			detached: process.platform !== 'win32',
		})
		let bwrapChildPid: number | undefined
		let requested: NodeJS.Signals | undefined
		// Same dance as `exec`: bwrap's inner reaper is in its own session, so
		// a kill has to reach it by the pid the info fd reports, and a kill
		// asked for before that pid is known is delivered when it arrives.
		const bwrapInfo = bwrapInfoFd === undefined ? undefined : child.stdio[bwrapInfoFd]
		const bwrapBlock = bwrapBlockFd === undefined ? undefined : child.stdio[bwrapBlockFd]
		let bwrapInfoBuffer = ''
		bwrapInfo?.on('data', (chunk: Buffer) => {
			if (bwrapChildPid !== undefined) return
			bwrapInfoBuffer += chunk.toString('utf8')
			const observed = readBwrapChildPid(bwrapInfoBuffer)
			if (observed === undefined) return
			bwrapChildPid = observed
			if (requested !== undefined) {
				killTree(child, 'SIGKILL')
				killBwrapChild(bwrapChildPid, 'SIGKILL')
			} else if (bwrapBlock !== undefined && bwrapBlock !== null && 'end' in bwrapBlock) {
				bwrapBlock.end(Buffer.from([1]))
			}
		})
		this.log.debug('Detached process started', {
			'namzu.sandbox.command': command,
			'namzu.sandbox.args': args,
			'namzu.execution.environment': this.environment,
		})
		return {
			child,
			kill: (signal) => {
				requested = signal
				if (bwrapBlockFd !== undefined && bwrapChildPid === undefined) return
				killTree(child, signal)
				killBwrapChild(bwrapChildPid, signal)
			},
		}
	}

	private buildSpawnEnv(overrides?: Record<string, string>): Record<string, string> {
		const env = buildSafeEnv(this.config.env, overrides)
		const tempDir = this.environment === 'linux-bwrap' ? '/tmp' : this.seatbeltTempDir
		if (tempDir !== undefined) env.TMPDIR ??= tempDir
		return env
	}

	private buildSpawnArgs(
		command: string,
		args: string[],
	): {
		spawnCommand: string
		spawnArgs: string[]
		bwrapInfoFd?: number
		bwrapBlockFd?: number
	} {
		const additionalDirectories =
			this.seatbeltTempDir === undefined
				? this.additionalDirectories
				: [...this.additionalDirectories, this.seatbeltTempDir]
		const built = buildLimitedSpawn({
			environment: this.environment,
			...(this.wrapperCommand !== undefined ? { wrapperCommand: this.wrapperCommand } : {}),
			command,
			args,
			rootDir: this.rootDir,
			additionalDirectories,
			...(this.darwinUserTempDir !== undefined
				? { darwinUserTempDir: this.darwinUserTempDir }
				: {}),
			...(this.config.memoryLimitMb !== undefined
				? { memoryLimitMb: this.config.memoryLimitMb }
				: {}),
			...(this.config.maxProcesses !== undefined ? { maxProcesses: this.config.maxProcesses } : {}),
		})
		if (this.environment !== 'linux-bwrap') return built

		const separator = built.spawnArgs.indexOf('--')
		if (separator < 0) throw new Error('bwrap invocation has no command separator')
		return {
			spawnCommand: built.spawnCommand,
			spawnArgs: [
				...built.spawnArgs.slice(0, separator),
				'--info-fd',
				String(BWRAP_INFO_FD),
				'--block-fd',
				String(BWRAP_BLOCK_FD),
				...built.spawnArgs.slice(separator),
			],
			bwrapInfoFd: BWRAP_INFO_FD,
			bwrapBlockFd: BWRAP_BLOCK_FD,
		}
	}

	/**
	 * The two signals stay distinct so the first accepted cause is latched.
	 * Reading `deadline.aborted` later would let a deadline that fired while a
	 * caller cancellation was draining retroactively turn that cancellation
	 * into a timeout.
	 */
	private spawnProcess(
		command: string,
		args: string[],
		cwd: string,
		env: Record<string, string>,
		deadlineSignal: AbortSignal,
		callerSignal?: AbortSignal,
		bwrapInfoFd?: number,
		bwrapBlockFd?: number,
		maxOutputBytes?: number,
	): Promise<Omit<SandboxExecResult, 'durationMs'>> {
		return new Promise((resolvePromise, rejectPromise) => {
			let child: ReturnType<typeof spawn>
			try {
				child = spawn(command, args, {
					cwd,
					env,
					stdio:
						bwrapInfoFd === undefined
							? ['pipe', 'pipe', 'pipe']
							: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'],
					// Leader of its own process group (POSIX only — Windows has
					// nothing to opt into here), not a member of this Node
					// process's. That is what lets `killTree` below reach `cmd`
					// and its descendants with one `-pid` signal instead of only
					// the shell sitting in front of them.
					detached: process.platform !== 'win32',
				})
			} catch (err) {
				rejectPromise(err)
				return
			}

			const stdout = new CappedStream(SANDBOX_MAX_OUTPUT_BYTES)
			const stderr = new CappedStream(SANDBOX_MAX_OUTPUT_BYTES)
			let cancellation: 'caller' | 'deadline' | 'output' | undefined
			let bwrapChildPid: number | undefined
			let terminationSignal: NodeJS.Signals | undefined
			let settled = false
			let escalation: ReturnType<typeof setTimeout> | undefined
			const disposeAbortListeners: Array<() => void> = []

			const finishSubscriptions = () => {
				for (const dispose of disposeAbortListeners.splice(0)) dispose()
			}
			const terminate = (signal: NodeJS.Signals) => {
				terminationSignal = signal
				// Before bwrap publishes its inner reaper, killing only the outer
				// wrapper can strand startup between fork() and PR_SET_PDEATHSIG. Its
				// block fd guarantees the authored command is not admitted meanwhile;
				// retain the wrapper until the addressable inner pid arrives.
				if (bwrapBlockFd !== undefined && bwrapChildPid === undefined) return
				killTree(child, signal)
				killBwrapChild(bwrapChildPid, signal)
			}
			const cancel = (origin: NonNullable<typeof cancellation>) => {
				if (settled || cancellation !== undefined) return
				cancellation = origin
				// Own the group while its leader is still ours. Deferring this to
				// Node's AbortError loses the wrapper-exit/stdio-close interval.
				terminate('SIGTERM')
				escalation = setTimeout(() => {
					escalation = undefined
					terminate('SIGKILL')
				}, SANDBOX_KILL_GRACE_MS)
				// A command that honoured SIGTERM must not leave the host alive just
				// to deliver a no-op escalation. If shared stdio closes first, the
				// close handler forces any remaining group before releasing its pid.
				escalation.unref?.()
			}

			let outputBytes = 0
			let limitError: SandboxLimitError | undefined
			const output = (stream: CappedStream, chunk: Buffer): void => {
				if (limitError) return
				if (maxOutputBytes !== undefined) {
					outputBytes += chunk.byteLength
					if (outputBytes > maxOutputBytes) {
						limitError = new SandboxLimitError('exec-output', maxOutputBytes, outputBytes)
						cancel('output')
						return
					}
				}
				stream.push(chunk)
			}
			child.stdout?.on('data', (chunk: Buffer) => output(stdout, chunk))
			child.stderr?.on('data', (chunk: Buffer) => output(stderr, chunk))
			const bwrapInfo = bwrapInfoFd === undefined ? undefined : child.stdio[bwrapInfoFd]
			const bwrapBlock = bwrapBlockFd === undefined ? undefined : child.stdio[bwrapBlockFd]
			let bwrapInfoBuffer = ''
			bwrapInfo?.on('data', (chunk: Buffer) => {
				if (bwrapChildPid !== undefined) return
				bwrapInfoBuffer += chunk.toString('utf8')
				// `--info-fd` writes one JSON document, often pretty-printed across
				// several lines and potentially split across stream chunks. Parse the
				// whole accumulated document whenever more arrives.
				const observed = readBwrapChildPid(bwrapInfoBuffer)
				if (observed === undefined) return
				bwrapChildPid = observed
				// Cancellation may have won before bwrap published the inner reaper.
				// Nothing authored has been admitted yet, so there is no graceful
				// shutdown to preserve: kill startup atomically before it can cross the
				// gate. Otherwise one byte admits the command now that it has an owner.
				if (terminationSignal !== undefined) {
					if (escalation !== undefined) {
						clearTimeout(escalation)
						escalation = undefined
					}
					terminate('SIGKILL')
				} else if (bwrapBlock !== undefined && bwrapBlock !== null && 'end' in bwrapBlock) {
					bwrapBlock.end(Buffer.from([1]))
				}
			})

			child.once('error', (err: NodeJS.ErrnoException) => {
				if (settled) return
				settled = true
				finishSubscriptions()
				if (escalation !== undefined) clearTimeout(escalation)
				rejectPromise(err)
			})

			child.once('close', (code, signal) => {
				if (settled) return
				settled = true
				finishSubscriptions()
				if (escalation !== undefined) {
					clearTimeout(escalation)
					escalation = undefined
					// `close` proves the wrapper and shared pipes are gone, not that a
					// descendant which closed its copies has stopped. Force the old group
					// now: retaining its numeric pid for a later timer risks pid reuse.
					terminate('SIGKILL')
				}
				if (limitError) {
					rejectPromise(limitError)
					return
				}
				const timedOut = cancellation === 'deadline'
				const exitCode = code ?? (timedOut ? 124 : 1)
				const attribution = attributeSandboxFailure({
					environment: this.environment,
					exitCode,
					stderr: stderr.text,
					timedOut,
					allowedRoots: [...this.roots, tmpdir(), resolveTempBase(), '/tmp', '/var/tmp', '/dev'],
				})
				resolvePromise({
					exitCode,
					stdout: stdout.text,
					stderr: stderr.text,
					signal: signal ?? undefined,
					timedOut,
					// The contract has carried these since the other backend
					// needed them, and this one clipped without setting them:
					// the model read a complete-looking result whose tail was
					// gone. The tool layer already renders the flag.
					stdoutTruncated: stdout.truncated,
					stderrTruncated: stderr.truncated,
					...(attribution !== undefined ? { attribution } : {}),
				})
			})

			// Register only after every terminal handler exists, then re-check.
			// JavaScript cannot interleave an abort callback inside this synchronous
			// block, and the check closes the already-aborted admission edge.
			disposeAbortListeners.push(subscribeToAbort(deadlineSignal, () => cancel('deadline')))
			if (callerSignal !== undefined) {
				disposeAbortListeners.push(subscribeToAbort(callerSignal, () => cancel('caller')))
			}
			if (deadlineSignal.aborted) cancel('deadline')
			else if (callerSignal?.aborted) cancel('caller')
		})
	}
}

// ---------------------------------------------------------------------------
// LocalSandboxProvider
// ---------------------------------------------------------------------------

export interface LocalSandboxProviderOptions {
	/**
	 * Controls this turn relies on. Construction throws when the detected
	 * environment cannot enforce one of them, rather than downgrading to
	 * whatever the host happens to offer.
	 */
	readonly requireIsolation?: readonly SandboxIsolationControl[]
	/**
	 * Legacy test injection for the local backend's former terminal method.
	 *
	 * @deprecated The local backend cannot preserve its selected isolation
	 * tier or own the complete terminal process tree, so it no longer exposes
	 * `Sandbox.openTerminal`. Supplying this option now throws. Use the
	 * host-scoped terminal helpers directly only when unconfined execution is
	 * intentional, or provide a backend that owns confinement and teardown.
	 */
	readonly ptyLoader?: PtyLoader
}

export class LocalSandboxProvider implements SandboxProvider {
	readonly id = 'local'
	readonly name = 'Local Sandbox'
	readonly workspaceModes = ['ephemeral', 'working-directory'] as const
	readonly environment: SandboxEnvironment

	private readonly log: Logger
	private readonly wrapperCommand: string | undefined

	constructor(log: Logger, options: LocalSandboxProviderOptions = {}) {
		if (options.ptyLoader !== undefined) {
			throw new Error(
				'LocalSandboxProvider no longer accepts ptyLoader because its terminal could not preserve the selected isolation tier or sandbox teardown ownership. Use the host-scoped terminal helpers only for intentional host execution, or provide a confined terminal backend.',
			)
		}
		const detected = detectEnvironment()
		this.environment = detected.environment
		this.wrapperCommand = 'wrapperCommand' in detected ? detected.wrapperCommand : undefined
		this.log = log.child({ [SCOPE_ATTRIBUTE]: 'sandbox/provider/local' })

		assertIsolation(this.environment, options.requireIsolation ?? [])

		const enforced = describeIsolation(this.environment)
		if (this.environment === 'basic') {
			// `warn`, not `info`. This tier confines nothing: the spawned
			// process sees the whole host filesystem, the whole network, and
			// every host process. The host-side controls that do survive (env
			// scrubbed to a safe key set, cwd anchored, the SDK's own file
			// helpers path-checked) are not process confinement, and a turn
			// that reads "sandbox created" in its log has every reason to
			// believe otherwise.
			this.log.warn('No isolation available on this host; commands run unconfined', {
				'namzu.execution.environment': this.environment,
				'namzu.sandbox.enforced': enforced,
			})
		} else {
			this.log.info('Initialized', {
				'namzu.execution.environment': this.environment,
				'namzu.sandbox.enforced': enforced,
			})
		}
	}

	async create(config?: SandboxCreateConfig): Promise<Sandbox> {
		config?.signal?.throwIfAborted()
		const id = generateSandboxId()
		let rootDir: string
		let removeRootOnDestroy: boolean

		if (config?.workingDirectory !== undefined) {
			const requested = resolve(config.workingDirectory)
			let entry: Awaited<ReturnType<typeof stat>>
			try {
				entry = await stat(requested)
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
					throw new Error(`Sandbox workingDirectory does not exist: ${requested}`, {
						cause: error,
					})
				}
				throw new Error(`Sandbox workingDirectory could not be inspected: ${requested}`, {
					cause: error,
				})
			}
			if (!entry.isDirectory()) {
				throw new Error(`Sandbox workingDirectory is not a directory: ${requested}`)
			}
			// The caller owns this tree. The sandbox handle may be per turn, but the
			// workspace survives every handle created for the session.
			rootDir = canonicalizePath(requested)
			if (rootDir === parse(rootDir).root) {
				throw new Error(
					`Sandbox workingDirectory cannot be a filesystem root: ${rootDir}. Choose a project directory so filesystem confinement has a boundary.`,
				)
			}
			removeRootOnDestroy = false
			for (const dir of config.additionalDirectories ?? []) {
				const entry = await stat(resolve(dir)).catch(() => null)
				if (!entry?.isDirectory()) {
					throw new Error(`Sandbox additional directory is not a directory: ${resolve(dir)}`)
				}
			}
		} else {
			// No workspace was named: this allocation owns a fresh temporary root.
			const rawDir = await createTempDir(SANDBOX_TEMP_DIR_PREFIX)
			rootDir = canonicalizePath(rawDir)
			removeRootOnDestroy = true
		}
		let seatbeltTempDir: string | undefined
		let darwinUserTempDir: string | undefined
		try {
			config?.signal?.throwIfAborted()
			if (this.environment === 'macos-seatbelt') {
				// Keep scratch outside caller-owned workspaces, which may be read-only
				// on the host and outlive this sandbox.
				seatbeltTempDir = canonicalizePath(await createTempDir('namzu-seatbelt-'))
				darwinUserTempDir = await resolveDarwinUserTempDir()
			}
			config?.signal?.throwIfAborted()

			this.log.info('Creating sandbox', {
				'namzu.sandbox.id': id,
				'namzu.sandbox.root_dir': rootDir,
			})

			return new LocalSandbox(
				id,
				rootDir,
				this.environment,
				this.wrapperCommand,
				removeRootOnDestroy,
				seatbeltTempDir,
				darwinUserTempDir,
				config ?? {},
				this.log,
			)
		} catch (error) {
			await Promise.all([
				removeRootOnDestroy ? rm(rootDir, { recursive: true, force: true }) : undefined,
				seatbeltTempDir === undefined
					? undefined
					: rm(seatbeltTempDir, { recursive: true, force: true }),
			])
			throw error
		}
	}
}
