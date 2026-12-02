import {
	closeSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { temporaryNameFor } from './temp-name.js'

/**
 * The start-up record: what each start of Namzu spent its time on.
 *
 * Every interactive start, and every `exec` or `-p` run, keeps a few named
 * spans (how long the modules took to load, when the first byte and the first
 * frame reached the terminal, how long provider discovery ran, how long the
 * session index took to open, how long the session took to build and which
 * parts of it were slow, and when the start was ready). The last
 * {@link KEEP_STARTS} starts are kept in `<namzu home>/logs/startup.jsonl`, one
 * line each, and `namzu debug startup` prints them.
 *
 * What it holds: span names from a fixed vocabulary, times in milliseconds on
 * the process's own monotonic clock (0 is the moment the process started), the
 * mode, the CLI version, the platform and whether it is WSL. What it never
 * holds: a path, a file's contents, a prompt, a provider key, a token, a user
 * name. A span is named for the step, never for what the step touched.
 *
 * Cost: a span is one clock read and one array push; the whole record is one
 * append at the moment the start is ready (one open, one write, one `fstat`,
 * one close). It never reads the file back on that path: only when the file
 * has grown past {@link TRIM_BYTES} is it rewritten with the last
 * {@link KEEP_STARTS} lines, which is once every ~20 starts.
 *
 * Never a reason to fail: a home that does not exist, a read-only folder or a
 * full disk each leave the start unrecorded and say nothing. It does not
 * create the Namzu home (the compile cache's rule): a launch with a wrong
 * `NAMZU_HOME` makes no directory there. `NAMZU_STARTUP_RECORD=off` switches
 * it off.
 */

/** How many starts the file keeps. */
export const KEEP_STARTS = 20
/** The file is rewritten to its last {@link KEEP_STARTS} lines past this size. */
const TRIM_BYTES = 32 * 1024
/** A span beyond this many is dropped; one start never writes more than a line of about 2 KB. */
const MAX_SPANS = 48
const MAX_NAME = 40

/** One span: name, start (ms since the process started), duration (ms), and how many times it ran. */
export type SpanRow = readonly [name: string, startMs: number, durationMs: number, count?: number]

export type StartMode = 'tui' | 'exec'

export interface StartRecord {
	/** ISO time the start was recorded. */
	readonly at: string
	readonly mode: StartMode
	readonly cli: string
	readonly platform: string
	readonly wsl: boolean
	/** `ready` once the start got there; `ended` when the process ended first. */
	readonly outcome: 'ready' | 'ended'
	/** Milliseconds since the process started when the start was ready; null when it never was. */
	readonly readyMs: number | null
	readonly spans: readonly SpanRow[]
}

export interface RecorderOptions {
	/** Monotonic milliseconds since the process started. Default: `performance.now()`. */
	readonly now?: () => number
	/** Where the file goes: a folder that already exists. Default: the Namzu home, when it exists. */
	readonly dir?: () => string | null
	readonly env?: NodeJS.ProcessEnv
	readonly clock?: () => Date
}

export interface Recorder {
	/** Milliseconds since the process started. */
	now(): number
	/** A span that ran from `startMs` until now (or `endMs`). The same name again adds to the first. */
	span(name: string, startMs: number, endMs?: number): void
	/** A moment, as a span of no length. */
	mark(name: string): void
	/** A span from an earlier mark until now; nothing when that mark was never made. */
	since(name: string, fromMark: string): void
	/** Time an async step. The span is recorded however the step ends. */
	time<T>(name: string, step: () => Promise<T>): Promise<T>
	/** Time a synchronous step. */
	timeSync<T>(name: string, step: () => T): T
	/** From now on this process is a recorded start. Spans before it are kept. */
	begin(mode: StartMode, version: string): void
	/** The start is ready: write the record, once. */
	ready(): void
	/** The process ends: write the record when the start was begun and not yet written. */
	end(): void
	/** What would be written now; for tests and `namzu debug startup`. */
	snapshot(outcome: 'ready' | 'ended'): StartRecord | null
}

const SPAN_NAME = /^[a-z0-9_.]+$/

function round(value: number): number {
	return Math.round(value * 10) / 10
}

/** The folder the record lives in, or null when there is none to use. */
export function startupRecordDir(
	env: NodeJS.ProcessEnv = process.env,
	home: () => string = homedir,
): string | null {
	try {
		const configured = env.NAMZU_HOME
		const namzuHome =
			configured === undefined || configured.length === 0 ? resolve(home(), '.namzu') : configured
		if (namzuHome.includes('\0') || !statSync(namzuHome).isDirectory()) return null
		return join(namzuHome, 'logs')
	} catch {
		return null
	}
}

export const STARTUP_FILE = 'startup.jsonl'

/** Append one record; rewrite the file with its last lines when it has grown. */
export function appendStartRecord(dir: string, record: StartRecord): void {
	const file = join(dir, STARTUP_FILE)
	const line = `${JSON.stringify(record)}\n`
	let fd: number
	try {
		fd = openSync(file, 'a', 0o600)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
		try {
			mkdirSync(dir, { recursive: true, mode: 0o700 })
			fd = openSync(file, 'a', 0o600)
		} catch {
			return
		}
	}
	let size = 0
	try {
		writeSync(fd, line)
		size = fstatSync(fd).size
	} finally {
		closeSync(fd)
	}
	if (size > TRIM_BYTES) trimStartFile(file)
}

function trimStartFile(file: string): void {
	try {
		const lines = readFileSync(file, 'utf8')
			.split('\n')
			.filter((l) => l.length > 0)
		const tmp = temporaryNameFor(file)
		writeFileSync(tmp, `${lines.slice(-KEEP_STARTS).join('\n')}\n`, { mode: 0o600 })
		renameSync(tmp, file)
	} catch {
		// A file that cannot be shortened is shortened by the next start.
	}
}

export function createRecorder(options: RecorderOptions = {}): Recorder {
	const env = options.env ?? process.env
	const now = options.now ?? (() => performance.now())
	const clock = options.clock ?? (() => new Date())
	const dir = options.dir ?? (() => startupRecordDir(env))
	const spans: [string, number, number, number][] = []
	const index = new Map<string, number>()
	let mode: StartMode | null = null
	let version = ''
	let written = false
	let readyAt: number | null = null

	const off = (): boolean => {
		const value = env.NAMZU_STARTUP_RECORD?.toLowerCase()
		return value === 'off' || value === '0' || value === 'false'
	}

	function span(name: string, startMs: number, endMs: number = now()): void {
		if (name.length > MAX_NAME || !SPAN_NAME.test(name)) return
		const duration = Math.max(0, endMs - startMs)
		const at = index.get(name)
		if (at !== undefined) {
			const row = spans[at] as [string, number, number, number]
			row[2] += duration
			row[3] += 1
			return
		}
		if (spans.length >= MAX_SPANS) return
		index.set(name, spans.length)
		spans.push([name, startMs, duration, 1])
	}

	function snapshot(outcome: 'ready' | 'ended'): StartRecord | null {
		if (mode === null) return null
		const rows: SpanRow[] = spans.map(([name, start, duration, count]) =>
			count > 1
				? [name, round(start), round(duration), count]
				: [name, round(start), round(duration)],
		)
		return {
			at: clock().toISOString(),
			mode,
			cli: version,
			platform: `${process.platform}-${process.arch}`,
			wsl: Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP),
			outcome,
			readyMs: readyAt === null ? null : round(readyAt),
			spans: rows,
		}
	}

	function write(outcome: 'ready' | 'ended'): void {
		if (written || mode === null || off()) return
		written = true
		try {
			const folder = dir()
			const record = snapshot(outcome)
			if (folder !== null && record !== null) appendStartRecord(folder, record)
		} catch {
			// A start that cannot be recorded is still a start.
		}
	}

	return {
		now,
		span,
		mark(name) {
			const at = now()
			span(name, at, at)
		},
		since(name, fromMark) {
			const at = index.get(fromMark)
			if (at !== undefined) span(name, (spans[at] as [string, number, number, number])[1])
		},
		async time(name, step) {
			const started = now()
			try {
				return await step()
			} finally {
				span(name, started)
			}
		},
		timeSync(name, step) {
			const started = now()
			try {
				return step()
			} finally {
				span(name, started)
			}
		},
		begin(next, cliVersion) {
			if (mode !== null) return
			mode = next
			version = cliVersion
		},
		ready() {
			if (mode === null || written) return
			readyAt = now()
			span('ready', readyAt, readyAt)
			write('ready')
		},
		end() {
			write('ended')
		},
		snapshot,
	}
}

