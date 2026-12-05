/**
 * The Scheduled screen's reads over the desktop host: the job list, one job with its state, a job's
 * recent history, and what the schedule service is doing. Every rule about a job lives in
 * `schedule/` (`listJobs`, `readJob`, `readState`, `readHistory`, `readManifest`); this file only
 * validates the request, picks the fields a screen shows and bounds them.
 *
 * Read-only by construction: nothing here writes a file, takes a lease, calls the daemon, runs a
 * supervisor command or starts a scheduler. A request names a job by id and nothing else; the id has
 * to be a UUID, so no path ever comes from the app, and the files read are the ones `SchedulePaths`
 * derives from the Namzu home.
 */

import { existsSync, readFileSync } from 'node:fs'
import { describeSchedule, hostTimeZone } from '@namzu/sdk'
import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'
import { namzuHomePath } from '../integrations/state/home.js'
import { type SchedulePaths, schedulePaths } from '../schedule/paths.js'
import { readManifest } from '../schedule/service/manifest.js'
import { foldHistory, readHistoryTail } from '../schedule/store/history.js'
import { confirmationHolds, listJobs, readJob } from '../schedule/store/jobs.js'
import { MAX_NOTE_BYTES, readNotes } from '../schedule/store/notes.js'
import { readPendingEdit } from '../schedule/store/pending-edit.js'
import { isOpen, readProposals } from '../schedule/store/proposals.js'
import { emptyState, nextFireOf, readState } from '../schedule/store/state.js'
import type { ScheduleHistoryRecord, ScheduleJob, ScheduleJobState } from '../schedule/types.js'

/** Job ids are UUIDs (version 7 today); the pattern is the whole of what a request may name. */
export const SCHEDULE_JOB_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const SCHEDULE_JOBS_MAX = 500
export const SCHEDULE_HISTORY_DEFAULT = 50
export const SCHEDULE_HISTORY_MAX = 200
export const SCHEDULE_PROBLEMS_MAX = 20
export const SCHEDULE_PAL_MESSAGE = 'Pals do not read the host schedule.'
/** A heartbeat younger than this counts as a running service (the command line uses the same limit). */
export const SCHEDULE_HEARTBEAT_FRESH_MS = 90_000

const PROMPT_MAX = 8_000
const SCRIPT_MAX = 8_000
const LINE_MAX = 300
/** The history read stops here: the newest part of a file is what a screen shows. */
const HISTORY_READ_BYTES = 1024 * 1024
const PROBLEM_UNREADABLE = 'This job file cannot be read.'
const STATE_UNREADABLE = 'This job state cannot be read.'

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
	/** Notes a person left for the next run, oldest first, text bounded. Absent when there are none. */
	notes?: ScheduleNoteAnswer[]
	/** An edit staged while a run was in progress, waiting for its confirmation. Absent when none. */
	pendingEdit?: { stagedAt: string; baseRevision: number; words: number }
	/** Changes the job's own runs suggested and nobody has answered; nothing has changed. Absent when none. */
	proposals?: ScheduleProposalAnswer[]
}

export interface ScheduleProposalAnswer {
	id: string
	runId: string
	at: string
	reason: string
	/** Which fields it would change, never their values. */
	fields: ('prompt' | 'when' | 'budget')[]
}

