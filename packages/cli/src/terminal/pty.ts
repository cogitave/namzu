// The default export is the module object itself, which is what the binding's `require` sees and
// the only form whose members can be reassigned; the namespace import is read-only.
import childProcess from 'node:child_process'
import { chmod, readFile, readdir, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { basename, dirname, join } from 'node:path'
import { type PtyModule, loadPty } from '@namzu/sdk'

/** What the host uses of a spawned pseudo-terminal. A superset of the kernel's slice. */
export interface HostPty {
	readonly pid: number
	write(data: string): void
	resize(cols: number, rows: number): void
	pause(): void
	resume(): void
	kill(signal?: string): void
	onData(listener: (data: string) => void): { dispose(): void }
	onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void }
}

export interface HostPtyModule {
	spawn(
		file: string,
		args: string[],
		options: {
			name: string
			cols: number
			rows: number
			cwd: string
			env: Record<string, string>
			encoding?: string | null
		},
	): HostPty
}

export type HostPtyLoader = () => Promise<HostPtyModule>

const requireFromCli = createRequire(import.meta.url)

export function hostPtyInstalled(): boolean {
	return ['@lydell/node-pty', 'node-pty'].some((name) => {
		try {
			requireFromCli.resolve(name)
			return true
		} catch {
			return false
		}
	})
}

/** The fallback's macOS prebuilds may be unpacked without execute bits. */
export async function makePtyHelpersExecutable(packageRoot: string): Promise<void> {
	for (const arch of ['arm64', 'x64']) {
		const helper = join(packageRoot, 'prebuilds', `darwin-${arch}`, 'spawn-helper')
		const info = await stat(helper).catch((error: NodeJS.ErrnoException) => {
			if (error.code === 'ENOENT') return undefined
			throw error
		})
		if (info?.isFile() && (info.mode & 0o111) !== 0o111) {
			await chmod(helper, (info.mode & 0o777) | 0o111)
		}
	}
}

/** Load from the CLI's dependencies so strict package layouts can find the optional binding. */
export async function loadHostPty(loader?: HostPtyLoader): Promise<HostPtyModule> {
	const load: HostPtyLoader =
		loader ??
		(async () => {
			let loaded: { default?: HostPtyModule } & HostPtyModule
			try {
				loaded = (await import('@lydell/node-pty')) as unknown as typeof loaded
			} catch {
				if (process.platform === 'darwin') {
					await makePtyHelpersExecutable(dirname(requireFromCli.resolve('node-pty/package.json')))
				}
				loaded = (await import('node-pty')) as unknown as typeof loaded
			}
			return typeof loaded.spawn === 'function' ? loaded : (loaded.default as HostPtyModule)
		})
	return (await loadPty(load as unknown as () => Promise<PtyModule>)) as unknown as HostPtyModule
}

/**
 * Stop the binding's Windows kill path from printing to this process's stderr.
 *
 * Killing a console session forks a helper that lists the console's processes, and
 * the helper writes `AttachConsole failed` to the inherited stderr whenever the
 * session is already gone. The parent is unaffected, but stderr is the desktop
 * application's diagnostic channel and the line is noise there. The fork is
 * redone with a piped stderr, for that one helper only.
 */
export function quietConptyHelper(
	cp: Pick<typeof childProcess, 'fork'> = childProcess,
	platform: NodeJS.Platform = process.platform,
): boolean {
	if (platform !== 'win32') return false
	const patched = cp.fork as typeof childProcess.fork & { quiet?: true }
	if (patched.quiet) return true
	const original = cp.fork
	const quiet = ((modulePath: string | URL, ...rest: unknown[]) => {
		if (!String(modulePath).includes('conpty_console_list_agent'))
			return (original as (...args: unknown[]) => childProcess.ChildProcess)(modulePath, ...rest)
		const args = Array.isArray(rest[0]) ? (rest[0] as string[]) : []
		const options = (Array.isArray(rest[0]) ? rest[1] : rest[0]) as
			| childProcess.ForkOptions
			| undefined
		return original(modulePath, args, { ...options, silent: true })
	}) as typeof childProcess.fork & { quiet?: true }
	quiet.quiet = true
	;(cp as { fork: typeof childProcess.fork }).fork = quiet
	return true
}

/** The program a terminal runs when the caller names none. */
export function defaultShell(
	env: NodeJS.ProcessEnv = process.env,
	platform: NodeJS.Platform = process.platform,
): string {
	if (platform === 'win32') return env.ComSpec || 'cmd.exe'
	return env.SHELL || (platform === 'darwin' ? '/bin/zsh' : '/bin/sh')
}

export function defaultTitle(command: string): string {
	const name = basename(command.replaceAll('\\', '/'))
	return name.replace(/\.(exe|cmd|bat)$/iu, '') || command
}

/**
 * The environment a terminal starts with: this process's own, minus what only
 * means something to this process, plus what a terminal program expects.
 *
 * `ELECTRON_RUN_AS_NODE` is how the desktop runs this very host; inherited into a
 * shell it would turn every Electron program started there into a plain Node
 * interpreter. A caller that wants it (to run the bundled CLI) sets it explicitly.
 */
export function buildPtyEnv(
	base: NodeJS.ProcessEnv,
	overrides: Readonly<Record<string, string | null>>,
	platform: NodeJS.Platform = process.platform,
): Record<string, string> {
	const env: Record<string, string> = {}
	for (const [name, value] of Object.entries(base))
		if (value !== undefined && name !== 'ELECTRON_RUN_AS_NODE') env[name] = value
	if (platform !== 'win32') {
		env.TERM = 'xterm-256color'
		env.COLORTERM = 'truecolor'
	}
	for (const [name, value] of Object.entries(overrides)) {
		if (value === null) {
			for (const existing of Object.keys(env))
				if (
					platform === 'win32' ? existing.toLowerCase() === name.toLowerCase() : existing === name
				)
					delete env[existing]
		} else env[name] = value
	}
	return env
}