let processRecorder: Recorder | undefined

/** The process's recorder. Created on first use; inert until `begin` is called. */
export function startupRecorder(): Recorder {
	processRecorder ??= createRecorder()
	return processRecorder
}

/** Replace the process's recorder; for tests. */
export function setStartupRecorder(recorder: Recorder | undefined): void {
	processRecorder = recorder
}

/** The process starts being recorded as `mode`; written when ready, or when the process ends first. */
export function beginStartupRecord(mode: StartMode, version: string): void {
	const recorder = startupRecorder()
	recorder.begin(mode, version)
	if (!exitHooked) {
		exitHooked = true
		process.once('exit', () => startupRecorder().end())
	}
}

let exitHooked = false

/** A span from `startMs` to now. */
export function startupSpan(name: string, startMs: number): void {
	startupRecorder().span(name, startMs)
}

export function startupMark(name: string): void {
	startupRecorder().mark(name)
}

/** A span from an earlier mark until now. */
export function startupSince(name: string, fromMark: string): void {
	startupRecorder().since(name, fromMark)
}

export function startupNow(): number {
	return startupRecorder().now()
}

export function startupTime<T>(name: string, step: () => Promise<T>): Promise<T> {
	return startupRecorder().time(name, step)
}

export function startupTimeSync<T>(name: string, step: () => T): T {
	return startupRecorder().timeSync(name, step)
}

