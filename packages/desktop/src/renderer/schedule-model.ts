import type {
	ScheduleHistoryEntryAnswer,
	ScheduleJobDetailAnswer,
	ScheduleJobSummaryAnswer,
	ScheduleServiceAnswer,
} from '../shared/schedule-protocol.js'
import { foldSearchText } from './text-fold.js'

/**
 * What the Scheduled screen shows, as plain functions of the engine's answers: chips, lines, order,
 * which controls a job gets and why one is off. No clock, no window and no engine call in here (the
 * caller passes `now`), so every rule is a test.
 */

export type Tone = 'good' | 'warn' | 'bad' | 'plain'
export interface Chip {
	label: string
	tone: Tone
	/** The sentence behind the chip, for its tooltip. */
	title?: string
}

/** The request a new conversation opens with when the person picks "Create with Namzu"; it waits in the box, unsent. */
export const NEW_SCHEDULE_PROMPT =
	'I want to set up a scheduled task. Ask me what it should do, which folder it works in and when it should run, then set it up so I can confirm it.'

/** The command a person types to confirm a job again; the screen never confirms for them. */
export const confirmCommand = (name: string): string => `namzu schedule confirm ${name}`
export const NEW_TASK_COMMAND =
	'namzu schedule add my-task --prompt "What it should do" --when "0 8 * * 1-5" --permissions read-only'
const quoteArg = (text: string): string => `"${text.replace(/(["\\$`])/g, '\\$1')}"`
export const editTaskCommand = (name: string): string =>
	`namzu schedule edit ${name} --prompt "New instructions"`
/** The terminal command that makes one of the templates; it is shown to be copied. */
export function templateCommand(t: ScheduleTemplate): string {
	return `namzu schedule add ${t.id} --prompt ${quoteArg(t.prompt)} --when ${quoteArg(t.cron)} --permissions read-only`
}
export const SERVICE_INSTALL_COMMAND = 'namzu schedule service install'

/** The one status chip of a job. */
export function statusChip(job: ScheduleJobSummaryAnswer): Chip {
	switch (job.state) {
		case 'active':
			return { label: 'Active', tone: 'good' }
		case 'paused':
			if (job.pausedBy === 'auto-event-rate')
				return {
					label: 'Paused: too many updates',
					tone: 'warn',
					title: 'What it watches changed too often, so it stopped itself.',
				}
			if (job.pausedBy === 'run')
				return {
					label: 'Paused by its own run',
					tone: 'warn',
					title: 'A run of this job stopped it from running again. Resume it when you are ready.',
				}
			return job.pausedBy === 'auto-failure-streak'
				? {
						label: 'Paused after failures',
						tone: 'warn',
						title: 'It failed several runs in a row and stopped itself.',
					}
				: { label: 'Paused by you', tone: 'plain' }
		case 'held':
			return {
				label: 'Held',
				tone: 'bad',
				title:
					'A file in the folder that runs code changed. Confirm the task again in the terminal before it runs.',
			}
		case 'pending-confirmation':
			return {
				label: 'Waiting for confirmation',
				tone: 'warn',
				title: 'Nobody has confirmed this task yet. Confirm it in the terminal.',
			}
		case 'completed':
			return { label: 'Completed', tone: 'plain' }
		case 'expired':
			return { label: 'Expired', tone: 'plain' }
	}
}

/** The small chips Namzu adds beside the status: what the task is made of, and what it needs. */
export function extraChips(job: ScheduleJobSummaryAnswer): Chip[] {
	const chips: Chip[] = []
	if (job.activeRun?.status === 'awaiting-approval')
		chips.push({
			label: 'Waiting for you',
			tone: 'warn',
			title: job.activeRun.handoff ?? 'A run needs an answer before it can go on.',
		})
	if (job.kind === 'script')
		chips.push({
			label: 'Script · 0 tokens',
			tone: 'plain',
			title: 'Runs a script; no model call.',
		})
	else if (job.kind === 'script+agent')
		chips.push({
			label: 'Script + agent',
			tone: 'plain',
			title: 'A script decides whether the model runs.',
		})
	if (job.gated)
		chips.push({
			label: 'Gate',
			tone: 'plain',
			title: 'A check runs first; the model is called only when it passes.',
		})
	return chips
}

/** Hidden by default: finished for good. */
export const isHiddenByDefault = (job: ScheduleJobSummaryAnswer): boolean =>
	job.state === 'completed' || job.state === 'expired'