/**
 * End a program and everything it started.
 *
 * POSIX: the program leads its own session, so its process group is its tree.
 * Windows: the console session's process list is what the binding kills, and a
 * tree kill by the system tool covers any stray descendant.
 */
export function killProcessTree(
	pty: Pick<HostPty, 'pid' | 'kill'>,
	signal: 'SIGHUP' | 'SIGTERM' | 'SIGKILL',
	platform: NodeJS.Platform = process.platform,
	run: (program: string, args: string[]) => void = (program, args) => {
		childProcess.execFile(program, args, { windowsHide: true }, () => undefined)
	},
): void {
	if (platform === 'win32') {
		try {
			pty.kill()
		} catch {
			/* Already gone. */
		}
		if (signal === 'SIGKILL' && pty.pid > 0) {
			const root = process.env.SystemRoot ?? process.env.windir
			run(root ? `${root}\\System32\\taskkill.exe` : 'taskkill', [
				'/pid',
				String(pty.pid),
				'/t',
				'/f',
			])
		}
		return
	}
	if (pty.pid > 0) {
		try {
			process.kill(-pty.pid, signal)
			return
		} catch {
			/* The group is gone or was never ours; fall through to the program itself. */
		}
	}
	try {
		pty.kill(signal)
	} catch {
		/* Already gone. */
	}
}

/**
 * The variable every program started in a terminal inherits, set to the terminal's id. A program
 * that leaves the tree early (`setsid` forks and its parent exits at once, so the program is
 * reparented before anything can walk down to it) still carries it in its environment.
 */
export const TERMINAL_MARKER = 'NAMZU_TERMINAL_ID'

/** How many times an empty environment is read again before it is believed. */
const ENVIRON_REREADS = 5

/**
 * A process's environment, read again while it comes back empty. A process caught inside `execve`
 * reads as empty for a moment, before the new image's environment is set up; measured on Linux,
 * one read in ten straight after a program printed its pid, and one re-read after a yield always
 * found it. A process whose environment really is empty (a kernel thread) cannot carry a marker,
 * so giving up after a few reads loses nothing.
 */
export async function readSettledEnviron(read: () => Promise<string>): Promise<string> {
	let environ = await read()
	for (let reread = 0; environ === '' && reread < ENVIRON_REREADS; reread++) {
		await new Promise<void>((resolve) => setImmediate(resolve))
		environ = await read()
	}
	return environ
}

/**
 * The processes whose starting environment holds `name=value`. Linux only, read from
 * `/proc/<pid>/environ`, which is readable for this user's own processes; elsewhere none.
 */
export async function processesCarrying(
	name: string,
	value: string,
	platform: NodeJS.Platform = process.platform,
): Promise<number[]> {
	if (platform !== 'linux') return []
	const entry = `${name}=${value}`
	const found: number[] = []
	const pids = (await readdir('/proc').catch(() => [] as string[])).filter(
		(pid) => /^\d+$/u.test(pid) && Number(pid) !== process.pid,
	)
	// A bounded number of reads at a time: a machine with thousands of processes costs a few
	// round trips, and the event loop is released between batches.
	for (let from = 0; from < pids.length; from += 64) {
		await Promise.all(
			pids.slice(from, from + 64).map(async (pid) => {
				try {
					const environ = await readSettledEnviron(() => readFile(`/proc/${pid}/environ`, 'utf8'))
					if (environ.split('\0').includes(entry)) found.push(Number(pid))
				} catch {
					/* Another user's process, or one that ended while the list was read. */
				}
			}),
		)
	}
	return found
}

/**
 * Every process below `root`, by walking parent links. Linux reads `/proc`, one entry at a time so
 * the event loop is never held; elsewhere `ps` lists them. Nothing below a missing pid is found.
 */
export async function descendantsOf(
	root: number,
	platform: NodeJS.Platform = process.platform,
): Promise<number[]> {
	const parents = new Map<number, number>()
	if (platform === 'linux') {
		for (const name of await readdir('/proc').catch(() => [] as string[])) {
			if (!/^\d+$/u.test(name)) continue
			try {
				const stat = await readFile(`/proc/${name}/stat`, 'utf8')
				// The command name may hold spaces and parentheses; the fields start after the last one.
				const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
				parents.set(Number(name), Number(fields[1]))
			} catch {
				/* The process ended while the list was read. */
			}
		}
	} else {
		const output = await new Promise<string>((done) => {
			childProcess.execFile('ps', ['-A', '-o', 'pid=,ppid='], { windowsHide: true }, (_e, out) =>
				done(typeof out === 'string' ? out : ''),
			)
		})
		for (const line of output.split('\n')) {
			const [pid, ppid] = line.trim().split(/\s+/u).map(Number)
			if (Number.isInteger(pid) && Number.isInteger(ppid))
				parents.set(pid as number, ppid as number)
		}
	}
	const found: number[] = []
	const queue = [root]
	while (queue.length > 0) {
		const parent = queue.shift() as number
		for (const [pid, ppid] of parents)
			if (ppid === parent && pid !== root && !found.includes(pid)) {
				found.push(pid)
				queue.push(pid)
			}
	}
	return found
}
