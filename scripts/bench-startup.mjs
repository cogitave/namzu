#!/usr/bin/env node
// Startup benchmark for the Namzu CLI. Reproducible by anyone with a built checkout:
//
//   pnpm -r build && node scripts/bench-startup.mjs [--runs 7] [--build <bin.js>] [--out result.json]
//
// It measures, against a local fake model server (no real or paid model call is made):
//   version / help      spawn to exit of `namzu --version` / `namzu --help`
//   tui first byte      spawn to the first byte on the pseudo-terminal
//   tui first frame     spawn to the composer box (its rule line), still loading
//   tui ready           spawn to the composer's "❯" prompt glyph (never the placeholder text, which
//                       changes), in a trusted folder: THE FIRST FRAME (see "what ready means" below)
//   tui phases          from the start-up record the build itself writes (packages/cli/src/
//                       startup-record.ts, the same file `namzu debug startup` prints): first frame,
//                       provider discovery, session ready, and whether a key typed at the first
//                       frame is still in the composer once the session is ready
//   exec request        `namzu exec hello`, spawn to the request arriving at the fake server,
//                       with stdin a terminal, an open pipe nobody writes to, and /dev/null
//   many logs           the exec request and the TUI's session-ready with 2,500 session logs and no index in the
//                       home: opening the session store reads none of them, so both stay at the plain start's budget
//   modules             ES modules loaded at `--version` and at the TUI's first frame
//   rss                 peak resident set size (Linux only, from /proc VmHWM)
//
// --check turns the same machinery into a gate (see "the budget check" at the bottom): a lean
// set of metrics, a fresh process per sample, the median of at least five, CPU time recorded
// beside wall time, each compared with a budget committed in scripts/bench-startup.budgets.json.
// It adds one metric the manual run lacks: resuming a large generated session.
//
// What "ready" means, and why `tui-ready` (reference 670 ms) is not the 1.1 s of the start-up study
// =========================================================================================
// The two numbers end at different points of the same start. `tui-ready` stops at the first "❯"
// in the output, which is the composer box of the FIRST FRAME: the banner and the box are drawn
// once the modules are loaded, while provider discovery and the whole session build are still
// ahead. The study (1.1 to 1.2 s on a 32-core machine) stopped later, where the footer's
// "discovering providers…" went away: the session was built and a message could be sent. On the
// same build the first frame is about 0.5 to 0.6 s and the session is ready at about 1.1 to 1.2 s.
// The 670 ms reference was calibrated on 2 cores on 2026-11-01 against the first frame, so it never
// covered the session build, and a slowdown there (the 400 ms of `@namzu/browser` the start-up
// record now names) passed the gate. The phase metrics below close that gap. Since the composer
// takes typing from the first frame, the first frame is when typing can begin and "session ready"
// is when a send can leave; the gate measures both, and no existing budget is changed.
//
// Every run gets a fresh HOME and NAMZU_HOME under --work (default: a temp directory),
// WSL_DISTRO_NAME / WSL_INTEROP / CI unset and, with --strip-mnt (default on), every /mnt/*
// entry removed from PATH. Nothing here touches an installed Namzu.

import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	statSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadViolations } from './startup-load-rules.mjs'

const MIN_CHECK_SAMPLES = 5
// Committed beside this script, deliberately not a flag or an environment variable: a budget
// that a run can loosen is a measurement, not a gate.
const BUDGETS_FILE = join(dirname(fileURLToPath(import.meta.url)), 'bench-startup.budgets.json')
// The generated session the resume metric opens: 400 turns, each a question and three long
// answers, so about 2,400 log records and 2 MB.
const RESUME_TURNS = 400
/** How many small session logs the many-logs home holds: enough that reading them all is a visible cost. */
const MANY_LOGS = 2500
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function parseArgs(argv) {
	const opts = {
		runs: 7,
		build: join(root, 'packages/cli/dist/bin.js'),
		out: null,
		work: null,
		only: null,
		stripMnt: true,
		sharedCache: true,
		modelsDelay: 0,
		check: false,
	}
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i]
		if (a === '--runs') opts.runs = Number(argv[++i])
		else if (a === '--build') opts.build = resolve(argv[++i])
		else if (a === '--out') opts.out = resolve(argv[++i])
		else if (a === '--work') opts.work = resolve(argv[++i])
		else if (a === '--only') opts.only = new Set(argv[++i].split(','))
		else if (a === '--models-delay') opts.modelsDelay = Number(argv[++i])
		else if (a === '--check') opts.check = true
		else if (a === '--no-strip-mnt') opts.stripMnt = false
		else if (a === '--cold-cache') opts.sharedCache = false
		else if (a === '--help' || a === '-h') {
			process.stdout.write(
				'Usage: node scripts/bench-startup.mjs [--runs N] [--build <bin.js>] [--out <file.json>]\n' +
					'       [--work <dir>] [--only version,help,tui,exec] [--no-strip-mnt] [--cold-cache] [--models-delay <ms>]\n' +
					'       node scripts/bench-startup.mjs --check [--runs N>=5] [--work <dir>] [--out <file.json>]\n',
			)
			process.exit(0)
		} else throw new Error(`unknown option ${a}`)
	}
	if (!Number.isFinite(opts.modelsDelay) || opts.modelsDelay < 0)
		throw new Error('--models-delay must be a number of milliseconds')
	if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs must be a positive integer')
	if (opts.check) {
		if (!argv.includes('--runs')) opts.runs = MIN_CHECK_SAMPLES
		if (opts.runs < MIN_CHECK_SAMPLES) throw new Error(`--check needs --runs of at least ${MIN_CHECK_SAMPLES}: a median of fewer is noise`)
	}
	if (!existsSync(opts.build)) throw new Error(`${opts.build} does not exist; run pnpm -r build first`)
	return opts
}

