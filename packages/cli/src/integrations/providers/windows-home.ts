/**
 * The Windows account paired with a WSL process, found without ever stopping the
 * process to wait for Windows.
 *
 * Asking costs a round trip into Windows (about 35 ms when interop is healthy, the
 * whole time-out when it is not). Three callers need the answer: provider discovery,
 * the sign-in shared with the desktop application, and the network roster's secret.
 * They share one lookup:
 *
 *  - the Windows command is started asynchronously, by absolute path under the drive
 *    mount root `/etc/wsl.conf` sets, never through PATH (the answer decides where a
 *    credential may be read, so a project-local `cmd.exe` must not redirect it);
 *  - the answer is kept on disk under the Namzu home, keyed by distro and Linux user, so
 *    the next start has it before anything is asked; it is asked again in the background
 *    a moment after start, so a profile that moved heals on the start after;
 *  - a failure or time-out is remembered for the process and, for a minute, on disk, so a
 *    broken interop is paid for once and never again by the callers that follow.
 *
 * Nothing here blocks the event loop and nothing throws. Native Linux never starts a
 * process.
 */

import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { temporaryNameFor } from '../../temp-name.js'

import { readWslMountRoot, wslSystem32 } from '../../context/environment.js'
import { resolveNamzuHome } from '../state/home.js'

const DEFAULT_MOUNT_ROOT = '/mnt/'

/**
 * Convert an absolute Windows path into the drive mount WSL exposes, under
 * `mountRoot` (`/mnt/` unless `/etc/wsl.conf` moves it).
 */
export function windowsPathToWsl(
	path: string,
	mountRoot: string = DEFAULT_MOUNT_ROOT,
): string | null {
	const normalized = path.trim().replaceAll('\\', '/')
	const match = /^([A-Za-z]):\/(.+)$/u.exec(normalized)
	if (!match?.[1] || !match[2] || match[2].split('/').includes('..')) return null
	return `${mountRoot}${match[1].toLowerCase()}/${match[2]}`
}

/** How long one ask may run before it is given up and remembered as a failure. */
const ASK_TIMEOUT_MS = 1_000
/** How long a failure is remembered on disk. */
const FAILED_TTL_MS = 60_000
/** How long after start a cached answer is checked again in the background. */
const RECHECK_DELAY_MS = 1_500
/** Longest a start-up step waits for a first-ever answer. */
export const DISCOVERY_WAIT_MS = 300
const MAX_CACHE_BYTES = 16 * 1024
const MAX_CACHE_ENTRIES = 8
const MAX_ANSWER_BYTES = 4 * 1024

/** The paired home in both spellings: the Windows path and where WSL mounts it. */
export interface WindowsHomeAnswer {
	readonly windows: string
	readonly unix: string
}

export interface WindowsHomeDeps {
	/** Runs the command and resolves its stdout; must stop the process when `signal` aborts. */
	readonly run?: (command: string, args: readonly string[], signal: AbortSignal) => Promise<string>
	readonly now?: () => number
	/** The file that remembers answers. Default: `<namzu home>/cache/windows-home.json`. */
	readonly cacheFile?: string
	readonly mountRoot?: string
	readonly command?: string
	readonly timeoutMs?: number
	readonly recheckDelayMs?: number
	/** Whether the command exists. Default: a regular file. */
	readonly exists?: (path: string) => boolean
}

type CacheRecord =
	| { readonly kind: 'home'; readonly windows: string; readonly at: number }
	| { readonly kind: 'failed'; readonly at: number }

interface Entry {
	/** undefined: not known yet; null: known to be absent; otherwise the answer. */
	answer: WindowsHomeAnswer | null | undefined
	/** The first answer there is: the cache's, or the first ask's. */
	readonly ready: Promise<WindowsHomeAnswer | null>
	/** An answer from Windows itself in this process (starts the ask if it has not started). */
	readonly verify: () => Promise<WindowsHomeAnswer | null>
	/** Settles when every disk write this entry made has finished. */
	readonly done: Promise<void>
}

export interface WindowsHomeLookup {
	/** The answer known right now without asking: memory, then the disk cache. Never starts a process. */
	peek(env?: NodeJS.ProcessEnv): WindowsHomeAnswer | null
	/** Start the lookup if it has not started. Idempotent; never throws. */
	start(env?: NodeJS.ProcessEnv): void
	/**
	 * The answer for start-up: immediate when memory or the disk cache has one, otherwise
	 * waits at most `waitMs` for the first ask and then goes on without it (the ask
	 * keeps running and lands in memory and in the cache).
	 */
	forDiscovery(env?: NodeJS.ProcessEnv, waitMs?: number): Promise<WindowsHomeAnswer | null>
	/** The answer Windows gives now, shared by every caller in this process. */
	fresh(env?: NodeJS.ProcessEnv): Promise<WindowsHomeAnswer | null>
	/** Test seam: resolves when the disk writes started so far are finished. */
	idle(env?: NodeJS.ProcessEnv): Promise<void>
}