export interface ScheduleNoteAnswer {
	id: string
	text: string
	at: string
	surface: 'cli' | 'tui' | 'desktop' | 'tool' | 'run'
	sticky: boolean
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

export interface ScheduleHostDeps {
	/** True when the host serves a Pal workspace. */
	readonly pal: () => boolean
	/** The OS home folder (tests); absent means `NAMZU_HOME` and the real home. */
	readonly home?: string
	readonly now?: () => number
}

const line = (text: unknown, max = LINE_MAX): string => sanitizeLine(String(text), max)

function exactKeys(
	params: unknown,
	allowed: readonly string[],
	required: readonly string[],
	what: string,
): Record<string, unknown> {
	const given = params === undefined ? {} : params
	if (!given || typeof given !== 'object' || Array.isArray(given))
		throw new Error(`Invalid ${what} request.`)
	const record = given as Record<string, unknown>
	if (Object.keys(record).some((key) => !allowed.includes(key)))
		throw new Error(`Invalid ${what} request.`)
	for (const key of required)
		if (record[key] === undefined) throw new Error(`Invalid ${what} request.`)
	return record
}

function jobIdOf(record: Record<string, unknown>): string {
	const id = record.id
	if (typeof id !== 'string' || !SCHEDULE_JOB_ID.test(id)) throw new Error('Invalid job id.')
	return id
}

function tzOf(job: ScheduleJob): string {
	return job.schedule.kind === 'cron' ? job.schedule.tz : hostTimeZone()
}

function stateCode(job: ScheduleJob): ScheduleStateCode {
	if (job.state === 'active' && !confirmationHolds(job)) return 'held'
	return job.state
}

function lastRunOf(state: ScheduleJobState): ScheduleLastRunAnswer | undefined {
	const run = state.lastRun
	if (!run) return undefined
	return {
		runId: run.runId,
		status: run.status,
		endedAt: run.endedAt,
		...(run.sessionId ? { sessionId: run.sessionId } : {}),
		...(run.refusedCalls ? { refusedCalls: run.refusedCalls } : {}),
		...(run.failedCalls ? { failedCalls: run.failedCalls } : {}),
		...(run.reason ? { reason: line(run.reason, 500) } : {}),
	}
}

function summaryOf(job: ScheduleJob, state: ScheduleJobState, now: Date): ScheduleJobSummaryAnswer {
	const tz = tzOf(job)
	const next = nextFireOf(job, state, now)
	const last = lastRunOf(state)
	const active = state.activeRun
	return {
		id: job.id,
		name: line(job.name, 64),
		state: stateCode(job),
		...(job.state === 'paused' && job.pausedBy ? { pausedBy: job.pausedBy } : {}),
		schedule: line(describeSchedule(job.schedule, { tz }), 200),
		tz,
		...(job.workspace === 'none'
			? { workspace: 'none' as const }
			: { folder: line(job.folder.canonical, 1_024) }),
		...(job.runKind && job.runKind !== 'agent' ? { kind: job.runKind } : {}),
		...(job.gate ? { gated: true as const } : {}),
		...(next ? { nextFireAt: next } : {}),
		...(last ? { lastRun: last } : {}),
		...(active
			? {
					activeRun: {
						status: active.status,
						...(active.sessionId ? { sessionId: active.sessionId } : {}),
						...(active.status === 'awaiting-approval' && active.handoff
							? { handoff: line(active.handoff.reason, 300) }
							: {}),
					},
				}
			: {}),
	}
}

function clipped(text: string, max: number): { text: string; truncated: boolean } {
	const chars = [...text].filter((ch) => {
		const code = ch.codePointAt(0) ?? 0
		if (code === 0x0a || code === 0x09) return true
		return !(
			code <= 0x1f ||
			(code >= 0x7f && code <= 0x9f) ||
			(code >= 0xd800 && code <= 0xdfff) ||
			(code >= 0x200b && code <= 0x200f) ||
			(code >= 0x2028 && code <= 0x202e) ||
			(code >= 0x2060 && code <= 0x206f) ||
			code === 0xfeff
		)
	})
	return chars.length > max
		? { text: chars.slice(0, max).join(''), truncated: true }
		: { text: chars.join(''), truncated: false }
}

function detailOf(
	job: ScheduleJob,
	state: ScheduleJobState,
	now: Date,
	paths: SchedulePaths,
): ScheduleJobDetailAnswer {
	const notes = readNotes(paths, job.id)
	const staged = readPendingEdit(paths, job.id)
	const proposals = readProposals(paths, job.id).filter((p) => isOpen(p, job.revision))
	const prompt = clipped(job.prompt, PROMPT_MAX)
	const script = job.script ? clipped(job.script.body, SCRIPT_MAX) : undefined
	const sites = job.permissions.browser
		? Object.keys(job.permissions.browser.sites).sort()
		: undefined
	return {
		...summaryOf(job, state, now),
		createdAt: job.createdAt,
		updatedAt: job.updatedAt,
		createdBy: job.createdBy.surface,
		prompt: prompt.text,
		...(prompt.truncated ? { promptTruncated: true as const } : {}),
		...(job.script && script
			? {
					script: {
						shell: job.script.shell,
						timeoutMs: job.script.timeoutMs,
						body: script.text,
						...(script.truncated ? { truncated: true as const } : {}),
					},
				}
			: {}),
		...(job.gate
			? {
					gate: {
						command: clipped(job.gate.command, 2_000).text,
						shell: job.gate.shell,
						timeoutMs: job.gate.timeoutMs,
					},
				}
			: {}),
		permissions: {
			...(job.permissions.preset ? { preset: job.permissions.preset } : {}),
			unmatched: job.permissions.unmatched,
			execution: job.permissions.execution,
			rules: Object.keys(job.permissions.rules).length,
			directories: job.permissions.additionalDirectories?.length ?? 0,
			...(sites ? { browserSites: sites.slice(0, 50).map((site) => line(site, 200)) } : {}),
		},
		budget: {
			maxIterations: job.budget.maxIterations,
			tokenBudget: job.budget.tokenBudget,
			timeoutMs: job.budget.timeoutMs,
		},
		...(job.model
			? {
					model: {
						provider: line(job.model.provider, 100),
						...(job.model.model ? { model: line(job.model.model, 200) } : {}),
					},
				}
			: {}),
		notify: {
			finished: job.notify.finished,
			failed: job.notify.failed,
			awaitingApproval: job.notify.awaitingApproval,
		},
		pauseAfterFailures: job.failurePolicy.pauseAfterFailures,
		...(job.confirmation ? { confirmedAt: job.confirmation.at } : {}),
		counters: {
			runs: state.counters.runs,
			failures: state.counters.failures,
			failureStreak: state.counters.failureStreak,
		},
		...(job.pausedAt ? { pausedAt: job.pausedAt } : {}),
		...(notes.length > 0
			? {
					notes: notes.map((n) => ({
						id: n.id,
						text: clipped(n.text, MAX_NOTE_BYTES).text,
						at: n.at,
						surface: n.surface,
						sticky: n.sticky,
					})),
				}
			: {}),
		...(proposals.length > 0
			? {
					proposals: proposals.map((p) => ({
						id: p.id,
						runId: p.runId,
						at: p.at,
						reason: clipped(p.reason, 500).text,
						fields: (['prompt', 'when', 'budget'] as const).filter(
							(f) => p.changes[f] !== undefined,
						),
					})),
				}
			: {}),
		...(staged
			? {
					pendingEdit: {
						stagedAt: staged.at,
						baseRevision: staged.baseRevision,
						words: staged.argv.length,
					},
				}
			: {}),
	}
}

function entryOf(record: ScheduleHistoryRecord): ScheduleHistoryEntryAnswer {
	switch (record.kind) {
		case 'run':
			return {
				kind: 'run',
				at: record.at,
				runId: record.runId,
				status: record.status,
				trigger: record.trigger,
				startedAt: record.startedAt,
				...(record.endedAt ? { endedAt: record.endedAt } : {}),
				...(record.sessionId ? { sessionId: record.sessionId } : {}),
				...(record.reason ? { reason: line(record.reason, 500) } : {}),
				...(record.summary ? { summary: line(record.summary, 500) } : {}),
				...(record.usage?.totalTokens !== undefined
					? { totalTokens: record.usage.totalTokens }
					: {}),
				...(record.refusedCalls ? { refusedCalls: record.refusedCalls.count } : {}),
				...(record.failedCalls ? { failedCalls: record.failedCalls.count } : {}),
				...(record.skipKind ? { skipKind: record.skipKind } : {}),
				...(record.handedBack ? { handedBack: line(record.handedBack.blocker, 300) } : {}),
			}
		case 'skip':
			return { kind: 'skip', at: record.at, count: record.count, reason: line(record.reason, 300) }
		case 'missed':
			return {
				kind: 'missed',
				at: record.at,
				count: record.count,
				reason: line(record.reason, 300),
			}
		case 'job':
			return {
				kind: 'job',
				at: record.at,
				action: record.action,
				by: line(record.by, 100),
				...(record.detail ? { detail: line(record.detail, 300) } : {}),
			}
	}
}

/** The daemon's own heartbeat time, read as a bare file: nothing is called, nothing is started. */
function heartbeatAt(paths: SchedulePaths): string | undefined {
	try {
		const beat = JSON.parse(readFileSync(paths.heartbeat, 'utf8')) as {
			at?: unknown
			desktop?: boolean
		}
		return !beat.desktop && typeof beat.at === 'string' && !Number.isNaN(Date.parse(beat.at))
			? beat.at
			: undefined
	} catch {
		return undefined
	}
}

export function createDesktopScheduleMethods(deps: ScheduleHostDeps) {
	const now = deps.now ?? Date.now
	const paths = () => {
		if (deps.pal()) throw new Error(SCHEDULE_PAL_MESSAGE)
		return schedulePaths(namzuHomePath(deps.home))
	}
	return {
		methods: {
			/** Every job with its state and last run; a file that cannot be read is listed as a problem. */
			'namzu/schedule/jobs': async (
				params?: Record<string, unknown>,
			): Promise<ScheduleJobsAnswer> => {
				exactKeys(params, [], [], 'schedule')
				const at = paths()
				const { jobs, errors } = listJobs(at)
				const clock = new Date(now())
				const problems: ScheduleProblemAnswer[] = errors.map((error) => ({
					...(error.id && SCHEDULE_JOB_ID.test(error.id) ? { id: error.id } : {}),
					...(error.name ? { name: line(error.name, 64) } : {}),
					message: PROBLEM_UNREADABLE,
				}))
				const shown: ScheduleJobSummaryAnswer[] = []
				for (const job of jobs.slice(0, SCHEDULE_JOBS_MAX)) {
					// The id comes from file content: it must be a UUID and the file's own name.
					if (!SCHEDULE_JOB_ID.test(job.id) || !existsSync(at.job(job.id))) {
						problems.push({ message: PROBLEM_UNREADABLE })
						continue
					}
					let state: ScheduleJobState
					try {
						state = readState(at, job.id)
					} catch {
						problems.push({ id: job.id, name: line(job.name, 64), message: STATE_UNREADABLE })
						state = emptyState(job.id)
					}
					shown.push(summaryOf(job, state, clock))
				}
				return {
					v: 1,
					jobs: shown,
					problems: problems.slice(0, SCHEDULE_PROBLEMS_MAX),
					...(jobs.length > SCHEDULE_JOBS_MAX ? { truncated: true as const } : {}),
				}
			},
			/** One job by id, with the fields the detail screen shows. */
			'namzu/schedule/job': async (
				params?: Record<string, unknown>,
			): Promise<ScheduleJobAnswer> => {
				const id = jobIdOf(exactKeys(params, ['id'], ['id'], 'schedule job'))
				const at = paths()
				let job: ScheduleJob | undefined
				try {
					job = readJob(at, id)
				} catch {
					throw new Error('This job cannot be read.')
				}
				if (!job || job.id !== id) throw new Error('No such job.')
				let state: ScheduleJobState
				try {
					state = readState(at, id)
				} catch {
					throw new Error('This job cannot be read.')
				}
				return { v: 1, job: detailOf(job, state, new Date(now()), at) }
			},
			/** A job's recent runs and changes, newest first. */
			'namzu/schedule/history': async (
				params?: Record<string, unknown>,
			): Promise<ScheduleHistoryAnswer> => {
				const record = exactKeys(params, ['id', 'limit'], ['id'], 'schedule history')
				const id = jobIdOf(record)
				const limit = record.limit
				if (
					limit !== undefined &&
					(typeof limit !== 'number' ||
						!Number.isInteger(limit) ||
						limit < 1 ||
						limit > SCHEDULE_HISTORY_MAX)
				)
					throw new Error('Invalid limit.')
				const at = paths()
				const folded = foldHistory(readHistoryTail(at, id, HISTORY_READ_BYTES))
				const take = limit ?? SCHEDULE_HISTORY_DEFAULT
				return {
					v: 1,
					jobId: id,
					entries: folded.slice(0, take).map(entryOf),
					more: Math.max(0, folded.length - take),
				}
			},
			/** Whether a schedule service is installed and whether its daemon is alive, from files only. */
			'namzu/schedule/service': async (
				params?: Record<string, unknown>,
			): Promise<ScheduleServiceAnswer> => {
				exactKeys(params, [], [], 'schedule service')
				const at = paths()
				let manifest: ReturnType<typeof readManifest>
				try {
					manifest = readManifest(at)
				} catch {
					manifest = undefined
				}
				const beat = heartbeatAt(at)
				const fresh = beat !== undefined && now() - Date.parse(beat) < SCHEDULE_HEARTBEAT_FRESH_MS
				return {
					v: 1,
					status: fresh ? 'running' : manifest ? 'installed' : 'not-installed',
					installed: manifest !== undefined,
					...(manifest ? { platform: manifest.platform, name: line(manifest.name, 100) } : {}),
					...(beat ? { heartbeatAt: beat } : {}),
				}
			},
		},
	}
}