/** A run waits for the person, or the last run failed: the sidebar shows a mark. */
export function needsAttention(job: ScheduleJobSummaryAnswer): boolean {
	if (isHiddenByDefault(job)) return false
	if (job.activeRun?.status === 'awaiting-approval') return true
	if (job.state === 'held') return true
	return (
		job.state === 'paused' &&
		(job.pausedBy === 'auto-failure-streak' || job.pausedBy === 'auto-event-rate')
	)
}

export function railMark(jobs: readonly ScheduleJobSummaryAnswer[] | undefined): boolean {
	return !!jobs && jobs.some(needsAttention)
}

const FAILED = new Set(['failed', 'timed-out', 'blocked-config', 'check-failed', 'interrupted'])

/** Words for a run's status, and the tone of its chip. */
export function runStatus(status: string): Chip {
	switch (status) {
		case 'completed':
			return { label: 'Completed', tone: 'good' }
		case 'running':
			return { label: 'Running', tone: 'good' }
		case 'awaiting-approval':
		case 'needs-a-person':
			return { label: 'Needs you', tone: 'warn' }
		case 'approval-expired':
			return { label: 'Not answered', tone: 'warn' }
		case 'skipped':
			return { label: 'Skipped', tone: 'plain' }
		case 'cancelled':
			return { label: 'Cancelled', tone: 'plain' }
		case 'timed-out':
			return { label: 'Timed out', tone: 'bad' }
		case 'blocked-config':
			return { label: 'Blocked', tone: 'bad' }
		case 'interrupted':
			return { label: 'Interrupted', tone: 'bad' }
		case 'check-failed':
			return { label: 'Check failed', tone: 'bad' }
		case 'failed':
			return { label: 'Failed', tone: 'bad' }
		default:
			return { label: status.replace(/-/g, ' '), tone: FAILED.has(status) ? 'bad' : 'plain' }
	}
}

// -- time

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const clock = (date: Date): string =>
	date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
const weekday = (date: Date): string => date.toLocaleDateString([], { weekday: 'short' })
const dayMonth = (date: Date): string =>
	date.toLocaleDateString([], { day: 'numeric', month: 'short' })
const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString()

/** "in 12 min", "Tue 08:30", "3 Dec 08:30": when something will happen. */
export function futureTime(iso: string, now: Date): string {
	const at = new Date(iso)
	const ms = at.getTime() - now.getTime()
	if (Number.isNaN(ms)) return ''
	if (ms < MINUTE) return 'now'
	if (ms < HOUR) return `in ${Math.round(ms / MINUTE)} min`
	if (sameDay(at, now)) return `today ${clock(at)}`
	if (ms < 6 * DAY) return `${weekday(at)} ${clock(at)}`
	return `${dayMonth(at)} ${clock(at)}`
}

/** "2h ago", "yesterday", "3 Dec": when something happened. */
export function pastTime(iso: string, now: Date): string {
	const at = new Date(iso)
	const ms = now.getTime() - at.getTime()
	if (Number.isNaN(ms)) return ''
	if (ms < MINUTE) return 'just now'
	if (ms < HOUR) return `${Math.round(ms / MINUTE)} min ago`
	if (ms < DAY) return `${Math.round(ms / HOUR)}h ago`
	if (ms < 2 * DAY) return 'yesterday'
	if (ms < 7 * DAY) return `${Math.round(ms / DAY)} days ago`
	return dayMonth(at)
}

/** A run's own times in the history: today's with a clock only, older ones with the day. */
export function stamp(iso: string, now: Date): string {
	const at = new Date(iso)
	if (Number.isNaN(at.getTime())) return ''
	if (sameDay(at, now)) return `Today ${clock(at)}`
	const ms = now.getTime() - at.getTime()
	if (ms < 2 * DAY) return 'Yesterday'
	if (ms < 7 * DAY) return `${weekday(at)} ${clock(at)}`
	return `${dayMonth(at)} ${clock(at)}`
}

// -- lines

/** "Weekdays at 08:30 · ~/code/shop": the schedule and where it runs. */
export function scheduleLine(job: ScheduleJobSummaryAnswer): string {
	const { when, where } = scheduleParts(job)
	return where ? `${when} · ${where}` : when
}

/** The schedule's short wording and the folder, apart, so a card can cut the first and keep the second. */
export function scheduleParts(job: ScheduleJobSummaryAnswer): { when: string; where: string } {
	return {
		when: friendlySchedule(job.schedule),
		where: job.folder ? tidyPath(job.folder) : job.workspace === 'none' ? 'no folder' : '',
	}
}