function isWsl(env: NodeJS.ProcessEnv): boolean {
	return Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP)
}

function linuxUser(env: NodeJS.ProcessEnv): string {
	try {
		return userInfo().username
	} catch {
		return env.USER ?? ''
	}
}

function cacheKey(env: NodeJS.ProcessEnv): string {
	return `${env.WSL_DISTRO_NAME ?? ''}\u0000${linuxUser(env)}`
}

function parseAnswer(raw: string, mountRoot: string): WindowsHomeAnswer | null {
	const windows = raw.trim()
	if (!windows || windows.includes('%')) return null
	const unix = windowsPathToWsl(windows, mountRoot)
	return unix === null ? null : { windows, unix }
}

function defaultRun(
	command: string,
	args: readonly string[],
	signal: AbortSignal,
): Promise<string> {
	return new Promise((resolve, reject) => {
		try {
			// SIGKILL: the interop shim in front of a Windows process does not honour
			// SIGTERM, so an ask that overran would otherwise be left running.
			const child = spawn(command, [...args], {
				signal,
				killSignal: 'SIGKILL',
				windowsHide: true,
				stdio: ['ignore', 'pipe', 'ignore'],
			})
			let out = ''
			child.stdout.setEncoding('utf8')
			child.stdout.on('data', (chunk: string) => {
				if (out.length < MAX_ANSWER_BYTES) out += chunk
			})
			child.on('error', reject)
			child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error('exit'))))
		} catch (error) {
			reject(error)
		}
	})
}

function defaultCacheFile(env: NodeJS.ProcessEnv): string | undefined {
	try {
		return join(resolveNamzuHome({ env }), 'cache', 'windows-home.json')
	} catch {
		return undefined
	}
}

function readRecords(file: string | undefined): Record<string, CacheRecord> {
	if (!file) return {}
	try {
		if (statSync(file).size > MAX_CACHE_BYTES) return {}
		const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
		const entries = (parsed as { v?: unknown; entries?: unknown } | null)?.entries
		if ((parsed as { v?: unknown } | null)?.v !== 1 || typeof entries !== 'object' || !entries) {
			return {}
		}
		const clean: Record<string, CacheRecord> = {}
		for (const [key, value] of Object.entries(entries)) {
			const item = value as { kind?: unknown; windows?: unknown; at?: unknown } | null
			if (!item || typeof item.at !== 'number' || !Number.isFinite(item.at)) continue
			if (item.kind === 'failed') clean[key] = { kind: 'failed', at: item.at }
			else if (item.kind === 'home' && typeof item.windows === 'string') {
				clean[key] = { kind: 'home', windows: item.windows, at: item.at }
			}
		}
		return clean
	} catch {
		return {}
	}
}

function writeRecord(file: string | undefined, key: string, record: CacheRecord): void {
	if (!file) return
	const temporary = temporaryNameFor(file)
	try {
		const entries = readRecords(file)
		delete entries[key]
		entries[key] = record
		const kept = Object.entries(entries)
			.sort((a, b) => a[1].at - b[1].at)
			.slice(-MAX_CACHE_ENTRIES)
		mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
		writeFileSync(temporary, JSON.stringify({ v: 1, entries: Object.fromEntries(kept) }), {
			mode: 0o600,
		})
		renameSync(temporary, file)
	} catch {
		try {
			unlinkSync(temporary)
		} catch {
			// nothing to remove
		}
	}
}

