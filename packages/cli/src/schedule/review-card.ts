/**
 * What a host that draws its own confirmation (the desktop app) is told about a job the model
 * proposed: the same facts the terminal's review screen is drawn from (`ScheduleReviewRequest`,
 * built by the shared tool host from the job the CLI would save), as plain JSON. Every field is
 * computed by the host from that job, never from the model's words, and every piece of text a
 * person reads before saying yes goes through `visibleScheduleMessage`, so a control or invisible
 * character cannot reorder or hide what the card shows.
 */

import type { ScheduleReviewAnswer, ScheduleReviewRequest } from '../tui/ScheduleReviewOverlay.js'
import {
	VISIBLE_SOURCE_NOTE,
	visibleScheduleMessage,
	visibleScheduleSource,
} from './visible-source.js'

export const SCHEDULE_REVIEW_QUESTION_ID = 'schedule-review'

/**
 * What an app names at `initialize` when it can draw the schedule card. Without it the model is not
 * given the `schedule` tool, because an older app would show the question as a two-button prompt
 * with none of the job on it.
 */
export const SCHEDULE_CARD_CAPABILITY = 'namzu/schedule-card'

/**
 * The option ids of the card's one question. Anything else is a cancel, and so is a cancel that
 * was never pressed: only `create` (and `save`, for a change) lets the tool write a job.
 */
export const SCHEDULE_REVIEW_OPTIONS = ['cancel', 'create', 'save'] as const

/** The payload of the desktop's schedule confirmation card. */
export interface ScheduleReviewCard {
	readonly action: 'create' | 'update' | 'confirm'
	readonly name: string
	/** The schedule in words, with its zone. */
	readonly when: string
	/** The next fire times, ISO-8601 UTC. */
	readonly nextRuns: readonly string[]
	/** The folder the job runs in, or a label for the private scheduler workspace. */
	readonly folder: string
	readonly kind: 'agent' | 'script' | 'script+agent'
	/** The model the agent phase is pinned to; absent for a pure script. */
	readonly model?: string
	/** Where the results go: back into the conversation the job was made in, or nowhere in particular. */
	readonly delivery: 'source-conversation' | 'none'
	/** False when the job's generic success notices are off (failures still notify). */
	readonly notifyOnFinish: boolean
	/** Which credential the agent phase will use, as the host found it; absent for a pure script. */
	readonly credentialSource?: string
	/** The prompt as the run will read it; empty for a pure script. */
	readonly prompt: string
	readonly script?: {
		readonly body: string
		readonly shell: string
		readonly timeoutSeconds: number
	}
	readonly gate?: {
		readonly command: string
		readonly shell: string
		readonly timeoutSeconds: number
	}
	readonly permissions: {
		/** One line per rule, config denies included. */
		readonly rules: readonly string[]
		readonly unmatched: 'park' | 'deny' | 'allow'
		readonly execution: 'host' | 'sandbox'
		readonly network: boolean
		/** The permission set changes from the next run (a change the model proposed). */
		readonly changes: boolean
	}
	readonly budget: {
		readonly maxIterations: number
		/** Zero: no token limit for an agent phase, or no model use for a pure script. */
		readonly tokenBudget: number
		readonly timeoutSeconds: number
	}
	/** ISO-8601 UTC; absent for a job with no time box. */
	readonly expiresAt?: string
	readonly warnings: readonly string[]
	/** What the prompt tripwire found. */
	readonly findings: readonly string[]
	/** For a change: one `-`/`+` line per difference from the job as it stands, host-computed. */
	readonly changes: readonly string[]
	/** The whole host-computed confirmation, nothing clipped. */
	readonly fullText: string
	/** Set when any text below shows a hidden character as `\u{CODEPOINT}`: what that means. */
	readonly hiddenCharactersNote?: string
	/** False for a job the person asked for themselves (never from the tool). */
	readonly proposedByModel: boolean
}