const MONTHS: Record<string, string> = {
	January: 'Jan',
	February: 'Feb',
	March: 'Mar',
	April: 'Apr',
	May: 'May',
	June: 'Jun',
	July: 'Jul',
	August: 'Aug',
	September: 'Sep',
	October: 'Oct',
	November: 'Nov',
	December: 'Dec',
}

/**
 * The engine's sentence in the words a card has room for: "at 08:30 on Monday through Friday (Europe/Istanbul)"
 * becomes "Weekdays at 08:30 (Europe/Istanbul)", and month names are cut to three letters. Anything it
 * does not recognise stays as the engine wrote it, with a capital.
 */
export function friendlySchedule(text: string): string {
	let out = text
	const at = /^at (\d{1,2}:\d{2}) (?:on )?(.+?)( \([^)]*\))?$/.exec(out)
	if (at) {
		const [, time, rest, zone = ''] = at
		const days = /^Monday through Friday$/.test(rest ?? '') ? 'weekdays' : rest
		out = `${days} at ${time}${zone}`
	}
	out = out.replace(
		/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/g,
		(m) => MONTHS[m] ?? m,
	)
	out = out.replace(/ of the month in /, ' of ')
	return sentence(out)
}

/** The engine words a schedule in lower case ("at 08:30 on …", "every 30 minutes"); a line starts with a capital. */
export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** The home folder shortened to ~, for a line that is read and not clicked. */
export function tidyPath(path: string): string {
	const match = /^(?:\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(.*)$/.exec(path)
	return match ? `~${match[1]?.replace(/\\/g, '/') ?? ''}` : path
}

export interface MetaLine {
	icon: 'clock' | 'check' | 'alert'
	text: string
	tone?: Tone
}

const runWord = (status: string): string => runStatus(status).label.toLowerCase()

/** The next-run and last-run lines under a card. */
export function metaLines(job: ScheduleJobSummaryAnswer, now: Date): MetaLine[] {
	const lines: MetaLine[] = []
	if (job.state === 'held')
		return [
			{
				icon: 'alert',
				text: 'A file that runs code changed. Confirm again in the terminal.',
				tone: 'bad',
			},
		]
	if (job.activeRun?.status === 'awaiting-approval')
		lines.push({
			icon: 'alert',
			text: job.activeRun.handoff
				? `Run needs an answer: ${job.activeRun.handoff}`
				: 'Run needs an answer',
			tone: 'warn',
		})
	else if (job.activeRun?.status === 'running') lines.push({ icon: 'clock', text: 'Running now' })
	if (job.nextFireAt && job.state === 'active')
		lines.unshift({ icon: 'clock', text: `Next run ${futureTime(job.nextFireAt, now)}` })
	if (job.lastRun) {
		const why =
			job.lastRun.status === 'skipped' && job.lastRun.reason ? `, ${job.lastRun.reason}` : ''
		lines.push({
			icon: FAILED.has(job.lastRun.status) ? 'alert' : 'check',
			text: `Last run ${runWord(job.lastRun.status)} ${pastTime(job.lastRun.endedAt, now)}${why}`,
			...(FAILED.has(job.lastRun.status) ? { tone: 'bad' as const } : {}),
		})
	}
	return lines
}

/** The scheduler and optional service line under the control row. */
export interface ServiceLine {
	tone: 'good' | 'warn' | 'plain'
	text: string
	/** A command to copy, shown in mono after the text. */
	command?: string
}
export function serviceLine(
	service: ScheduleServiceAnswer | null | undefined,
): ServiceLine | undefined {
	if (!service) return undefined
	if (service.status === 'running')
		return {
			tone: 'good',
			text: 'Schedule service running on this computer. Tasks run while it is on, with Namzu open or closed.',
		}
	if (service.status === 'installed')
		return {
			tone: 'warn',
			text: 'The schedule service is installed but not answering. Tasks run while Namzu is open, including in the tray.',
		}
	return {
		tone: 'plain',
		text: 'Tasks run while Namzu is open, including in the tray. To also run tasks when Namzu is closed, you can set up the optional schedule service.',
		command: SERVICE_INSTALL_COMMAND,
	}
}

// -- controls

export interface Controls {
	runNow: { shown: boolean; disabled: boolean; why?: string }
	/** The switch: on when the task will run on its own. */
	toggle: { on: boolean; disabled: boolean; why?: string; action?: 'pause' | 'resume' }
	edit: boolean
	remove: boolean
}

/**
 * Which controls a job gets. A task nobody confirmed (or that changed since) cannot be switched on or
 * run from here: the screen says to confirm it in the terminal, as that is where the digest is read.
 */
export function controlsFor(job: ScheduleJobSummaryAnswer): Controls {
	const finished = isHiddenByDefault(job)
	const confirmWhy = 'Confirm this task in the terminal first.'
	const busy = !!job.activeRun
	const canRun = job.state === 'active'
	return {
		// Always drawn, so the action column lines up; the title says why it is off.
		runNow: {
			shown: true,
			disabled: !canRun || busy,
			...(busy
				? { why: 'A run is already going or waiting for you.' }
				: job.state === 'held' || job.state === 'pending-confirmation'
					? { why: confirmWhy }
					: finished
						? { why: 'This task has finished.' }
						: !canRun
							? { why: 'Resume the task to run it.' }
							: {}),
		},
		toggle:
			job.state === 'active'
				? { on: true, disabled: false, action: 'pause' }
				: job.state === 'paused'
					? { on: false, disabled: false, action: 'resume' }
					: job.state === 'pending-confirmation'
						? { on: false, disabled: true, why: confirmWhy }
						: job.state === 'held'
							? { on: false, disabled: true, why: confirmWhy }
							: { on: false, disabled: true, why: 'This task has finished.' },
		edit: true,
		remove: true,
	}
}

// -- list: search, filter, sort

export type ScheduleSort = 'next-run' | 'name'
export const SCHEDULE_SORTS: readonly { id: ScheduleSort; label: string }[] = [
	{ id: 'next-run', label: 'Next run' },
	{ id: 'name', label: 'Name' },
]

export type ScheduleFilter = 'all' | 'active' | 'paused' | 'attention'
export const SCHEDULE_FILTERS: readonly { id: ScheduleFilter; label: string }[] = [
	{ id: 'all', label: 'All tasks' },
	{ id: 'active', label: 'Active' },
	{ id: 'paused', label: 'Paused' },
	{ id: 'attention', label: 'Needs attention' },
]

function matchesFilter(job: ScheduleJobSummaryAnswer, filter: ScheduleFilter): boolean {
	switch (filter) {
		case 'all':
			return true
		case 'active':
			return job.state === 'active'
		case 'paused':
			return job.state === 'paused'
		case 'attention':
			return needsAttention(job)
	}
}

export interface ListView {
	rows: ScheduleJobSummaryAnswer[]
	/** Completed and expired tasks left out, until the person asks. */
	hidden: number
}

export function listView(
	jobs: readonly ScheduleJobSummaryAnswer[],
	options: { query: string; filter: ScheduleFilter; sort: ScheduleSort; showCompleted: boolean },
): ListView {
	const query = foldSearchText(options.query.trim())
	const found = jobs.filter(
		(job) =>
			matchesFilter(job, options.filter) &&
			(!query ||
				foldSearchText(job.name).includes(query) ||
				foldSearchText(job.folder ?? '').includes(query)),
	)
	const hidden = options.showCompleted ? 0 : found.filter(isHiddenByDefault).length
	const shown = options.showCompleted ? found : found.filter((job) => !isHiddenByDefault(job))
	const byName = (a: ScheduleJobSummaryAnswer, b: ScheduleJobSummaryAnswer) =>
		a.name.localeCompare(b.name)
	const rows = [...shown].sort((a, b) => {
		if (options.sort === 'name') return byName(a, b)
		// A task with a next run comes before one without; the soonest first.
		const x = a.nextFireAt ? Date.parse(a.nextFireAt) : Number.POSITIVE_INFINITY
		const y = b.nextFireAt ? Date.parse(b.nextFireAt) : Number.POSITIVE_INFINITY
		return x === y ? byName(a, b) : x - y
	})
	return { rows, hidden }
}

// -- templates

export interface ScheduleTemplate {
	id: string
	title: string
	description: string
	when: string
	/** The same schedule as the terminal reads it. */
	cron: string
	/** What the task tells Namzu to do, as the terminal command carries it. */
	prompt: string
	icon: 'sunrise' | 'mail' | 'calendar' | 'checks' | 'lightbulb' | 'radar'
}

/** Namzu's own six: plain text and a schedule each, nothing tied to an account or a connector. */
export const SCHEDULE_TEMPLATES: readonly ScheduleTemplate[] = [
	{
		id: 'daily-briefing',
		title: 'Daily briefing',
		description: 'What needs your attention today across your notes, open work and this folder.',
		when: 'Weekdays at 8:00 AM',
		cron: '0 8 * * 1-5',
		prompt:
			'Write a short briefing of what needs my attention today: open work in this folder, recent changes and anything due. Save it as notes/briefing.md.',
		icon: 'sunrise',
	},
	{
		id: 'inbox-triage',
		title: 'Inbox triage',
		description: 'Sort the new files in a folder you name by urgency and draft a reply for each.',
		when: 'Weekdays at 8:00 AM',
		cron: '0 8 * * 1-5',
		prompt:
			'Read the new files in inbox/, sort them by urgency and write a draft reply for each into drafts/.',
		icon: 'mail',
	},
	{
		id: 'meeting-prep',
		title: 'Meeting prep',
		description: 'A short brief before each meeting you list, covering context and an agenda.',
		when: 'Weekdays at 8:00 AM',
		cron: '0 8 * * 1-5',
		prompt:
			'For each meeting listed in meetings.md today, write a short brief with context and a suggested agenda into notes/meeting-prep.md.',
		icon: 'calendar',
	},
	{
		id: 'weekly-review',
		title: 'Weekly review',
		description: 'A Friday summary of what changed in this folder this week.',
		when: 'Every Friday at 4:00 PM',
		cron: '0 16 * * 5',
		prompt:
			'Summarise what changed in this folder this week: files touched, decisions in the notes and what is still open. Save it as notes/week.md.',
		icon: 'checks',
	},
	{
		id: 'content-ideas',
		title: 'Content ideas',
		description: 'Draft a few post ideas each week from the notes you keep in a folder.',
		when: 'Every Monday at 9:00 AM',
		cron: '0 9 * * 1',
		prompt:
			'Read the notes in this folder and draft five post ideas for this week. Save them as notes/ideas.md.',
		icon: 'lightbulb',
	},
	{
		id: 'monitor-a-topic',
		title: 'Monitor a topic',
		description: 'Check a page or a command you name and tell you only when something changed.',
		when: 'Every day at 9:00 AM',
		cron: '0 9 * * *',
		prompt:
			'Check the page or command named in notes/watch.md. Write to notes/watch-log.md only when something changed since the last run.',
		icon: 'radar',
	},
]

// -- detail

export interface DetailRow {
	label: string
	/** Lines of plain text; `mono` ones are drawn in the code face. */
	lines: { text: string; mono?: boolean; muted?: boolean }[]
}

const minutes = (ms: number): string => {
	const m = Math.round(ms / MINUTE)
	return m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`
}
const secondsOrMinutes = (ms: number): string =>
	ms < MINUTE ? `${Math.round(ms / 1000)} s` : minutes(ms)
const tokens = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`)

const PRESETS = {
	'read-only': 'Read only',
	'edit-in-folder': 'Edit in folder',
	custom: 'Custom rules',
} as const
const UNMATCHED = {
	park: 'a call no rule covers waits for you',
	deny: 'a call no rule covers is refused',
	allow: 'a call no rule covers is allowed',
} as const

/** The Details column: when, folder, permissions, gate, budget, failures, notices, model, made. */
export function detailRows(job: ScheduleJobDetailAnswer, now: Date): DetailRow[] {
	const rows: DetailRow[] = []
	rows.push({
		label: 'When',
		lines: [
			{ text: sentence(job.schedule) },
			{
				text: `${job.tz}${job.nextFireAt && job.state === 'active' ? ` · next ${futureTime(job.nextFireAt, now)}` : ''}`,
				muted: true,
			},
		],
	})
	rows.push({
		label: 'Folder',
		lines: [
			job.folder
				? { text: tidyPath(job.folder), mono: true }
				: { text: 'No project folder (a scratch folder)', muted: true },
			{
				text: `This computer · ${job.permissions.execution === 'sandbox' ? 'in the sandbox' : 'on the host'}`,
				muted: true,
			},
		],
	})
	const p = job.permissions
	const perm = [
		`${p.rules} ${p.rules === 1 ? 'rule' : 'rules'}`,
		UNMATCHED[p.unmatched],
		...(p.directories
			? [`${p.directories} more ${p.directories === 1 ? 'folder' : 'folders'}`]
			: []),
		...(p.browserSites?.length
			? [`browser: ${p.browserSites.length} ${p.browserSites.length === 1 ? 'site' : 'sites'}`]
			: []),
	].join(' · ')
	rows.push({
		label: 'Permissions',
		lines: [{ text: p.preset ? PRESETS[p.preset] : 'Custom rules' }, { text: perm, muted: true }],
	})
	if (job.gate)
		rows.push({
			label: 'Gate',
			lines: [
				{ text: job.gate.command, mono: true },
				{
					text: `Runs first; the model is called only when it passes. ${secondsOrMinutes(job.gate.timeoutMs)} limit.`,
					muted: true,
				},
			],
		})
	if (job.script)
		rows.push({
			label: 'Script',
			lines: [
				{ text: job.script.body.split('\n', 1)[0] ?? '', mono: true },
				{
					text: `${job.script.shell} · ${secondsOrMinutes(job.script.timeoutMs)} limit`,
					muted: true,
				},
			],
		})
	const b = job.budget
	rows.push({
		label: 'Budget',
		lines: [
			{
				text: [
					`${b.maxIterations} steps`,
					b.tokenBudget > 0 ? `${tokens(b.tokenBudget)} tokens` : 'no token limit',
					secondsOrMinutes(b.timeoutMs),
				].join(' · '),
			},
		],
	})
	rows.push({
		label: 'If it keeps failing',
		lines: [
			{
				text:
					job.pauseAfterFailures > 0
						? `Paused after ${job.pauseAfterFailures} failures in a row`
						: 'Keeps trying',
			},
		],
	})
	const n = job.notify
	rows.push({
		label: 'Tell me when',
		lines: [
			{
				text:
					[n.finished && 'it finishes', n.failed && 'it fails', n.awaitingApproval && 'it needs me']
						.filter(Boolean)
						.join(', ')
						.replace(/^./, (c) => c.toUpperCase()) || 'Never',
			},
		],
	})
	if (job.model)
		rows.push({
			label: 'Model',
			lines: [
				{
					text: job.model.model ? `${job.model.provider} · ${job.model.model}` : job.model.provider,
				},
			],
		})
	const by = job.createdBy === 'tool' ? 'in a conversation' : 'in the terminal'
	rows.push({
		label: 'Made',
		lines: [
			{
				text: `Created ${by}, ${dayMonth(new Date(job.createdAt))}${job.confirmedAt ? `, confirmed ${sameDay(new Date(job.confirmedAt), new Date(job.createdAt)) ? 'that day' : dayMonth(new Date(job.confirmedAt))}` : ', not confirmed yet'}`,
			},
		],
	})
	return rows
}

/** One line for a run in the Runs card. */
export function runFacts(
	entry: Extract<ScheduleHistoryEntryAnswer, { kind: 'run' }>,
	now: Date,
): string {
	const parts: string[] = [stamp(entry.startedAt, now)]
	if (entry.endedAt)
		parts[0] = `${stamp(entry.startedAt, now)} to ${clock(new Date(entry.endedAt))}`
	if (entry.totalTokens) parts.push(`${tokens(entry.totalTokens)} tokens`)
	if (entry.refusedCalls)
		parts.push(`${entry.refusedCalls} ${entry.refusedCalls === 1 ? 'call' : 'calls'} refused`)
	if (entry.failedCalls)
		parts.push(`${entry.failedCalls} ${entry.failedCalls === 1 ? 'call' : 'calls'} failed`)
	return parts.join(' · ')
}

export interface HistoryRow {
	key: string
	chip: Chip
	text: string
	at: string
}

/** A history line: a status chip, what happened in a sentence, and when. */
export function historyRow(entry: ScheduleHistoryEntryAnswer, now: Date): HistoryRow {
	switch (entry.kind) {
		case 'run': {
			const chip = runStatus(entry.status)
			return {
				key: `run:${entry.runId}`,
				chip,
				text:
					entry.summary ??
					entry.reason ??
					entry.handedBack ??
					(entry.trigger === 'manual' ? 'Run now' : ''),
				at: stamp(entry.startedAt, now),
			}
		}
		case 'skip':
			return {
				key: `skip:${entry.at}`,
				chip: { label: 'Skipped', tone: 'plain' },
				text: entry.reason,
				at: stamp(entry.at, now),
			}
		case 'missed':
			return {
				key: `missed:${entry.at}`,
				chip: { label: 'Missed', tone: 'warn' },
				text: entry.reason,
				at: stamp(entry.at, now),
			}
		case 'job':
			return {
				key: `job:${entry.at}:${entry.action}`,
				chip: { label: 'Changed', tone: 'plain' },
				text: `${entry.action.replace(/-/g, ' ')} by ${entry.by}${entry.detail ? `: ${entry.detail}` : ''}`,
				at: stamp(entry.at, now),
			}
	}
}
