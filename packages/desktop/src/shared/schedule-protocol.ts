/**
 * The Scheduled screen's reads, as the engine answers them (`namzu/schedule/jobs`, `/job`, `/history`,
 * `/service`) and as this app reads them back.
 *
 * The types and constants in the first block mirror `packages/cli/src/commands/desktop-host-schedule.ts`;
 * the desktop contract test checks them by digest, so a change there is noticed here. The readers
 * after it are deliberately narrow: they copy only the fields they know, bound every string and
 * count, and drop what they cannot read, so an answer from another version never reaches a screen as
 * it came. Every request names a job by its id and nothing else; `isScheduleJobId` is the one rule
 * for that, and the main process applies it before anything is sent.
 */

/** Job ids are UUIDs (version 7 today); the pattern is the whole of what a request may name. */
export const SCHEDULE_JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const SCHEDULE_JOBS_MAX = 500
export const SCHEDULE_HISTORY_MAX = 200

export type ScheduleStateCode =
	| 'pending-confirmation'
	| 'active'
	| 'held'
	| 'paused'
	| 'completed'
	| 'expired'

export interface ScheduleLastRunAnswer {
	runId: string
	status: string
	endedAt: string
	sessionId?: string
	refusedCalls?: number
	failedCalls?: number
	reason?: string
}

export interface ScheduleJobSummaryAnswer {
	id: string
	name: string
	state: ScheduleStateCode
	pausedBy?: 'operator' | 'auto-failure-streak' | 'auto-event-rate' | 'tool' | 'run'
	schedule: string
	tz: string
	folder?: string
	workspace?: 'none'
	kind?: 'script' | 'script+agent'
	gated?: true
	nextFireAt?: string
	lastRun?: ScheduleLastRunAnswer
	activeRun?: { status: 'running' | 'awaiting-approval'; sessionId?: string; handoff?: string }
}

export interface ScheduleProblemAnswer {
	id?: string
	name?: string
	message: string
}

export interface ScheduleJobsAnswer {
	v: 1
	jobs: ScheduleJobSummaryAnswer[]
	problems: ScheduleProblemAnswer[]
	truncated?: true
}

export interface ScheduleJobDetailAnswer extends ScheduleJobSummaryAnswer {
	createdAt: string
	updatedAt: string
	createdBy: 'cli' | 'tui' | 'tool'
	prompt: string
	promptTruncated?: true
	script?: {
		shell: 'bash' | 'sh' | 'powershell'
		timeoutMs: number
		body: string
		truncated?: true
	}
	gate?: { command: string; shell: 'bash' | 'sh'; timeoutMs: number }
	permissions: {
		preset?: 'read-only' | 'edit-in-folder' | 'custom'
		unmatched: 'park' | 'deny' | 'allow'
		execution: 'host' | 'sandbox'
		rules: number
		directories: number
		browserSites?: string[]
	}
	budget: { maxIterations: number; tokenBudget: number; timeoutMs: number }
	model?: { provider: string; model?: string }
	notify: { finished: boolean; failed: boolean; awaitingApproval: boolean }
	pauseAfterFailures: number
	confirmedAt?: string
	counters: { runs: number; failures: number; failureStreak: number }
	pausedAt?: string
}

export interface ScheduleJobAnswer {
	v: 1
	job: ScheduleJobDetailAnswer
}

export type ScheduleHistoryEntryAnswer =
	| {
			kind: 'run'
			at: string
			runId: string
			status: string
			trigger: string
			startedAt: string
			endedAt?: string
			sessionId?: string
			reason?: string
			summary?: string
			totalTokens?: number
			refusedCalls?: number
			failedCalls?: number
			skipKind?: string
			handedBack?: string
	  }
	| { kind: 'skip'; at: string; count: number; reason: string }
	| { kind: 'missed'; at: string; count: number; reason: string }
	| { kind: 'job'; at: string; action: string; by: string; detail?: string }