/** The start is ready for input (a terminal) or for its first turn (`exec`). */
export function startupReady(): void {
	startupRecorder().ready()
}

// ---- reading ----------------------------------------------------------------

/** The last starts in `dir`, oldest first. A line that does not parse is skipped. */
export function readStartRecords(dir: string, limit: number = KEEP_STARTS): StartRecord[] {
	let text: string
	try {
		text = readFileSync(join(dir, STARTUP_FILE), 'utf8')
	} catch {
		return []
	}
	const out: StartRecord[] = []
	for (const line of text.split('\n')) {
		if (line.length === 0) continue
		try {
			const value = JSON.parse(line) as Partial<StartRecord>
			if (
				typeof value.at === 'string' &&
				(value.mode === 'tui' || value.mode === 'exec') &&
				Array.isArray(value.spans)
			) {
				out.push({
					at: value.at,
					mode: value.mode,
					cli: typeof value.cli === 'string' ? value.cli : '',
					platform: typeof value.platform === 'string' ? value.platform : '',
					wsl: value.wsl === true,
					outcome: value.outcome === 'ready' ? 'ready' : 'ended',
					readyMs: typeof value.readyMs === 'number' ? value.readyMs : null,
					spans: value.spans.filter(
						(row): row is SpanRow =>
							Array.isArray(row) &&
							typeof row[0] === 'string' &&
							typeof row[1] === 'number' &&
							typeof row[2] === 'number',
					),
				})
			}
		} catch {
			// a torn or foreign line
		}
	}
	return out.slice(-Math.min(Math.max(1, limit), KEEP_STARTS))
}

/**
 * The spans of a start, slowest first. A span another span nests under
 * (`session_build` holds `session_build.skills`) is a container: it is listed
 * after the steps inside it, so the first row names the step that was slow and
 * not the whole it sits in.
 */
export function slowestFirst(record: StartRecord): SpanRow[] {
	const names = record.spans.map((row) => row[0])
	const isContainer = (name: string): boolean => names.some((other) => other.startsWith(`${name}.`))
	const timed = record.spans.filter((row) => row[2] > 0)
	const byTime = (a: SpanRow, b: SpanRow): number => b[2] - a[2]
	return [
		...timed.filter((row) => !isContainer(row[0])).sort(byTime),
		...timed.filter((row) => isContainer(row[0])).sort(byTime),
	]
}
