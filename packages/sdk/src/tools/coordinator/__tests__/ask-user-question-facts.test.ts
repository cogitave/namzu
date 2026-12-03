import { describe, expect, it } from 'vitest'

import type { HITLResumeDecision, ResumeHandler } from '../../../types/hitl/index.js'
import type { SessionId, TurnId } from '../../../types/ids/index.js'
import type { ToolContext } from '../../../types/tool/index.js'
import { admitToolFacts } from '../../admit-facts.js'
import { buildAskUserQuestionTool } from '../ask-user-question.js'

const context: ToolContext = {
	sessionId: '4db4b128-e808-43d9-ac50-b6e79a72c452' as SessionId,
	turnId: '0199a3c2-7c1e-7b4a-9d2f-5e6a7b8c9d0e' as TurnId,
	workingDirectory: '/tmp/test',
	abortSignal: new AbortController().signal,
	env: {},
	log: () => {},
	toolUseId: 'toolu_facts',
}

const run = async (input: unknown, decision: HITLResumeDecision) => {
	const resumeHandler: ResumeHandler = async () => decision
	const tool = buildAskUserQuestionTool({ resumeHandler })
	return tool.execute(tool.inputSchema.parse(input) as never, context)
}

const opts = [{ label: 'One' }, { label: 'Two' }]

describe('ask_user_question reports what the person answered as typed facts', () => {
	it('carries the picked labels and the words as written, on a single question', async () => {
		const words = 'say "hi", then\nnote: "x" → çağrı 🚀'
		const result = await run({ questions: [{ question: 'Which: "one"?', options: opts }] }, {
			action: 'answer_question',
			selectedOptionIds: [],
			answers: [{ questionId: 'toolu_facts#0', selectedOptionIds: [], freeText: words }],
		} as HITLResumeDecision)
		expect(result.facts).toEqual({
			kind: 'questions',
			outcome: 'answered',
			questions: [
				{ question: 'Which: "one"?', options: ['One', 'Two'], freeText: words, answered: true },
			],
		})
		expect(admitToolFacts(JSON.parse(JSON.stringify(result.facts)))).toEqual(result.facts)
	})
	it('marks each question of a batch as answered or not', async () => {
		const result = await run(
			{
				questions: [
					{ question: 'A?', header: 'Ha', options: opts },
					{ question: 'B?', header: 'Hb', options: opts },
				],
			},
			{
				action: 'answer_question',
				selectedOptionIds: [],
				answers: [{ questionId: 'toolu_facts#1', selectedOptionIds: ['opt_2'] }],
			} as unknown as HITLResumeDecision,
		)
		expect(result.facts).toMatchObject({
			kind: 'questions',
			outcome: 'answered',
			questions: [
				{ question: 'A?', header: 'Ha', answered: false },
				{ question: 'B?', header: 'Hb', picked: ['Two'], answered: true },
			],
		})
	})
	it('reports a talk-it-over with the questions and their options', async () => {
		const result = await run({ questions: [{ question: 'A?', options: opts }] }, {
			action: 'answer_question',
			discuss: true,
		} as HITLResumeDecision)
		expect(result.success).toBe(false)
		expect(result.facts).toEqual({
			kind: 'questions',
			outcome: 'discussed',
			questions: [{ question: 'A?', options: ['One', 'Two'], answered: false }],
		})
	})
	it('cuts over-long own words instead of dropping them, so an answered row is never empty', () => {
		const long = 'x'.repeat(25_000)
		const admitted = admitToolFacts({
			kind: 'questions',
			outcome: 'answered',
			questions: [{ question: 'Q', options: ['a'], freeText: long, answered: true }],
		})
		expect(admitted?.kind).toBe('questions')
		const words = admitted?.kind === 'questions' ? admitted.questions[0]?.freeText : undefined
		expect(words?.length).toBe(20_000)
		expect(words?.endsWith('…')).toBe(true)
		expect(words?.startsWith('x'.repeat(100))).toBe(true)
	})
})