const opts = parseArgs(process.argv.slice(2))
const work = opts.work ?? mkdtempSync(join(tmpdir(), 'namzu-bench-'))
mkdirSync(work, { recursive: true })
const want = (name) => opts.only === null || opts.only.has(name)

const requireFromCli = createRequire(join(root, 'packages/cli/package.json'))
const redirect = join(root, 'packages/desktop/e2e/redirect-fetch.cjs')

// ---- the fake model server -------------------------------------------------------------

function startFakeModel() {
	const log = []
	const server = createServer((req, res) => {
		const arrived = Date.now()
		const chunks = []
		req.on('data', (c) => chunks.push(c))
		req.on('end', () => {
			const path = new URL(req.url, 'http://x').pathname
			if (path.endsWith('/models')) {
				const body = JSON.stringify({
					object: 'list',
					data: [{ id: 'claude-sonnet-5-5', object: 'model', created: 1, owned_by: 'bench' }],
				})
				// --models-delay holds the model listing back, to show whether anything waits for it.
				setTimeout(() => {
					res.setHeader('content-type', 'application/json')
					res.end(body)
				}, opts.modelsDelay)
				return
			}
			let parsed = {}
			try {
				parsed = JSON.parse(Buffer.concat(chunks).toString())
			} catch {}
			log.push({ at: arrived, path, body: Buffer.concat(chunks).toString() })
			const id = 'chatcmpl-bench'
			const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
			const frame = (delta, finish) =>
				`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: parsed.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
			if (!parsed.stream) {
				res.setHeader('content-type', 'application/json')
				res.end(
					JSON.stringify({
						id,
						object: 'chat.completion',
						created: 1,
						model: parsed.model,
						choices: [{ index: 0, message: { role: 'assistant', content: 'PONG' }, finish_reason: 'stop' }],
						usage,
					}),
				)
				return
			}
			res.writeHead(200, { 'content-type': 'text/event-stream' })
			res.write(frame({ role: 'assistant', content: 'PONG' }, null))
			res.write(frame({}, 'stop'))
			res.end('data: [DONE]\n\n')
		})
	})
	return new Promise((ok) =>
		server.listen(0, '127.0.0.1', () =>
			ok({ url: `http://127.0.0.1:${server.address().port}`, log, close: () => server.close() }),
		),
	)
}

// ---- environment -----------------------------------------------------------------------

let homeCounter = 0
function freshHome(label, { logsFrom } = {}) {
	const home = join(work, `${label}-${++homeCounter}`)
	rmSync(home, { recursive: true, force: true })
	mkdirSync(join(home, '.namzu'), { recursive: true })
	const project = join(home, 'proj')
	mkdirSync(join(project, 'src'), { recursive: true })
	writeFileSync(join(project, 'README.md'), '# proj\n')
	writeFileSync(join(project, 'src', 'a.ts'), 'export const a = 1\n')
	spawnSync('git', ['init', '-q', '.'], { cwd: project })
	if (opts.sharedCache) {
		// A person's V8 compile cache outlives a launch because it lives in their
		// Namzu home. Every run here gets a fresh home, so the cache directory is
		// a link to one shared folder; --cold-cache measures a first run instead.
		const shared = join(work, 'shared-cache')
		mkdirSync(shared, { recursive: true })
		symlinkSync(shared, join(home, '.namzu', 'cache'), 'dir')
	}
	writeFileSync(
		join(home, '.namzu', 'preferences.json'),
		JSON.stringify({ version: 3, providers: [{ id: 'openai', model: 'claude-sonnet-5-5' }], subagents: { active: [] } }),
	)
	writeFileSync(join(home, '.namzu', 'trust.json'), JSON.stringify({ version: 1, trusted: [project] }))
	// A home that already holds many session logs and no index, as a long-used install does.
	if (logsFrom) cpSync(logsFrom, join(home, '.namzu', 'projects'), { recursive: true })
	return { home, project }
}

const SECRET_VARS = [
	'ANTHROPIC_API_KEY',
	'ANTHROPIC_TOKEN',
	'CLAUDE_CODE_OAUTH_TOKEN',
	'OPENAI_API_KEY',
	'GEMINI_API_KEY',
	'GOOGLE_API_KEY',
	'DEEPSEEK_API_KEY',
	'OPENROUTER_API_KEY',
	'OPENCODE_API_KEY',
	'OPENCODE_ZEN_API_KEY',
]

function benchEnv(home, { modelUrl, loadLog } = {}) {
	const env = { ...process.env }
	// NAMZU_STARTUP_RECORD: the phase metrics read the build's own start-up record, so it is on.
	for (const k of ['WSL_DISTRO_NAME', 'WSL_INTEROP', 'CI', 'NODE_OPTIONS', 'GITHUB_ACTIONS', 'NAMZU_STARTUP_RECORD', ...SECRET_VARS]) delete env[k]
	env.HOME = home
	env.USERPROFILE = home
	env.NAMZU_HOME = join(home, '.namzu')
	env.TERM = 'xterm-256color'
	if (opts.stripMnt && process.platform !== 'win32') {
		env.PATH = (env.PATH ?? '').split(':').filter((p) => !p.startsWith('/mnt')).join(':')
	}
	const nodeOptions = []
	if (modelUrl) {
		env.NAMZU_E2E_MODEL_URL = modelUrl
		env.OPENAI_API_KEY = 'bench-not-a-secret'
		nodeOptions.push(`--require=${redirect}`)
	}
	if (loadLog) {
		env.NAMZU_BENCH_LOADLOG = loadLog
		nodeOptions.push(`--import=${loaderHookUrl}`)
	}
	if (nodeOptions.length > 0) env.NODE_OPTIONS = nodeOptions.join(' ')
	return env
}

// A loader hook, registered from a data: URL so this stays one file, that appends every module
// it loads to NAMZU_BENCH_LOADLOG. Its own cost is why module counts come from separate runs.
const hookSource = `
import { appendFileSync } from 'node:fs'
export async function load(url, context, nextLoad) {
  const out = process.env.NAMZU_BENCH_LOADLOG
  if (out && !url.startsWith('node:')) { try { appendFileSync(out, url + '\\n') } catch {} }
  return nextLoad(url, context)
}
`
const loaderHookUrl = `data:text/javascript,${encodeURIComponent(
	`import { register } from 'node:module'; register(${JSON.stringify(`data:text/javascript,${encodeURIComponent(hookSource)}`)})`,
)}`

function readLines(file) {
	try {
		return readFileSync(file, 'utf8').split('\n').filter(Boolean)
	} catch {
		return []
	}
}

function countLines(file) {
	try {
		const t = readFileSync(file, 'utf8')
		return t === '' ? 0 : t.trimEnd().split('\n').length
	} catch {
		return 0
	}
}

// ---- measuring helpers -----------------------------------------------------------------

function peakRssKb(pid) {
	if (process.platform !== 'linux') return null
	try {
		const m = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))
		return m ? Number(m[1]) : null
	} catch {
		return null
	}
}

