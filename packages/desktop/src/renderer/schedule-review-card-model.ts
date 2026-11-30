import {
	type QuestionResponse,
	SCHEDULE_REVIEW_QUESTION_ID,
	type ScheduleReviewCard,
	type ScheduleReviewChoice,
} from '../shared/question-protocol.js'
import { friendlySchedule, tidyPath } from './schedule-model.js'

/**
 * What the schedule confirmation card says, as plain values: no React and no clock, so the wording
 * and the rules can be tested on their own. The host computed every fact from the job it would
 * save; the card only words them. Nothing here reads the model's text.
 */

export const SCHEDULE_REVIEW_LABELS: Readonly<Record<ScheduleReviewChoice, string>> = {
	confirm: 'Confirm',
	cancel: 'Cancel',
}

export interface ScheduleReviewRow {
	label: string
	value: string
	/** A second line under the value, in the muted colour. */
	note?: string
	/** A list shown under the value, behind a "Show the N rules" line: one entry per line, never cut. */
	list?: { summary: string; items: string[] }
	/** Long text the person must read whole: shown in its own scrolling box, never cut. */
	block?: boolean
	tone?: 'warn'
	/** The model's change touches this row. */
	changed?: boolean
}

export interface ScheduleReviewView {
	title: string
	/** Who proposed it: this card exists only for a job the model proposed. */
	byline: string
	/** For a change: the `-`/`+` lines, shown first. */
	changes: string[]
	rows: ScheduleReviewRow[]
	warnings: string[]
	/** The whole confirmation, for the person who wants every line. */
	fullText: string
	hiddenCharactersNote?: string
	confirmLabel: string
}

const UNMATCHED: Record<ScheduleReviewCard['permissions']['unmatched'], string> = {
	park: 'A call no rule covers waits for you to answer.',
	deny: 'A call no rule covers is refused.',
	allow: 'A call no rule covers is allowed.',
}

