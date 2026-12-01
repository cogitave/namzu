import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PermissionView } from '../shared/protocol.js'
import {
	type ScheduleReviewCard,
	readQuestionNotice,
	readScheduleReviewCard,
} from '../shared/question-protocol.js'
import { ComposerScheduleReview } from './composer-schedule-review.js'
import { ScheduleCreatedCard } from './schedule-created-card.js'
import {
	budgetText,
	permissionsText,
	scheduleCreatedOf,
	scheduleCreatedOfTool,
	scheduleReviewResponse,
	scheduleReviewView,
} from './schedule-review-card-model.js'

const card = (extra: Partial<ScheduleReviewCard> = {}): ScheduleReviewCard => ({
	action: 'create',
	name: 'weekday-report',
	when: 'at 09:00 on Monday through Friday (UTC)',
	nextRuns: ['2026-12-01T09:00:00.000Z'],
	folder: '/work/project',
	kind: 'agent',
	model: 'deepseek/deepseek-chat',
	delivery: 'source-conversation',
	notifyOnFinish: true,
	credentialSource: 'DEEPSEEK_API_KEY (environment)',
	prompt: 'List the TODO comments.',
	permissions: {
		rules: ['allow read', 'deny bash'],
		unmatched: 'deny',
		execution: 'host',
		network: false,
		changes: false,
	},
	budget: { maxIterations: 20, tokenBudget: 200000, timeoutSeconds: 900 },
	warnings: [],
	findings: [],
	changes: [],
	fullText: 'PROPOSED BY THE MODEL, NOT BY YOU\nName weekday-report',
	proposedByModel: true,
	...extra,
})

const ask = (scheduleReview: ScheduleReviewCard): PermissionView => ({
	id: 'r1',
	sessionId: 's',
	projectId: 'p',
	calls: [
		{ id: 'r1', name: 'ask_user_question', input: {}, isDestructive: false, alwaysAsk: true },
	],
	question: { questions: [] },
	scheduleReview,
})
const draw = (value: ScheduleReviewCard, count = 1) =>
	renderToStaticMarkup(
		createElement(ComposerScheduleReview, {
			permission: ask(value),
			count,
			onAnswer: () => true,
		}),
	)

describe('the schedule confirmation card', () => {
	it('lists what the job will do and offers Cancel and Confirm, nothing else', () => {
		const html = draw(card())
		expect(html).toContain('Create the scheduled task &quot;weekday-report&quot;?')
		for (const label of [
			'Name',
			'When',
			'Folder',
			'Results',
			'Runs',
			'Credential',
			'Prompt',
			'Permissions',
			'Budget',
			'Expires',
		])
			expect(html).toContain(`<dt>${label}</dt>`)
		expect(html).toContain('Weekdays at 09:00 (UTC)')
		expect(html).toContain('List the TODO comments.')
		expect(html).toContain('2 rules. A call no rule covers is refused.')
		expect(html).toContain('Show the 2 rules')
		expect(html).toContain('<li>deny bash</li>')
		expect(html).toContain('Never')
		expect(html).toContain('Posted back into this conversation')
		expect(html).toContain('DEEPSEEK_API_KEY (environment)')
		expect(html).toContain('(your time)')
		expect(html).toContain('>Cancel')
		expect(html).toContain('data-action="confirm"')
		expect(html.match(/<button/g)).toHaveLength(2)
		expect(html).toContain('Show everything Namzu will save')
		expect(html).toContain('PROPOSED BY THE MODEL, NOT BY YOU')
	})

	it('shows a script, a gate and a permissions change in their own words', () => {
		const html = draw(
			card({
				kind: 'script+agent',
				script: { body: 'df -h /var', shell: 'sh', timeoutSeconds: 20 },
				gate: { command: 'test -s alerts.txt', shell: 'sh', timeoutSeconds: 5 },
				permissions: { ...card().permissions, changes: true },
				warnings: ['This run can reach the network.'],
			}),
		)
		expect(html).toContain('df -h /var')
		expect(html).toContain('test -s alerts.txt')
		expect(html).toContain('Prompt, if the gate says wake')
		expect(html).toContain('The permissions change')
		expect(html).toContain('This run can reach the network.')
	})

	it('says Save the change for an update and answers it with save', () => {
		const update = card({ action: 'update' })
		expect(draw(update)).toContain('Save the change to &quot;weekday-report&quot;?')
		expect(scheduleReviewResponse('confirm', update)).toEqual({
			kind: 'answer',
			answers: [{ questionId: 'schedule-review', selectedOptionIds: ['save'] }],
		})
		expect(scheduleReviewResponse('confirm', card())).toEqual({
			kind: 'answer',
			answers: [{ questionId: 'schedule-review', selectedOptionIds: ['create'] }],
		})
		expect(scheduleReviewResponse('cancel', card())).toEqual({
			kind: 'answer',
			answers: [{ questionId: 'schedule-review', selectedOptionIds: ['cancel'] }],
		})
	})

	it('words budget and permissions for a script, an unlimited agent and an empty rule set', () => {
		expect(budgetText({ maxIterations: 0, tokenBudget: 0, timeoutSeconds: 20 }, 'script')).toBe(
			'Stops after 20 seconds. Uses no model.',
		)
		expect(budgetText({ maxIterations: 1, tokenBudget: 0, timeoutSeconds: 900 }, 'agent')).toBe(
			'Each run: 1 step, no token limit, stops after 15 minutes.',
		)
		expect(permissionsText({ ...card().permissions, rules: [], unmatched: 'park' })).toBe(
			'No rules. A call no rule covers waits for you to answer.',
		)
		expect(scheduleReviewView(card()).byline).toContain('Proposed by the model')
	})
})