export interface ScheduleHistoryAnswer {
	v: 1
	jobId: string
	entries: ScheduleHistoryEntryAnswer[]
	/** Older records the answer left out because of the limit. */
	more: number
}

export type ScheduleServiceStatus = 'running' | 'installed' | 'not-installed'

export interface ScheduleServiceAnswer {
	v: 1
	status: ScheduleServiceStatus
	/** True when an operating-system service was installed with `schedule service install`. */
	installed: boolean
	platform?: string
	name?: string
	/** The last time the daemon wrote its heartbeat, when it has. */
	heartbeatAt?: string
}

export const SCHEDULE_METHODS = {
	jobs: 'namzu/schedule/jobs',
	job: 'namzu/schedule/job',
	history: 'namzu/schedule/history',
	service: 'namzu/schedule/service',
} as const

export function isScheduleJobId(value: unknown): value is string {
	return typeof value === 'string' && SCHEDULE_JOB_ID.test(value)
}

/** A history limit the engine accepts: a whole number from 1 to the maximum. */
export function isScheduleHistoryLimit(value: unknown): value is number {
	return (
		typeof value === 'number' &&
		Number.isInteger(value) &&
		value >= 1 &&
		value <= SCHEDULE_HISTORY_MAX
	)
}

const record = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined

/** A session id as the terminal writes it; anything else is dropped, never shown or put in a command. */
const sessionIdText = (value: unknown): string | undefined => {
	const id = text(value, 200)
	return id && /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/.test(id) ? id : undefined
}