/** CPU time (user + system) a live process has used so far, in ms; null off Linux. */
function cpuMsOfPid(pid) {
	if (process.platform !== 'linux') return null
	try {
		// Fields after the ")" that closes the command name start at "state" (field 3).
		const f = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')
		return ((Number(f[11]) + Number(f[12])) * 1000) / 100 // utime + stime in clock ticks, 100 Hz
	} catch {
		return null
	}
}

// Runs the build to exit inside a tiny wrapper process and reports its wall time and the CPU
// time of the waited-for child (cutime + cstime of the wrapper), so a process that has already
// exited can still be charged. The wrapper's own start-up is outside both numbers.
const measureSource = `
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
const [bin, ...args] = process.argv.slice(1)
const t0 = performance.now()
const r = spawnSync(process.execPath, [bin, ...args], { stdio: 'ignore' })
const wallMs = performance.now() - t0
let cpuMs = null
try {
  const f = readFileSync('/proc/self/stat', 'utf8').replace(/^.*\\) /s, '').split(' ')
  cpuMs = ((Number(f[13]) + Number(f[14])) * 1000) / 100
} catch {}
process.stdout.write(JSON.stringify({ wallMs, cpuMs, code: r.status }))
`

function runMeasured(args, env, cwd) {
	const r = spawnSync(process.execPath, ['--input-type=module', '-e', measureSource, opts.build, ...args], {
		cwd,
		env,
		encoding: 'utf8',
	})
	return JSON.parse(r.stdout)
}

/** Sample the process' peak RSS until it exits; resolves to the last reading. */
function trackRss(pid) {
	const state = { kb: null }
	const timer = setInterval(() => {
		const kb = peakRssKb(pid)
		if (kb !== null) state.kb = kb
	}, 40)
	return { state, stop: () => clearInterval(timer) }
}

function runToExit(args, env, cwd, stdin) {
	return new Promise((ok) => {
		const t0 = performance.now()
		const child = spawn(process.execPath, [opts.build, ...args], { cwd, env, stdio: [stdin, 'ignore', 'ignore'] })
		const rss = trackRss(child.pid)
		child.on('exit', (code) => {
			rss.stop()
			ok({ ms: performance.now() - t0, code, rssKb: rss.state.kb })
		})
	})
}