describe('reading the card from the host', () => {
	const sent = (extra: Record<string, unknown> = {}) => ({ ...card(), ...extra })

	it('reads a whole card and drops one that is missing a part', () => {
		expect(readScheduleReviewCard(sent())?.name).toBe('weekday-report')
		for (const broken of [
			{ name: '' },
			{ kind: 'other' },
			{ permissions: { rules: [] } },
			{ budget: { maxIterations: -1, tokenBudget: 0, timeoutSeconds: 1 } },
			{ fullText: '' },
			{ nextRuns: 'soon' },
			{ delivery: 'elsewhere' },
			{ notifyOnFinish: 'yes' },
		])
			expect(readScheduleReviewCard(sent(broken)), JSON.stringify(broken)).toBeUndefined()
		expect(readScheduleReviewCard(null)).toBeUndefined()
	})

	it('drops the whole request when its schedule card does not read, so the host is told skipped', () => {
		const question = {
			questions: [
				{
					id: 'schedule-review',
					question: 'Create?',
					options: [{ id: 'cancel', label: 'Cancel' }],
					multiSelect: false,
					allowFreeText: false,
				},
			],
		}
		const notice = readQuestionNotice({
			sessionId: 's',
			requestId: 'r',
			question,
			scheduleReview: sent(),
		})
		expect(notice?.scheduleReview?.name).toBe('weekday-report')
		expect(
			readQuestionNotice({
				sessionId: 's',
				requestId: 'r',
				question,
				scheduleReview: sent({ when: '' }),
			}),
		).toBeUndefined()
	})
})

describe('the created card', () => {
	const done = (label: string, status = 'completed', title = 'schedule') => ({
		title,
		status,
		view: { kind: 'generic', label },
	})

	it('reads the line the host wrote, from the schedule tool and nothing else', () => {
		expect(scheduleCreatedOfTool(done('Scheduled task "weekday-report" created'))).toEqual({
			name: 'weekday-report',
			paused: false,
		})
		expect(scheduleCreatedOfTool(done('Scheduled task "a" created paused'))).toEqual({
			name: 'a',
			paused: true,
		})
		// A replayed conversation keeps the proposal's label; completed means the person confirmed it.
		expect(
			scheduleCreatedOfTool(done('Propose scheduled job · weekday-report · 30 9 * * 1-5')),
		).toEqual({ name: 'weekday-report', paused: undefined })
		expect(
			scheduleCreatedOfTool(
				done('Propose scheduled job · weekday-report · 30 9 * * 1-5', 'failed'),
			),
		).toBeUndefined()
		expect(scheduleCreatedOfTool(done('Change scheduled job · weekday-report'))).toBeUndefined()
		expect(scheduleCreatedOfTool(done('Scheduled task "x" created', 'running'))).toBeUndefined()
		expect(
			scheduleCreatedOfTool(done('Scheduled task "x" created', 'completed', 'bash')),
		).toBeUndefined()
		expect(scheduleCreatedOfTool(done('Cancelled — no job was created'))).toBeUndefined()
		expect(scheduleCreatedOf({ kind: 'terminal' })).toBeUndefined()
	})

	it('links to the task in the Scheduled page', () => {
		const html = renderToStaticMarkup(
			createElement(ScheduleCreatedCard, { name: 'weekday-report', paused: false }),
		)
		expect(html).toContain('Scheduled task &quot;weekday-report&quot;')
		expect(html).toContain('Open in Scheduled')
		expect(
			renderToStaticMarkup(createElement(ScheduleCreatedCard, { name: 'a', paused: true })),
		).toContain('Created paused')
	})
})

describe('a change card', () => {
	const update = card({
		action: 'update',
		changes: ['- When at 09:00', '+ When at 10:00', '+ Prompt  Look again'],
	})

	it('puts what changes first and marks the rows it touches', () => {
		const view = scheduleReviewView(update)
		expect(view.changes).toEqual(update.changes)
		const changed = view.rows.filter((row) => row.changed).map((row) => row.label)
		expect(changed).toEqual(['When', 'Prompt'])
		expect(draw(update)).toContain('What changes')
	})

	it('shows no change block for a new job', () => {
		expect(scheduleReviewView(card()).changes).toEqual([])
		expect(draw(card())).not.toContain('What changes')
	})

	it('reads the changes and rejects a card without them', () => {
		expect(readScheduleReviewCard(update)?.changes).toEqual(update.changes)
		expect(readScheduleReviewCard({ ...update, changes: undefined })).toBeUndefined()
	})

	it('reads a card at the tool\u2019s worst case', () => {
		const big = 'x'.repeat(300_000)
		expect(
			readScheduleReviewCard(card({ fullText: big, prompt: big.slice(0, 160_000) })),
		).toBeDefined()
		expect(readScheduleReviewCard(card({ folder: 'f'.repeat(30_000) }))).toBeDefined()
	})
})