/** One line of plain text: control characters out, whitespace flattened, bounded. */
const text = (value: unknown, max: number): string | undefined => {
	if (typeof value !== 'string') return undefined
	const flat = value
		.replace(/\p{Cc}+/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim()
	if (!flat) return undefined
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** Text that keeps its line breaks (a prompt, a script), bounded and without other control characters. */
const block = (value: unknown, max: number): string | undefined => {
	if (typeof value !== 'string') return undefined
	const clean = [...value].filter((ch) => {
		const code = ch.codePointAt(0) ?? 0
		if (code === 0x0a || code === 0x09) return true
		if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return false
		if (code >= 0xd800 && code <= 0xdfff) return false
		return !(
			(code >= 0x200b && code <= 0x200f) ||
			(code >= 0x2028 && code <= 0x202e) ||
			(code >= 0x2060 && code <= 0x206f) ||
			code === 0xfeff
		)
	})
	return clean.length > max ? clean.slice(0, max).join('') : clean.join('')
}

const count = (value: unknown, max = 1_000_000_000): number | undefined =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0
		? Math.min(Math.floor(value), max)
		: undefined

const isoTime = (value: unknown): string | undefined => {
	const t = text(value, 40)
	return t && !Number.isNaN(Date.parse(t)) ? t : undefined
}

const STATE_CODES: readonly ScheduleStateCode[] = [
	'pending-confirmation',
	'active',
	'held',
	'paused',
	'completed',
	'expired',
]
const PAUSED_BY = ['operator', 'auto-failure-streak', 'auto-event-rate', 'tool', 'run'] as const
const SHELLS = ['bash', 'sh'] as const
/** A script job may also record PowerShell, on native Windows. */
const SCRIPT_SHELLS = ['bash', 'sh', 'powershell'] as const

function readLastRun(value: unknown): ScheduleLastRunAnswer | undefined {
	const r = record(value)
	if (!r) return undefined
	const runId = text(r.runId, 80)
	const status = text(r.status, 40)
	const endedAt = isoTime(r.endedAt)
	if (!runId || !status || !endedAt) return undefined
	const sessionId = sessionIdText(r.sessionId)
	const refused = count(r.refusedCalls)
	const failed = count(r.failedCalls)
	const reason = text(r.reason, 500)
	return {
		runId,
		status,
		endedAt,
		...(sessionId ? { sessionId } : {}),
		...(refused ? { refusedCalls: refused } : {}),
		...(failed ? { failedCalls: failed } : {}),
		...(reason ? { reason } : {}),
	}
}

function readSummary(value: unknown): ScheduleJobSummaryAnswer | undefined {
	const r = record(value)
	if (!r || !isScheduleJobId(r.id)) return undefined
	const name = text(r.name, 64)
	const schedule = text(r.schedule, 200)
	const tz = text(r.tz, 100)
	if (!name || !schedule || !tz || !STATE_CODES.includes(r.state as ScheduleStateCode))
		return undefined
	const folder = text(r.folder, 1_024)
	const next = isoTime(r.nextFireAt)
	const last = readLastRun(r.lastRun)
	const active = record(r.activeRun)
	const activeStatus =
		active?.status === 'running' || active?.status === 'awaiting-approval'
			? active.status
			: undefined
	const activeSession = sessionIdText(active?.sessionId)
	const handoff = text(active?.handoff, 300)
	return {
		id: r.id,
		name,
		state: r.state as ScheduleStateCode,
		...(PAUSED_BY.includes(r.pausedBy as (typeof PAUSED_BY)[number])
			? { pausedBy: r.pausedBy as (typeof PAUSED_BY)[number] }
			: {}),
		schedule,
		tz,
		...(folder ? { folder } : {}),
		...(r.workspace === 'none' ? { workspace: 'none' as const } : {}),
		...(r.kind === 'script' || r.kind === 'script+agent' ? { kind: r.kind } : {}),
		...(r.gated === true ? { gated: true as const } : {}),
		...(next ? { nextFireAt: next } : {}),
		...(last ? { lastRun: last } : {}),
		...(activeStatus
			? {
					activeRun: {
						status: activeStatus,
						...(activeSession ? { sessionId: activeSession } : {}),
						...(handoff ? { handoff } : {}),
					},
				}
			: {}),
	}
}

/** The list as this app keeps it: rows it could not read are left out and counted in `unreadable`. */
export type ScheduleJobsView = ScheduleJobsAnswer & { unreadable?: number }

/** The list; undefined when the answer is not one. */
export function readScheduleJobs(value: unknown): ScheduleJobsView | undefined {
	const r = record(value)
	if (!r || r.v !== 1 || !Array.isArray(r.jobs)) return undefined
	const jobs = r.jobs.slice(0, SCHEDULE_JOBS_MAX).flatMap((item) => {
		const row = readSummary(item)
		return row ? [row] : []
	})
	const problems = (Array.isArray(r.problems) ? r.problems : []).slice(0, 20).flatMap((item) => {
		const p = record(item)
		const message = text(p?.message, 300)
		if (!p || !message) return []
		const name = text(p.name, 64)
		return [
			{
				...(isScheduleJobId(p.id) ? { id: p.id } : {}),
				...(name ? { name } : {}),
				message,
			},
		]
	})
	const unreadable = Math.min(r.jobs.length, SCHEDULE_JOBS_MAX) - jobs.length
	return {
		v: 1,
		jobs,
		problems,
		...(r.truncated === true ? { truncated: true as const } : {}),
		...(unreadable > 0 ? { unreadable } : {}),
	}
}

function bool(value: unknown): boolean {
	return value === true
}

/** One job; undefined when the answer is not one. */
export function readScheduleJob(value: unknown): ScheduleJobAnswer | undefined {
	const r = record(value)
	const j = record(r?.job)
	if (!r || r.v !== 1 || !j) return undefined
	const summary = readSummary(j)
	const createdAt = isoTime(j.createdAt)
	const updatedAt = isoTime(j.updatedAt)
	const prompt = block(j.prompt, 8_000)
	const perm = record(j.permissions)
	const budget = record(j.budget)
	const notify = record(j.notify)
	const counters = record(j.counters)
	if (!summary || !createdAt || !updatedAt || prompt === undefined || !perm || !budget || !notify)
		return undefined
	const unmatched = ['park', 'deny', 'allow'].find((v) => v === perm.unmatched) as
		| 'park'
		| 'deny'
		| 'allow'
		| undefined
	const execution = ['host', 'sandbox'].find((v) => v === perm.execution) as
		| 'host'
		| 'sandbox'
		| undefined
	if (!unmatched || !execution) return undefined
	const createdBy = ['cli', 'tui', 'tool'].find((v) => v === j.createdBy) as
		| 'cli'
		| 'tui'
		| 'tool'
		| undefined
	const script = record(j.script)
	const scriptBody = block(script?.body, 8_000)
	const scriptShell = SCRIPT_SHELLS.find((v) => v === script?.shell)
	const gate = record(j.gate)
	const gateCommand = block(gate?.command, 2_000)
	const gateShell = SHELLS.find((v) => v === gate?.shell)
	const preset = ['read-only', 'edit-in-folder', 'custom'].find((v) => v === perm.preset) as
		| 'read-only'
		| 'edit-in-folder'
		| 'custom'
		| undefined
	const sites = Array.isArray(perm.browserSites)
		? perm.browserSites.slice(0, 50).flatMap((site) => {
				const t = text(site, 200)
				return t ? [t] : []
			})
		: undefined
	const model = record(j.model)
	const provider = text(model?.provider, 100)
	const modelName = text(model?.model, 200)
	const confirmedAt = isoTime(j.confirmedAt)
	const pausedAt = isoTime(j.pausedAt)
	return {
		v: 1,
		job: {
			...summary,
			createdAt,
			updatedAt,
			createdBy: createdBy ?? 'cli',
			prompt,
			...(j.promptTruncated === true ? { promptTruncated: true as const } : {}),
			...(script && scriptBody !== undefined && scriptShell
				? {
						script: {
							shell: scriptShell,
							timeoutMs: count(script.timeoutMs) ?? 0,
							body: scriptBody,
							...(script.truncated === true ? { truncated: true as const } : {}),
						},
					}
				: {}),
			...(gate && gateCommand && gateShell
				? {
						gate: { command: gateCommand, shell: gateShell, timeoutMs: count(gate.timeoutMs) ?? 0 },
					}
				: {}),
			permissions: {
				...(preset ? { preset } : {}),
				unmatched,
				execution,
				rules: count(perm.rules, 100_000) ?? 0,
				directories: count(perm.directories, 10_000) ?? 0,
				...(sites ? { browserSites: sites } : {}),
			},
			budget: {
				maxIterations: count(budget.maxIterations) ?? 0,
				tokenBudget: count(budget.tokenBudget) ?? 0,
				timeoutMs: count(budget.timeoutMs) ?? 0,
			},
			...(provider ? { model: { provider, ...(modelName ? { model: modelName } : {}) } } : {}),
			notify: {
				finished: bool(notify.finished),
				failed: bool(notify.failed),
				awaitingApproval: bool(notify.awaitingApproval),
			},
			pauseAfterFailures: count(j.pauseAfterFailures, 10_000) ?? 0,
			...(confirmedAt ? { confirmedAt } : {}),
			counters: {
				runs: count(counters?.runs) ?? 0,
				failures: count(counters?.failures) ?? 0,
				failureStreak: count(counters?.failureStreak) ?? 0,
			},
			...(pausedAt ? { pausedAt } : {}),
		},
	}
}

function readEntry(value: unknown): ScheduleHistoryEntryAnswer | undefined {
	const e = record(value)
	const at = isoTime(e?.at)
	if (!e || !at) return undefined
	if (e.kind === 'run') {
		const runId = text(e.runId, 80)
		const status = text(e.status, 40)
		const trigger = text(e.trigger, 40)
		const startedAt = isoTime(e.startedAt)
		if (!runId || !status || !trigger || !startedAt) return undefined
		const endedAt = isoTime(e.endedAt)
		const sessionId = sessionIdText(e.sessionId)
		const reason = text(e.reason, 500)
		const summary = text(e.summary, 500)
		const tokens = count(e.totalTokens)
		const refused = count(e.refusedCalls)
		const failed = count(e.failedCalls)
		const skipKind = text(e.skipKind, 40)
		const handedBack = text(e.handedBack, 300)
		return {
			kind: 'run',
			at,
			runId,
			status,
			trigger,
			startedAt,
			...(endedAt ? { endedAt } : {}),
			...(sessionId ? { sessionId } : {}),
			...(reason ? { reason } : {}),
			...(summary ? { summary } : {}),
			...(tokens !== undefined ? { totalTokens: tokens } : {}),
			...(refused ? { refusedCalls: refused } : {}),
			...(failed ? { failedCalls: failed } : {}),
			...(skipKind ? { skipKind } : {}),
			...(handedBack ? { handedBack } : {}),
		}
	}
	if (e.kind === 'skip' || e.kind === 'missed') {
		const reason = text(e.reason, 300)
		return reason ? { kind: e.kind, at, count: count(e.count) ?? 0, reason } : undefined
	}
	if (e.kind === 'job') {
		const action = text(e.action, 40)
		const by = text(e.by, 100)
		const detail = text(e.detail, 300)
		return action && by ? { kind: 'job', at, action, by, ...(detail ? { detail } : {}) } : undefined
	}
	return undefined
}

/** A job's history; undefined when the answer is not one. */
export function readScheduleHistory(value: unknown): ScheduleHistoryAnswer | undefined {
	const r = record(value)
	if (!r || r.v !== 1 || !isScheduleJobId(r.jobId) || !Array.isArray(r.entries)) return undefined
	const entries = r.entries.slice(0, SCHEDULE_HISTORY_MAX).flatMap((item) => {
		const entry = readEntry(item)
		return entry ? [entry] : []
	})
	return { v: 1, jobId: r.jobId, entries, more: count(r.more) ?? 0 }
}

const SERVICE_STATUS: readonly ScheduleServiceStatus[] = ['running', 'installed', 'not-installed']

/** The service state; undefined when the answer is not one. */
export function readScheduleService(value: unknown): ScheduleServiceAnswer | undefined {
	const r = record(value)
	if (!r || r.v !== 1 || !SERVICE_STATUS.includes(r.status as ScheduleServiceStatus))
		return undefined
	const platform = text(r.platform, 40)
	const name = text(r.name, 100)
	const heartbeatAt = isoTime(r.heartbeatAt)
	return {
		v: 1,
		status: r.status as ScheduleServiceStatus,
		installed: r.installed === true,
		...(platform ? { platform } : {}),
		...(name ? { name } : {}),
		...(heartbeatAt ? { heartbeatAt } : {}),
	}
}

/**
 * The four actions the Scheduled screen can ask for. They go to the engine's own lifecycle functions
 * (the ones the terminal commands call), and the engine's answer is one fixed shape: whether the step
 * was done and one plain line to show. The request is `{ id }` and nothing else.
 */
export const SCHEDULE_ACTION_METHODS = {
	pause: 'namzu/schedule/pause',
	resume: 'namzu/schedule/resume',
	run: 'namzu/schedule/run',
	delete: 'namzu/schedule/delete',
} as const

export type ScheduleActionName = keyof typeof SCHEDULE_ACTION_METHODS

export const SCHEDULE_ACTION_NAMES: readonly ScheduleActionName[] = [
	'pause',
	'resume',
	'run',
	'delete',
]

export function isScheduleActionName(value: unknown): value is ScheduleActionName {
	return typeof value === 'string' && (SCHEDULE_ACTION_NAMES as readonly string[]).includes(value)
}

export interface ScheduleActionAnswer {
	v: 1
	ok: boolean
	message: string
	state?: string
}

/** An action's answer; undefined when it is not one. */
export function readScheduleAction(value: unknown): ScheduleActionAnswer | undefined {
	const r = record(value)
	if (!r || r.v !== 1 || typeof r.ok !== 'boolean') return undefined
	const message = text(r.message, 500)
	if (!message) return undefined
	const state = text(r.state, 40)
	return { v: 1, ok: r.ok, message, ...(state ? { state } : {}) }
}