function ptySpawn(args, env, cwd) {
	const pty = requireFromCli('@lydell/node-pty')
	return pty.spawn(process.execPath, [opts.build, ...args], {
		name: 'xterm-256color',
		cols: 120,
		rows: 42,
		cwd,
		env,
	})
}

function until(predicate, label, ms = 60000) {
	return new Promise((ok, fail) => {
		const t0 = Date.now()
		const tick = () => {
			if (predicate()) return ok()
			if (Date.now() - t0 > ms) return fail(new Error(`timed out waiting for ${label}`))
			setTimeout(tick, 2)
		}
		tick()
	})
}

/** The last start recorded under a Namzu home, or null. */
function lastStartRecord(home) {
	try {
		const lines = readFileSync(join(home, '.namzu', 'logs', 'startup.jsonl'), 'utf8').trim().split('\n')
		return JSON.parse(lines[lines.length - 1])
	} catch {
		return null
	}
}

const spanOf = (record, name) => record?.spans?.find((row) => row[0] === name)

/** The text of the composer's row on an emulated screen: the line that starts with the prompt glyph. */
function composerRow(terminal) {
	const buffer = terminal.buffer.active
	for (let y = buffer.length - 1; y >= 0; y--) {
		const text = buffer.getLine(y)?.translateToString(true) ?? ''
		if (text.startsWith('❯')) return text
	}
	return ''
}

/** How many sessions the index file holds right now; 0 when there is no file or no table yet. */
function indexedSessionCount(file) {
	if (!existsSync(file)) return 0
	const { DatabaseSync } = requireFromCli('node:sqlite')
	const db = new DatabaseSync(file, { readOnly: true })
	try {
		return db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n
	} catch {
		return 0
	} finally {
		db.close()
	}
}

async function tuiRun({ loadLog, typeKey = false, logsFrom }) {
	const model = await startFakeModel()
	const { home, project } = freshHome('tui', { logsFrom })
	const env = benchEnv(home, { modelUrl: model.url, loadLog })
	const t0 = performance.now()
	const term = ptySpawn([], env, project)
	const rss = trackRss(term.pid)
	// The screen as a terminal would show it, only when a typed key has to be found on it.
	const screen = typeKey ? new (requireFromCli('@xterm/headless').Terminal)({ cols: 120, rows: 42, allowProposedApi: true }) : null
	let buf = ''
	const seen = {}
	const modulesAt = {}
	term.onData((d) => {
		const now = performance.now() - t0
		buf += d
		screen?.write(d)
		if (seen.firstByte === undefined) seen.firstByte = now
		if (seen.firstFrame === undefined && buf.includes('──────')) {
			seen.firstFrame = now
			if (loadLog) modulesAt.firstFrame = countLines(loadLog)
		}
		if (seen.ready === undefined && buf.includes('❯')) {
			seen.ready = now
			seen.readyCpu = cpuMsOfPid(term.pid)
			if (loadLog) seen.loadedAtReady = readLines(loadLog)
			// A key typed the moment the composer is drawn: the start must not drop it.
			if (typeKey) term.write('q')
		}
	})
	try {
		await until(() => seen.ready !== undefined, 'composer ready')
		// The build writes its own start-up record when the session is ready; waiting for that
		// file is waiting for the real event, not for a guessed time.
		await until(() => typeof lastStartRecord(home)?.readyMs === 'number', 'the start-up record')
		const record = lastStartRecord(home)
		seen.recordFirstFrame = spanOf(record, 'first_frame')?.[1]
		seen.discoveryMs = spanOf(record, 'discovery')?.[2]
		seen.sessionReadyMs = record.readyMs
		if (typeKey) {
			// Kept means: once the session is ready, the typed key is in the composer's row.
			try {
				await until(() => composerRow(screen).includes('q'), 'the typed key in the composer', 15000)
				seen.keyKept = true
			} catch {
				seen.keyKept = false
			}
		}
		await new Promise((r) => setTimeout(r, 200))
		// The first start in a project seeds the box's history beside the start. Once it has,
		// whatever it read has been read: the index must still hold no session from the logs.
		if (logsFrom) {
			const seeded = () =>
				existsSync(join(home, '.namzu', 'projects')) &&
				readdirSync(join(home, '.namzu', 'projects'), { recursive: true, encoding: 'utf8' }).some((f) => f.endsWith('.history-seeded'))
			await until(seeded, 'the prompt history seeded', 60000)
			seen.indexedSessions = indexedSessionCount(join(home, '.namzu', 'index.sqlite'))
		}
	} finally {
		rss.stop()
		const kb = peakRssKb(term.pid) ?? rss.state.kb
		// Wait for the terminal to be gone before its home is removed: a process that was told to
		// stop can still write its start-up record or compile cache on the way out.
		const exited = new Promise((ok) => term.onExit(ok))
		term.kill()
		await exited
		model.close()
		seen.rssKb = kb
	}
	return { ...seen, modules: modulesAt.firstFrame }
}

