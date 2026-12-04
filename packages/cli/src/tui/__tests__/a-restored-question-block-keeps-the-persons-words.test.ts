/**
 * The block a question call leaves is drawn from the typed facts the tool reported, live and
 * from a saved conversation alike, so the person's words come back as written. A conversation
 * saved before those facts existed is read from the receipt text, anchored on the questions
 * the call asked.
 */
import {
	type HITLResumeDecision,
	type Message,
	type SessionRecord,
	buildAskUserQuestionTool,
	createAssistantMessage,
	createToolMessage,
	createUserMessage,
} from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { projectConversation } from '../App.js'
import { trailFromRecords } from '../restored-rows.js'

const SESSION = '00000000-0000-4000-8000-0000000000cc'
const TURN = '00000000-0000-4000-8000-000000000301'

const WORDS = 'line one\nnote: "quoted" here → çağrı 🚀\nsay "a", "b"'

const QUESTIONS = [
	{ question: 'First: "which"?', header: 'Q1' },
	{ question: 'Second?', header: 'Q2' },
]

async function answered() {
	const tool = buildAskUserQuestionTool({
		resumeHandler: async () =>
			({
				action: 'answer_question',
				selectedOptionIds: [],
				answers: [
					{ questionId: 'call_1#0', selectedOptionIds: ['opt_1'] },
					{ questionId: 'call_1#1', selectedOptionIds: [], freeText: WORDS },
				],
			}) as HITLResumeDecision,
	})
	const input = {
		questions: QUESTIONS.map((q) => ({ ...q, options: [{ label: 'Red' }, { label: 'Blue' }] })),
	}
	const result = await tool.execute(
		tool.inputSchema.parse(input) as never,
		{
			sessionId: SESSION,
			turnId: TURN,
			workingDirectory: '/tmp/test',
			abortSignal: new AbortController().signal,
			env: {},
			log: () => {},
			toolUseId: 'call_1',
		} as never,
	)
	return { input, result }
}

async function restored(withFacts: boolean): Promise<string[]> {
	const { input, result } = await answered()
	const user = { ...createUserMessage('ask me'), id: 'u' } as Message
	const call = {
		...createAssistantMessage('', [
			{
				id: 'call_1',
				type: 'function',
				function: { name: 'ask_user_question', arguments: JSON.stringify(input) },
			},
		]),
		id: 'a1',
	} as Message
	const out = { ...createToolMessage(result.output, 'call_1', false), id: 't1' } as Message
	const reply = { ...createAssistantMessage('Done.'), id: 'a2' } as Message
	const messages = [user, call, out, reply]
	const records: SessionRecord[] = []
	let seq = 0
	const push = (r: Record<string, unknown>) =>
		records.push({
			v: 1,
			id: `r-${seq}`,
			seq: seq++,
			ts: '2026-12-03T10:00:00.000Z',
			sessionId: SESSION,
			...r,
		} as unknown as SessionRecord)
	push({ type: 'turn_started', turnId: TURN })
	for (const m of messages)
		push({ type: 'message', turnId: TURN, messageId: m.id, role: m.role, content: m })
	if (withFacts) {
		push({
			type: 'tool_completed',
			turnId: TURN,
			toolUseId: 'call_1',
			toolName: 'ask_user_question',
			result: result.output,
			isError: false,
			facts: result.facts,
		})
	}
	push({ type: 'turn_completed', turnId: TURN, result: '' })
	let n = 0
	return projectConversation(messages, () => `row-${++n}`, [], {
		trail: trailFromRecords(records),
	}).map((row) => row.content)
}

describe('a resumed question block', () => {
	const expected = ['· Q1 → Red', `· Q2 → ${WORDS}`].join('\n')
	it('is drawn whole from the saved facts', async () => {
		const rows = await restored(true)
		const head = rows.indexOf("Answered Namzu's questions:")
		expect(head).toBeGreaterThanOrEqual(0)
		expect(rows[head + 1]).toBe(expected)
	})
	it('is drawn from the receipt, by the questions the call asked, when nothing else was saved', async () => {
		const rows = await restored(false)
		const head = rows.indexOf("Answered Namzu's questions:")
		expect(head).toBeGreaterThanOrEqual(0)
		expect(rows[head + 1]).toBe(expected)
	})
})