export function createWindowsHomeLookup(deps: WindowsHomeDeps = {}): WindowsHomeLookup {
	const entries = new Map<string, Entry>()
	const now = deps.now ?? Date.now
	const run = deps.run ?? defaultRun
	const exists =
		deps.exists ??
		((path: string) => {
			try {
				return statSync(path).isFile()
			} catch {
				return false
			}
		})

	function begin(env: NodeJS.ProcessEnv): Entry {
		if (!isWsl(env)) {
			const none = Promise.resolve(null)
			return { answer: null, ready: none, verify: () => none, done: Promise.resolve() }
		}
		const { mountRoot, command, full } = target(env)
		const file = deps.cacheFile ?? defaultCacheFile(env)
		const key = cacheKey(env)
		const cached = readRecords(file)[key]
		let pending: Promise<void> = Promise.resolve()

		const ask = async (): Promise<WindowsHomeAnswer | null> => {
			if (!exists(command)) return null
			const controller = new AbortController()
			let timer: ReturnType<typeof setTimeout> | undefined
			const timedOut = new Promise<null>((resolve) => {
				timer = setTimeout(() => {
					controller.abort()
					resolve(null)
				}, deps.timeoutMs ?? ASK_TIMEOUT_MS)
			})
			try {
				const output = run(
					command,
					['/d', '/s', '/c', 'echo', '%USERPROFILE%'],
					controller.signal,
				).then(
					(text) => parseAnswer(String(text), mountRoot),
					() => null,
				)
				return await Promise.race([output, timedOut])
			} catch {
				return null
			} finally {
				if (timer !== undefined) clearTimeout(timer)
			}
		}

		const remember = (record: CacheRecord) => {
			pending = pending.then(() => writeRecord(file, key, record))
		}

		let entry: Entry
		if (cached?.kind === 'failed' && now() - cached.at < FAILED_TTL_MS) {
			const none = Promise.resolve(null)
			entry = { answer: null, ready: none, verify: () => none, done: Promise.resolve() }
			entries.set(full, entry)
			return entry
		}

		const cachedAnswer = cached?.kind === 'home' ? parseAnswer(cached.windows, mountRoot) : null
		let verification: Promise<WindowsHomeAnswer | null> | undefined
		const holder: { answer: WindowsHomeAnswer | null | undefined } = {
			answer: cachedAnswer ?? undefined,
		}
		const verify = (): Promise<WindowsHomeAnswer | null> => {
			verification ??= ask().then((fresh) => {
				if (fresh) {
					const changed = holder.answer?.windows !== fresh.windows
					holder.answer = fresh
					if (changed) remember({ kind: 'home', windows: fresh.windows, at: now() })
				} else if (holder.answer === undefined) {
					// Nothing cached to fall back on: this process now knows there is no answer,
					// and so, for a minute, does the next start.
					holder.answer = null
					remember({ kind: 'failed', at: now() })
				}
				return fresh
			})
			return verification
		}

		let ready: Promise<WindowsHomeAnswer | null>
		if (cachedAnswer) {
			ready = Promise.resolve(cachedAnswer)
			// Checked again a moment after start, off the start-up path. An unref'd timer
			// never keeps a short command alive.
			const timer = setTimeout(() => void verify(), deps.recheckDelayMs ?? RECHECK_DELAY_MS)
			timer.unref?.()
		} else {
			ready = verify()
		}
		entry = {
			get answer() {
				return holder.answer
			},
			set answer(value) {
				holder.answer = value
			},
			ready,
			verify,
			get done() {
				return pending
			},
		}
		entries.set(full, entry)
		return entry
	}

	function target(env: NodeJS.ProcessEnv) {
		const mountRoot = deps.mountRoot ?? readWslMountRoot()
		const command = deps.command ?? `${wslSystem32(mountRoot)}/cmd.exe`
		return { mountRoot, command, full: `${cacheKey(env)}\u0000${mountRoot}\u0000${command}` }
	}

	function entryFor(env: NodeJS.ProcessEnv): Entry {
		if (!isWsl(env)) return begin(env)
		return entries.get(target(env).full) ?? begin(env)
	}

	return {
		peek(env = process.env) {
			if (!isWsl(env)) return null
			try {
				const { mountRoot, full } = target(env)
				const entry = entries.get(full)
				if (entry) return entry.answer ?? null
				// Not started: the disk cache's answer, read without starting anything.
				const record = readRecords(deps.cacheFile ?? defaultCacheFile(env))[cacheKey(env)]
				return record?.kind === 'home' ? parseAnswer(record.windows, mountRoot) : null
			} catch {
				return null
			}
		},
		start(env = process.env) {
			try {
				entryFor(env)
			} catch {
				// a lookup that cannot start is an ordinary "no second home"
			}
		},
		async forDiscovery(env = process.env, waitMs = DISCOVERY_WAIT_MS) {
			try {
				const entry = entryFor(env)
				if (entry.answer !== undefined) return entry.answer
				let timer: ReturnType<typeof setTimeout> | undefined
				const gaveUp = new Promise<null>((resolve) => {
					timer = setTimeout(() => resolve(null), waitMs)
				})
				try {
					return await Promise.race([entry.ready, gaveUp])
				} finally {
					if (timer !== undefined) clearTimeout(timer)
				}
			} catch {
				return null
			}
		},
		async fresh(env = process.env) {
			try {
				return await entryFor(env).verify()
			} catch {
				return null
			}
		},
		async idle(env = process.env) {
			try {
				await entryFor(env).done
			} catch {
				// nothing to wait for
			}
		},
	}
}

const shared = createWindowsHomeLookup()

/** The paired Windows home as WSL mounts it, from what is already known; never starts a process. */
export function peekWindowsHome(env: NodeJS.ProcessEnv = process.env): string | null {
	return shared.peek(env)?.unix ?? null
}

/** Start the shared lookup now; call it as early as the process can. */
export function primeWindowsHome(env: NodeJS.ProcessEnv = process.env): void {
	shared.start(env)
}

/** The paired home for provider discovery: waits at most a moment for a first-ever answer. */
export async function windowsHomeForDiscovery(
	env: NodeJS.ProcessEnv = process.env,
	waitMs?: number,
): Promise<string | null> {
	return (await shared.forDiscovery(env, waitMs))?.unix ?? null
}

/** The Windows spelling of the paired home (`C:\Users\name`) as Windows answers it now. */
export async function freshWindowsProfile(
	env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
	return (await shared.fresh(env))?.windows ?? null
}