async function execRun(stdinMode, { logsFrom } = {}) {
	const model = await startFakeModel()
	const { home, project } = freshHome(`exec-${stdinMode}`, { logsFrom })
	const env = benchEnv(home, { modelUrl: model.url })
	const t0 = Date.now()
	let child
	let kill
	let exited
	if (stdinMode === 'tty') {
		const term = ptySpawn(['exec', 'hello'], env, project)
		term.onData(() => {})
		exited = new Promise((ok) => term.onExit(ok))
		child = { pid: term.pid }
		kill = () => term.kill()
	} else {
		const proc = spawn(process.execPath, [opts.build, 'exec', 'hello'], {
			cwd: project,
			env,
			stdio: [stdinMode === 'null' ? 'ignore' : 'pipe', 'ignore', 'ignore'],
		})
		exited = new Promise((ok) => proc.on('exit', ok))
		child = proc
		kill = () => proc.kill()
	}
	const rss = trackRss(child.pid)
	await until(() => model.log.length > 0, 'the request')
	const requestMs = model.log[0].at - t0
	const cpuMs = cpuMsOfPid(child.pid)
	await exited
	rss.stop()
	kill()
	model.close()
	return { requestMs, cpuMs, rssKb: rss.state.kb }
}

function summarize(xs) {
	const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b)
	if (v.length === 0) return null
	const mid = v.length >> 1
	const median = v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2
	const p90 = v[Math.min(v.length - 1, Math.ceil(v.length * 0.9) - 1)]
	return { n: v.length, p90: Math.round(p90 * 10) / 10, median: Math.round(median * 10) / 10, min: Math.round(v[0] * 10) / 10, max: Math.round(v[v.length - 1] * 10) / 10 }
}

// ---- the run ---------------------------------------------------------------------------

if (opts.check) {
	await runCheck()
	process.exit(process.exitCode ?? 0)
}

const results = {}
const record = (name, samples) => {
	results[name] = summarize(samples)
	const r = results[name]
	process.stderr.write(r ? `${name.padEnd(34)} ${String(r.median).padStart(8)}  (p90 ${r.p90}, ${r.min} - ${r.max}, n=${r.n})\n` : `${name}: no samples\n`)
}

process.stderr.write(`build ${opts.build}\nnode ${process.version} on ${process.platform}-${process.arch}, ${opts.runs} runs per metric\n`)

for (const flag of ['version', 'help']) {
	if (!want(flag)) continue
	const { home, project } = freshHome(flag)
	const env = benchEnv(home)
	await runToExit([`--${flag}`], env, project, 'ignore') // the first run fills the OS file cache
	const ms = []
	const rss = []
	for (let i = 0; i < opts.runs; i++) {
		const r = await runToExit([`--${flag}`], env, project, 'ignore')
		ms.push(r.ms)
		rss.push(r.rssKb)
	}
	record(`${flag} ms`, ms)
	record(`${flag} peak rss kB`, rss)
}

if (want('version')) {
	const { home, project } = freshHome('modules')
	const loadLog = join(work, 'modules-version.log')
	rmSync(loadLog, { force: true })
	await runToExit(['--version'], benchEnv(home, { loadLog }), project, 'ignore')
	results['modules at --version'] = countLines(loadLog)
	process.stderr.write(`${'modules at --version'.padEnd(34)} ${results['modules at --version']}\n`)
}

if (want('tui')) {
	const samples = { firstByte: [], firstFrame: [], ready: [], rssKb: [], modules: [], discovery: [], sessionReady: [] }
	await tuiRun({}) // warm the file cache
	for (let i = 0; i < opts.runs; i++) {
		const r = await tuiRun({})
		for (const k of ['firstByte', 'firstFrame', 'ready', 'rssKb']) samples[k].push(r[k])
		samples.discovery.push(r.discoveryMs)
		samples.sessionReady.push(r.sessionReadyMs)
	}
	record('tui first byte ms', samples.firstByte)
	record('tui first frame ms', samples.firstFrame)
	record('tui ready ms (first frame glyph)', samples.ready)
	record('tui discovery ms (record)', samples.discovery)
	record('tui session ready ms (record)', samples.sessionReady)
	const typed = await tuiRun({ typeKey: true })
	results['tui key typed at the first frame is kept'] = typed.keyKept === true
	process.stderr.write(`${'tui key typed at first frame kept'.padEnd(34)} ${typed.keyKept === true}\n`)
	record('tui peak rss kB', samples.rssKb)
	const loadLog = join(work, 'modules-tui.log')
	rmSync(loadLog, { force: true })
	const counted = await tuiRun({ loadLog })
	results['modules at tui first frame'] = counted.modules ?? null
	process.stderr.write(`${'modules at tui first frame'.padEnd(34)} ${counted.modules}\n`)
	results['loaded before ready that may not be'] = loadViolations(counted.loadedAtReady ?? []).map((v) => v.url)
	process.stderr.write(`${'loaded before ready, not allowed'.padEnd(34)} ${results['loaded before ready that may not be'].length}\n`)
}