const KIND: Record<ScheduleReviewCard['kind'], string> = {
	agent: 'Namzu works on a prompt',
	script: 'A fixed script runs, with no model',
	'script+agent': 'A script decides whether Namzu works on a prompt',
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function budgetText(budget: ScheduleReviewCard['budget'], kind: ScheduleReviewCard['kind']) {
	const minutes =
		budget.timeoutSeconds >= 120
			? `${Math.round(budget.timeoutSeconds / 60)} minutes`
			: `${budget.timeoutSeconds} seconds`
	if (kind === 'script') return `Stops after ${minutes}. Uses no model.`
	const tokens =
		budget.tokenBudget === 0
			? 'no token limit'
			: `up to ${budget.tokenBudget.toLocaleString('en-US')} tokens`
	return `Each run: ${plural(budget.maxIterations, 'step')}, ${tokens}, stops after ${minutes}.`
}

/** A moment in the viewer's own zone, with the zone said: the schedule line beside it may name another. */
export function localMoment(iso: string): string {
	const date = new Date(iso)
	if (Number.isNaN(date.getTime())) return iso
	return `${date.toLocaleString(undefined, { timeZoneName: 'short' })} (your time)`
}

export function permissionsText(permissions: ScheduleReviewCard['permissions']): string {
	const rules =
		permissions.rules.length === 0 ? 'No rules' : plural(permissions.rules.length, 'rule')
	return `${rules}. ${UNMATCHED[permissions.unmatched]}`
}

/** The words a change line starts with, per row: which rows the model's change touches. */
const ROW_WORDS: Record<string, readonly string[]> = {
	Name: ['name'],
	When: ['when', 'schedule', 'next', 'time zone', 'tz'],
	Folder: ['folder', 'workspace', 'scope', 'dirs', 'directories'],
	Results: ['results', 'notify'],
	Runs: ['kind', 'model'],
	Script: ['script', 'shell'],
	Gate: ['gate'],
	Prompt: ['prompt'],
	Permissions: [
		'permission',
		'rule',
		'unmatched',
		'execution',
		'network',
		'allow',
		'deny',
		'browser',
	],
	Budget: ['budget'],
	Expires: ['expires'],
}

function touches(label: string, changes: readonly string[]): boolean {
	const words = ROW_WORDS[label.startsWith('Prompt') ? 'Prompt' : label] ?? []
	return changes.some((line) => {
		const body = line.replace(/^[-+]\s*/, '').toLowerCase()
		return words.some((word) => body.startsWith(word))
	})
}

export function scheduleReviewView(card: ScheduleReviewCard): ScheduleReviewView {
	const change = card.action === 'update'
	const rows: ScheduleReviewRow[] = [
		{ label: 'Name', value: card.name },
		{
			label: 'When',
			value: friendlySchedule(card.when),
			...(card.nextRuns[0] ? { note: `First run ${localMoment(card.nextRuns[0])}` } : {}),
		},
		{ label: 'Folder', value: tidyPath(card.folder) },
		{
			label: 'Results',
			value:
				card.delivery === 'source-conversation'
					? 'Posted back into this conversation'
					: 'Not posted back into a conversation',
			note: card.notifyOnFinish
				? 'You are notified when a run finishes.'
				: 'Success notices are off; failures still notify.',
		},
		{
			label: 'Runs',
			value: KIND[card.kind],
			...(card.model ? { note: card.model } : {}),
		},
	]
	if (card.kind !== 'script')
		rows.push({
			label: 'Credential',
			value: card.credentialSource ?? 'Not checked here: the scheduler looks for one when it runs.',
		})
	if (card.script)
		rows.push({
			label: 'Script',
			value: card.script.body,
			note: `${card.script.shell}, stops after ${card.script.timeoutSeconds} seconds. It runs on this computer as you.`,
			block: true,
		})
	if (card.gate)
		rows.push({
			label: 'Gate',
			value: card.gate.command,
			note: `${card.gate.shell}, up to ${card.gate.timeoutSeconds} seconds. Runs before every run; the model is called only when it exits 0 and prints something.`,
			block: true,
		})
	if (card.prompt.trim())
		rows.push({
			label: card.kind === 'script+agent' ? 'Prompt, if the gate says wake' : 'Prompt',
			value: card.prompt,
			block: true,
		})
	rows.push({
		label: 'Permissions',
		value: permissionsText(card.permissions),
		note: [
			card.permissions.execution === 'sandbox' ? 'Runs in a sandbox.' : 'Runs on this computer.',
			card.permissions.network ? 'It can reach the network.' : '',
		]
			.filter(Boolean)
			.join(' '),
		...(card.permissions.rules.length > 0
			? {
					list: {
						summary: `Show the ${plural(card.permissions.rules.length, 'rule')}`,
						items: card.permissions.rules,
					},
				}
			: {}),
		...(card.permissions.changes ? { tone: 'warn' as const } : {}),
	})
	rows.push({ label: 'Budget', value: budgetText(card.budget, card.kind) })
	rows.push({
		label: 'Expires',
		value: card.expiresAt ? localMoment(card.expiresAt) : 'Never',
	})
	if (change) for (const row of rows) if (touches(row.label, card.changes)) row.changed = true
	return {
		title: change
			? `Save the change to "${card.name}"?`
			: `Create the scheduled task "${card.name}"?`,
		byline: 'Proposed by the model. It runs later, with nobody watching.',
		changes: change ? card.changes : [],
		rows,
		warnings: [
			...(card.permissions.changes
				? ['The permissions change: from the next run the task may do what the rules allow.']
				: []),
			...card.warnings,
			...card.findings,
		],
		fullText: card.fullText,
		...(card.hiddenCharactersNote ? { hiddenCharactersNote: card.hiddenCharactersNote } : {}),
		confirmLabel: SCHEDULE_REVIEW_LABELS.confirm,
	}
}

/** The card's answer, in the shape every question answers with. */
export function scheduleReviewResponse(
	choice: ScheduleReviewChoice,
	card: Pick<ScheduleReviewCard, 'action'>,
): QuestionResponse {
	const option = choice === 'cancel' ? 'cancel' : card.action === 'update' ? 'save' : 'create'
	return {
		kind: 'answer',
		answers: [{ questionId: SCHEDULE_REVIEW_QUESTION_ID, selectedOptionIds: [option] }],
	}
}

const CREATED_LABEL = /^Scheduled task "(.+)" (created|created paused)$/
/** What a replayed conversation keeps of the call: the label its own presenter wrote for the proposal. */
const PROPOSED_LABEL = /^Propose scheduled job · (.+?)(?: · [^·]*)?$/

/**
 * A finished, confirmed `create` as the "created" card reads it: the task's name, and whether it
 * was created paused when that is known. A live update says both (the host's own line); a replayed
 * conversation keeps only the proposal's label, which a call can reach `completed` with only after
 * the person pressed Confirm (anything else is a cancelled or failed call). Anything else is no card.
 */
export function scheduleCreatedOf(
	view: { kind: string; label?: string } | undefined,
): { name: string; paused: boolean | undefined } | undefined {
	if (view?.kind !== 'generic' || typeof view.label !== 'string') return undefined
	const first = view.label.split('\n', 1)[0] ?? ''
	const made = CREATED_LABEL.exec(first)
	if (made?.[1]) return { name: made[1], paused: made[2] === 'created paused' }
	const proposed = PROPOSED_LABEL.exec(first)
	return proposed?.[1] ? { name: proposed[1], paused: undefined } : undefined
}

export const SCHEDULE_TOOL = 'schedule'

/** A transcript tool as the created card reads it: only a completed `schedule` call counts. */
export function scheduleCreatedOfTool(
	tool: { title?: string; status: string; view?: { kind: string; label?: string } } | undefined,
): { name: string; paused: boolean | undefined } | undefined {
	if (!tool || tool.title !== SCHEDULE_TOOL || tool.status !== 'completed') return undefined
	return scheduleCreatedOf(tool.view)
}