/**
 * The line a finished, confirmed `create` leaves in the transcript. The desktop draws it as the
 * "task created" card with a link to the Scheduled page, so its form is the card's source: the name
 * is the host's own (the job as saved), never the model's wording.
 */
export function scheduleCreatedLabel(name: string, paused: boolean): string {
	return `Scheduled task "${name}" ${paused ? 'created paused' : 'created'}`
}

export function scheduleReviewCard(request: ScheduleReviewRequest): ScheduleReviewCard {
	const p = request.preview
	let hidden = false
	// Each text is shown with hidden and control characters as code points; the note says so once.
	const v = (text: string): string => {
		const shown = visibleScheduleSource(text)
		if (shown.escaped) hidden = true
		return shown.text
	}
	const card: ScheduleReviewCard = {
		action: request.action,
		name: v(p.name),
		when: v(p.schedule),
		nextRuns: p.nextFireTimes.slice(0, 5),
		folder: p.workspace === 'none' ? 'Private scheduler workspace (no project)' : v(p.folder),
		kind: p.runKind ?? 'agent',
		...(p.model ? { model: v(p.model) } : {}),
		delivery: p.delivery?.kind === 'source-conversation' ? 'source-conversation' : 'none',
		notifyOnFinish: p.notifyOnFinish !== false,
		...(p.runKind !== 'script' && p.credentialSource
			? { credentialSource: v(p.credentialSource) }
			: {}),
		prompt: v(p.prompt),
		...(p.script
			? {
					script: {
						body: v(p.script.body),
						shell: p.script.shell,
						timeoutSeconds: Math.round(p.script.timeoutMs / 1000),
					},
				}
			: {}),
		...(p.gate
			? {
					gate: {
						command: v(p.gate.command),
						shell: p.gate.shell,
						timeoutSeconds: Math.round(p.gate.timeoutMs / 1000),
					},
				}
			: {}),
		permissions: {
			rules: p.rules.map((rule) => v(rule)),
			unmatched: p.unmatched,
			execution: p.execution,
			network: p.networkAccess,
			changes: request.permissionsChange === true,
		},
		budget: {
			maxIterations: p.budget.maxIterations,
			tokenBudget: p.budget.tokenBudget,
			timeoutSeconds: Math.round(p.budget.timeoutMs / 1000),
		},
		...(p.expiresAt ? { expiresAt: p.expiresAt } : {}),
		warnings: p.warnings.map((warning) => v(warning)),
		findings: (request.promptFindings ?? []).map((finding) => v(finding)),
		changes: (request.changes ?? []).map((line) => v(line)),
		fullText: visibleScheduleMessage(request.fullText),
		proposedByModel: request.proposedByModel !== false,
	}
	return hidden ? { ...card, hiddenCharactersNote: VISIBLE_SOURCE_NOTE } : card
}

/**
 * The answer the person gave on the card, read as the review screen's own answer. Only the one
 * option of the one question counts; an answer that names anything else, or two options, or none,
 * is a cancel.
 */
export function pickedScheduleAnswer(
	answer:
		| {
				kind: string
				selectedOptionIds?: readonly string[]
				answers?: readonly { questionId: string; selectedOptionIds: readonly string[] }[]
		  }
		| undefined,
	action: ScheduleReviewRequest['action'],
): ScheduleReviewAnswer {
	if (!answer || answer.kind !== 'answer') return 'cancel'
	const entry = answer.answers?.find((item) => item.questionId === SCHEDULE_REVIEW_QUESTION_ID)
	const picked = entry ? entry.selectedOptionIds : answer.answers ? [] : answer.selectedOptionIds
	if (!picked || picked.length !== 1) return 'cancel'
	const id = picked[0]
	if (action === 'create' || action === 'confirm') return id === 'create' ? 'create' : 'cancel'
	return id === 'save' ? 'save' : 'cancel'
}