if (want('exec')) {
	for (const mode of ['tty', 'pipe', 'null']) {
		const ms = []
		const rss = []
		await execRun(mode)
		for (let i = 0; i < opts.runs; i++) {
			const r = await execRun(mode)
			ms.push(r.requestMs)
			rss.push(r.rssKb)
		}
		record(`exec request ms (stdin ${mode})`, ms)
		record(`exec peak rss kB (stdin ${mode})`, rss)
	}
}

results.meta = { node: process.version, platform: `${process.platform}-${process.arch}`, runs: opts.runs, build: opts.build }
if (opts.out) writeFileSync(opts.out, `${JSON.stringify(results, null, 2)}\n`)
process.stdout.write(`${JSON.stringify(results, null, 2)}\n`)
if (!opts.work) rmSync(work, { recursive: true, force: true })

// ---- the budget check ------------------------------------------------------------------
//
// Method (the same for every metric): a fresh process per sample, a throw-away first run so the
// OS file cache and the shared V8 compile cache are warm as they are for a person's second
// launch, then the MEDIAN of --runs samples (at least five), wall time and CPU time side by
// side. The budget for a metric is reference x ciScale x headroom, all three committed in
// scripts/bench-startup.budgets.json: the reference is a median measured on a pinned two-core
// machine, ciScale is how much slower a shared CI runner is allowed to be, and headroom is the
// slack for run-to-run noise. Lower a reference when a change makes something faster; raise one
// only with the reason in the commit that raises it.

/** Build a session of RESUME_TURNS turns in the CLI's own log format, through the SDK's writer. */
async function growSession(file, sessionDir, sessionId, turns = RESUME_TURNS, started = null) {
	const sdk = await import(pathToFileURL(requireFromCli.resolve('@namzu/sdk')).href)
	const log = new sdk.DiskSessionLog({ sessionId, file, sessionDir })
	const lease = await log.claim({ holder: 'bench-startup', ttlMs: 600000 })
	if (!lease) throw new Error('the bootstrap session is still leased; cannot grow it')
	const usage = { promptTokens: 10, completionTokens: 5, totalTokens: 15, cachedTokens: 0, cacheWriteTokens: 0 }
	const cost = { totalCost: 0, cacheDiscount: 0, unpricedTokens: 0 }
	try {
		// A log this call creates opens with its own first record; the resume bootstrap already has one.
		if (started) await log.append(lease, { type: 'session_started', ...started })
		for (let t = 0; t < turns; t++) {
			const turnId = sdk.generateTurnId()
			const asked = sdk.generateMessageId()
			await log.beginTurn(lease, { turnId, userMessageId: asked, config: { model: 'claude-sonnet-5-5', tokenBudget: 0, timeoutMs: 0 } })
			await log.append(lease, { type: 'message', turnId, messageId: asked, role: 'user', content: { role: 'user', content: `bench question ${t}: ${'x'.repeat(400)}`, id: asked } })
			let last = asked
			for (let k = 0; k < 3; k++) {
				last = sdk.generateMessageId()
				await log.append(lease, { type: 'message', turnId, messageId: last, role: 'assistant', content: { role: 'assistant', content: `bench answer ${t}.${k}: ${'y'.repeat(1500)}`, id: last } })
			}
			await log.append(lease, {
				type: 'turn_completed',
				turnId,
				result: 'ok',
				stopReason: 'end_turn',
				settlement: { status: 'completed', iterations: 1, usage, cost, durationMs: 1, resultMessageId: last, resultSource: 'model', abandonedTaskIds: [], abandonedJobIds: [] },
			})
		}
	} finally {
		await log.release(lease)
	}
}

/**
 * A `projects` folder holding MANY_LOGS one-turn session logs beside the one a real `exec` run left,
 * built once and copied into each many-logs home. Returns its path. Every log must be one the
 * index reads: the folder is opened with a full sync here and the rows counted, so a metric that
 * measured a home with nothing to read cannot pass.
 */
async function manyLogsTemplate() {
	const model = await startFakeModel()
	const { home, project } = freshHome('logs-template')
	try {
		const boot = await new Promise((ok) => {
			const proc = spawn(process.execPath, [opts.build, 'exec', 'hello'], { cwd: project, env: benchEnv(home, { modelUrl: model.url }), stdio: 'ignore' })
			proc.on('exit', (status) => ok({ status }))
		})
		const projectsDir = join(home, '.namzu', 'projects')
		const seeded = readdirSync(projectsDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
		if (seeded.length !== 1) throw new Error(`expected the bootstrap run to leave one session log, found ${seeded.length} (exit ${boot.status})`)
		const slugDir = join(projectsDir, dirname(seeded[0]))
		const projectId = randomUUID()
		for (let i = 0; i < MANY_LOGS; i++) {
			const sessionId = randomUUID()
			await growSession(join(slugDir, `${sessionId}.jsonl`), join(slugDir, sessionId), sessionId, 1, { projectId, cwd: project, agent: { id: 'bench-startup', name: 'Bench' } })
		}
		const sdk = await import(pathToFileURL(requireFromCli.resolve('@namzu/sdk')).href)
		const index = await sdk.openSessionIndex({ home: join(home, '.namzu'), path: join(work, 'logs-template-check.sqlite'), backend: 'sqlite' })
		const rows = (await index.listSessions()).length
		index.close()
		if (rows < MANY_LOGS) throw new Error(`the many-logs template indexes ${rows} sessions, expected at least ${MANY_LOGS}`)
	} finally {
		model.close()
	}
	return join(home, '.namzu', 'projects')
}

/** One `namzu exec --resume <id> hello`, spawn to the first model request arriving at the fake server. */
async function resumeRun(model, home, project, sessionId) {
	const env = benchEnv(home, { modelUrl: model.url })
	const before = model.log.length
	const t0 = Date.now()
	const proc = spawn(process.execPath, [opts.build, 'exec', '--resume', sessionId, 'hello again'], {
		cwd: project,
		env,
		stdio: ['ignore', 'ignore', 'ignore'],
	})
	const exited = new Promise((ok) => proc.on('exit', ok))
	await until(() => model.log.length > before, 'the resumed request')
	const entry = model.log[before]
	const cpuMs = cpuMsOfPid(proc.pid)
	await exited
	// The first request of a resumed conversation is the history-search resolver, which sees only a
	// bounded part of the history, so "carried" means: some request of this run quoted the grown
	// session. A resume that silently opened a fresh conversation would quote none of it.
	const carriedHistory = model.log.slice(before).some((e) => e.body.includes('bench question'))
	return { wallMs: entry.at - t0, cpuMs, carriedHistory }
}

function med(xs) {
	// A sample that could not be taken (no CPU clock off Linux) makes the metric not measurable.
	if (xs.some((x) => x === null || x === undefined)) return null
	return summarize(xs)?.median ?? null
}

async function runCheck() {
	const budgets = JSON.parse(readFileSync(BUDGETS_FILE, 'utf8'))
	const limitOf = (name, key) => {
		const ref = budgets.metrics[name]?.[key]
		if (typeof ref !== 'number') throw new Error(`${BUDGETS_FILE} has no ${key} for "${name}"`)
		return Math.max(ref * budgets.ciScale * budgets.headroom, budgets.minLimitMs ?? 0)
	}
	process.stderr.write(`build ${opts.build}\nnode ${process.version} on ${process.platform}-${process.arch}, median of ${opts.runs}\n`)
	const measured = {}

	for (const flag of ['version', 'help']) {
		const { home, project } = freshHome(flag)
		const env = benchEnv(home)
		runMeasured([`--${flag}`], env, project)
		const runs = Array.from({ length: opts.runs }, () => runMeasured([`--${flag}`], env, project))
		measured[flag] = { wallMs: med(runs.map((r) => r.wallMs)), cpuMs: med(runs.map((r) => r.cpuMs)) }
	}

	for (const mode of ['pipe', 'null']) {
		await execRun(mode)
		const runs = []
		for (let i = 0; i < opts.runs; i++) runs.push(await execRun(mode))
		measured[`exec-request-stdin-${mode}`] = { wallMs: med(runs.map((r) => r.requestMs)), cpuMs: med(runs.map((r) => r.cpuMs)) }
	}

	// The same start with thousands of session logs in the home and no index: opening the
	// session store must not read them, so these stay at the plain start's budgets.
	const logsFrom = await manyLogsTemplate()
	await execRun('null', { logsFrom })
	const manyExec = []
	for (let i = 0; i < opts.runs; i++) manyExec.push(await execRun('null', { logsFrom }))
	measured['exec-request-many-logs'] = { wallMs: med(manyExec.map((r) => r.requestMs)), cpuMs: med(manyExec.map((r) => r.cpuMs)) }

	await tuiRun({})
	const tui = []
	for (let i = 0; i < opts.runs; i++) tui.push(await tuiRun({}))
	measured['tui-ready'] = { wallMs: med(tui.map((r) => r.ready)), cpuMs: med(tui.map((r) => r.readyCpu)) }
	// The phases of the same start, read from the build's own start-up record (see the header).
	measured['tui-first-frame'] = { wallMs: med(tui.map((r) => r.recordFirstFrame)) }
	measured['tui-discovery'] = { wallMs: med(tui.map((r) => r.discoveryMs)) }
	measured['tui-session-ready'] = { wallMs: med(tui.map((r) => r.sessionReadyMs)) }
	await tuiRun({ logsFrom })
	const tuiMany = []
	for (let i = 0; i < opts.runs; i++) tuiMany.push(await tuiRun({ logsFrom }))
	measured['tui-session-ready-many-logs'] = { wallMs: med(tuiMany.map((r) => r.sessionReadyMs)) }
	// Not a time: the first start's history seed must not have caught the session index up with the logs.
	const readByStart = tuiMany.map((r) => r.indexedSessions ?? -1)
	// A conversation the run itself writes is indexed as it is written; the thousands in the home are not.
	if (readByStart.some((n) => n > 10)) throw new Error(`the terminal's start read session logs into the index (rows per run: ${readByStart.join(', ')}); the list must stay unread until something asks for it`)
	// Not a time: a key typed at the first frame has to be in the composer once the session is ready.
	const typedKey = await tuiRun({ typeKey: true })

	// Resume: bootstrap one conversation through the real CLI so the project, tenant and index
	// exist exactly as a person's would, then grow its log and open it repeatedly.
	const model = await startFakeModel()
	let resumeInfo
	try {
		const { home, project } = freshHome('resume')
		// Asynchronous on purpose: the fake model server lives in this process, and a blocking
		// spawn would leave it unable to answer the very request being waited for.
		const boot = await new Promise((ok) => {
			const proc = spawn(process.execPath, [opts.build, 'exec', 'hello'], { cwd: project, env: benchEnv(home, { modelUrl: model.url }), stdio: 'ignore' })
			proc.on('exit', (status) => ok({ status }))
		})
		const projectsDir = join(home, '.namzu', 'projects')
		const logs = readdirSync(projectsDir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.jsonl'))
		if (logs.length !== 1) throw new Error(`expected the bootstrap run to leave one session log, found ${logs.length} (exit ${boot.status})`)
		const file = join(projectsDir, logs[0])
		const sessionId = basename(file, '.jsonl')
		await growSession(file, join(dirname(file), sessionId), sessionId)
		const bytes = statSync(file).size
		await resumeRun(model, home, project, sessionId)
		const runs = []
		for (let i = 0; i < opts.runs; i++) runs.push(await resumeRun(model, home, project, sessionId))
		measured['resume-request'] = { wallMs: med(runs.map((r) => r.wallMs)), cpuMs: med(runs.map((r) => r.cpuMs)) }
		resumeInfo = { turns: RESUME_TURNS, logBytes: bytes, carriedHistory: runs.every((r) => r.carriedHistory) }
	} finally {
		model.close()
	}

	// What a start may not load before the prompt takes input: asserted on the loader's list of
	// modules, so it holds on a loaded runner as on a quiet one.
	const loadLog = join(work, 'modules-tui-check.log')
	rmSync(loadLog, { force: true })
	const loaded = (await tuiRun({ loadLog })).loadedAtReady ?? []
	const violations = loadViolations(loaded)

	const rows = []
	let failed = violations.length > 0
	for (const v of violations) rows.push(`${v.rule.padEnd(28)} ${v.say}: ${v.url}`)
	if (loaded.length === 0) {
		failed = true
		rows.push('loaded modules               the loader recorded nothing before the prompt took input; the load rules checked nothing')
	}
	for (const [name, m] of Object.entries(measured)) {
		for (const key of ['wallMs', 'cpuMs']) {
			// A phase read from the start-up record has a wall time only; no CPU clock sits behind it.
			if (!(key in m)) continue
			const value = m[key]
			if (value === null) {
				// A wall time that is missing means the start-up record was not written or lacks the span:
				// the gate would pass on nothing, so that is a failure. A CPU clock that is missing is the platform.
				if (key === 'wallMs') {
					failed = true
					rows.push(`${name.padEnd(28)} ${key.padEnd(7)} not measured: the start-up record has no such span`)
				} else {
					rows.push(`${name.padEnd(28)} ${key.padEnd(7)} not measurable on ${process.platform}; skipped`)
				}
				continue
			}
			const limit = limitOf(name, key)
			const over = value > limit
			if (over) failed = true
			rows.push(`${name.padEnd(28)} ${key.padEnd(7)} ${value.toFixed(1).padStart(8)} ms  budget ${limit.toFixed(1).padStart(8)} ms  ${over ? 'OVER' : 'ok'}`)
		}
	}
	if (typedKey.keyKept !== true) {
		failed = true
		rows.push('tui-key-kept                a key typed at the first frame was not in the composer once the session was ready (it was dropped)')
	} else {
		rows.push('tui-key-kept                a key typed at the first frame is in the composer once the session is ready: ok')
	}
	if (!resumeInfo.carriedHistory) {
		failed = true
		rows.push('resume-request               the resumed request did not carry the session\'s history; the metric measured something else')
	}
	process.stderr.write(`${rows.join('\n')}\nresumed session: ${resumeInfo.turns} turns, ${(resumeInfo.logBytes / 1e6).toFixed(2)} MB of log\n`)
	const report = { measured, keyKept: typedKey.keyKept === true, resume: resumeInfo, runs: opts.runs, node: process.version, platform: `${process.platform}-${process.arch}`, ciScale: budgets.ciScale, headroom: budgets.headroom }
	if (opts.out) writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`)
	process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
	// A grandchild the terminal started may still be closing a file; retry rather than fail the gate.
	if (!opts.work) rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
	if (failed) {
		process.stderr.write('startup budget exceeded (or the resume metric is invalid); see the rows marked OVER above\n')
		process.exitCode = 1
	}
}
