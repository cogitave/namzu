import { describe, expect, it } from 'vitest'

import { type HITLResumeDecision, buildAskUserQuestionTool } from '@namzu/sdk'

import { questionOutcome } from './answered-questions.js'
import { type ToolEndEvent, toolEndRows } from './tool-end-rows.js'

describe('what a finished question call shows', () => {
	it('reads a picked option as `question → answer`', () => {
		expect(questionOutcome('User answered "Which database?": "Postgres"')).toEqual({
			kind: 'answered',
			lines: ['· Which database? → Postgres'],
		})
	})
	it('drops the meaning block the model gets, and joins several picks', () => {
		expect(
			questionOutcome(
				'User answered "Which checks?": "Lint", "Types"\nWhat the picked options mean:\n- "Lint": style',
			),
		).toEqual({ kind: 'answered', lines: ['· Which checks? → Lint, Types'] })
	})
	it('reads own words, and a note beside a pick', () => {
		expect(questionOutcome('User answered "Who?" in their own words: "the sales team"')).toEqual({
			kind: 'answered',
			lines: ['· Who? → the sales team'],
		})
		expect(
			questionOutcome(
				'User answered "Who?": "Board"\nAdditional note from the user: "keep it short"',
			),
		).toEqual({ kind: 'answered', lines: ['· Who? → Board, keep it short'] })
	})
	it('reads a batch one row per answered question and leaves out the unanswered', () => {
		expect(
			questionOutcome(
				[
					'The user answered 2 of 3 questions:',
					'Audience: "Board"',
					'Features: "Auth", "Export" (note: "and logs")',
					'Region: not answered, assume nothing',
					'What the picked options mean:',
					'- "Board" (Audience): top level',
				].join('\n'),
			),
		).toEqual({
			kind: 'answered',
			lines: ['· Audience → Board', '· Features → Auth, Export, and logs'],
		})
		expect(
			questionOutcome('The user answered 1 of 1 questions:\nColour (own words): "teal"'),
		).toEqual({ kind: 'answered', lines: ['· Colour → teal'] })
	})
	it('reads a talk-it-over as one row per question with its options', () => {
		expect(
			questionOutcome(
				'The user doesn\'t want to answer yet: they want to talk these questions over first. Do not assume.\n\nQuestions asked:\n- "Which database?"\n  Options: Postgres / SQLite / MongoDB\n  (No answer provided)\n- "Which region?"\n  (No answer provided)',
			),
		).toEqual({
			kind: 'discussed',
			lines: ['· Which database? (Postgres / SQLite / MongoDB)', '· Which region?'],
		})
	})
	it("keeps the person's own words as one string on every path", () => {
		const words = 'a", "b and "quoted" \u2192 c\nsecond line'
		expect(questionOutcome(`User answered "Who?" in their own words: "${words}"`)).toEqual({
			kind: 'answered',
			lines: [`· Who? \u2192 ${words}`],
		})
		expect(
			questionOutcome(`The user answered 1 of 1 questions:\nColour (own words): "${words}"`),
		).toEqual({ kind: 'answered', lines: [`· Colour \u2192 ${words}`] })
		expect(
			questionOutcome(
				`The user answered 2 of 2 questions:\nColour (own words): "x", "y"\nSize: "Big" (note: "${words}")`,
			),
		).toEqual({
			kind: 'answered',
			lines: ['· Colour \u2192 x", "y', `· Size \u2192 Big, ${words}`],
		})
		expect(
			questionOutcome(
				`User answered "Who?": "Board"\nAdditional note from the user: "${words}"\nWhat the picked options mean:\n- "Board": top`,
			),
		).toEqual({ kind: 'answered', lines: [`· Who? \u2192 Board, ${words}`] })
	})
	it('leaves any other text alone', () => {
		expect(questionOutcome('The user did not answer this question.')).toBeUndefined()
		expect(questionOutcome(undefined)).toBeUndefined()
	})
})

const end = (over: Partial<ToolEndEvent>): ToolEndEvent =>
	({
		kind: 'tool-end',
		toolUseId: 'c1',
		toolName: 'ask_user_question',
		isError: false,
		summary: 'User answered "Which database?": "Postgres"',
		...over,
	}) as ToolEndEvent

describe('the rows of an answered question call', () => {
	it('is one block: a heading and the answer, with nothing else around it', () => {
		const built = toolEndRows(
			end({ output: 'User answered "Which database?": "Postgres"' }),
			{ label: 'Ask user question' },
			{ hasPlan: false },
		)
		expect(built.kind === 'rows' ? built.rows.map((row) => [row.glyph, row.content]) : []).toEqual([
			['●', "Answered Namzu's questions:"],
			['⎿', '· Which database? → Postgres'],
		])
	})
	it('has one result row with a line per question', () => {
		const built = toolEndRows(
			end({ output: 'The user answered 2 of 2 questions:\nA: "x"\nB: "y"' }),
			undefined,
			{ hasPlan: false },
		)
		expect(built.kind === 'rows' ? built.rows.map((row) => [row.glyph, row.content]) : []).toEqual([
			['●', "Answered Namzu's questions:"],
			['⎿', '· A → x\n· B → y'],
		])
	})
	it('marks a set-aside question as declined, from its error result', () => {
		const built = toolEndRows(
			end({
				isError: true,
				output:
					'The user doesn\'t want to answer yet: they want to talk the question over first.\n\nQuestions asked:\n- "Which database?"\n  Options: A / B\n  (No answer provided)',
			}),
			undefined,
			{ hasPlan: false },
		)
		expect(built.kind === 'rows' ? built.rows[0]?.content : '').toBe(
			"Declined to answer Namzu's questions:",
		)
		expect(built.kind === 'rows' ? built.rows[1]?.content : '').toBe('· Which database? (A / B)')
	})
	it('keeps the ordinary rows for a call nobody answered', () => {
		const built = toolEndRows(
			end({ output: 'The user did not answer this question. Do not assume a choice.' }),
			{ label: 'Ask user question' },
			{ hasPlan: false },
		)
		expect(built.kind === 'rows' ? built.rows[0]?.content : '').toBe('Ask user question')
	})
})

/** The nasty words: delimiters, quotes, a line shaped like a row, arrows, emoji, Turkish letters. */
const NASTY = [
	'plain',
	'a", "b',
	'say "hi"',
	'line one\nnote: "quoted" here\nthird',
	'x: "y"',
	'one \u2192 two',
	'\ud83d\ude80 roket',
	'\u00e7a\u011fr\u0131 \u015f\u00fc\u00f6 \u0130I',
	'Z2: "A"\nZ1 (own words): "B"',
	'" in their own words: "',
	'ends with a quote"',
]

const CTX = {
	sessionId: '4db4b128-e808-43d9-ac50-b6e79a72c452',
	turnId: '0199a3c2-7c1e-7b4a-9d2f-5e6a7b8c9d0e',
	workingDirectory: '/tmp/test',
	abortSignal: new AbortController().signal,
	env: {},
	log: () => {},
	toolUseId: 'toolu_fuzz',
} as never

/** Runs the real tool and returns what the model reads and what the screen is drawn from. */
async function ask(
	questions: { question: string; header?: string }[],
	answers: { index: number; pick?: string; words?: string }[],
) {
	const tool = buildAskUserQuestionTool({
		resumeHandler: async () =>
			({
				action: 'answer_question',
				selectedOptionIds: [],
				answers: answers.map((a) => ({
					questionId: `toolu_fuzz#${a.index}`,
					selectedOptionIds: a.pick ? [a.pick] : [],
					...(a.words !== undefined ? { freeText: a.words } : {}),
				})),
			}) as HITLResumeDecision,
	})
	const input = {
		questions: questions.map((q) => ({
			...q,
			options: [{ label: 'Red' }, { label: 'Blue' }],
		})),
	}
	const result = await tool.execute(tool.inputSchema.parse(input) as never, CTX)
	return {
		output: result.output,
		facts: result.facts as Parameters<typeof questionOutcome>[1],
		asked: questions,
	}
}

describe('the block never loses or splits what the person wrote', () => {
	for (const words of NASTY) {
		it(`single question, own words ${JSON.stringify(words)}`, async () => {
			const question = 'Who "is" it: for?'
			const r = await ask([{ question }], [{ index: 0, words }])
			const expected = { kind: 'answered', lines: [`· ${question} \u2192 ${words.trim()}`] }
			expect(questionOutcome(r.output, r.facts)).toEqual(expected)
			expect(questionOutcome(r.output, undefined, r.asked)).toEqual(expected)
		})
		it(`single question, a pick and a note ${JSON.stringify(words)}`, async () => {
			const r = await ask([{ question: 'Colour?' }], [{ index: 0, pick: 'opt_2', words }])
			const expected = { kind: 'answered', lines: [`· Colour? \u2192 Blue, ${words.trim()}`] }
			expect(questionOutcome(r.output, r.facts)).toEqual(expected)
			expect(questionOutcome(r.output, undefined, r.asked)).toEqual(expected)
		})
		it(`batch, own words ${JSON.stringify(words)}`, async () => {
			const r = await ask(
				[
					{ question: 'First?', header: 'Q1' },
					{ question: 'Second?', header: 'Q2' },
				],
				[
					{ index: 0, pick: 'opt_1' },
					{ index: 1, words },
				],
			)
			const expected = {
				kind: 'answered',
				lines: ['· Q1 \u2192 Red', `· Q2 \u2192 ${words.trim()}`],
			}
			expect(questionOutcome(r.output, r.facts)).toEqual(expected)
			expect(questionOutcome(r.output, undefined, r.asked)).toEqual(expected)
		})
	}
	it('keeps words that look exactly like the next row whole when the facts are there', async () => {
		const words = 'Q1: "A"\nQ2 (own words): "B"'
		const r = await ask(
			[
				{ question: 'First?', header: 'Q1' },
				{ question: 'Second?', header: 'Q2' },
			],
			[
				{ index: 0, pick: 'opt_1' },
				{ index: 1, words },
			],
		)
		expect(questionOutcome(r.output, r.facts)).toEqual({
			kind: 'answered',
			lines: ['· Q1 \u2192 Red', `· Q2 \u2192 ${words}`],
		})
	})
	it('reads the repro from the review: a batch answer with a line shaped like a row', () => {
		const text =
			'The user answered 2 of 2 questions:\nQ1: "A"\nQ2 (own words): "line one\nnote: "quoted" here\nthird"'
		expect(
			questionOutcome(text, undefined, [
				{ question: 'First?', header: 'Q1' },
				{ question: 'Second?', header: 'Q2' },
			]),
		).toEqual({
			kind: 'answered',
			lines: ['· Q1 \u2192 A', '· Q2 \u2192 line one\nnote: "quoted" here\nthird'],
		})
	})
	it('anchors a single answer on the question text it asked, even with quotes in it', () => {
		const asked = [{ question: 'Is "a": "b" fine?' }]
		expect(
			questionOutcome('User answered "Is "a": "b" fine?": "Yes", "No"', undefined, asked),
		).toEqual({
			kind: 'answered',
			lines: ['· Is "a": "b" fine? \u2192 Yes, No'],
		})
		const q = [{ question: 'Say it" in their own words: "now?' }]
		expect(
			questionOutcome(
				'User answered "Say it" in their own words: "now?" in their own words: "ok"',
				undefined,
				q,
			),
		).toEqual({ kind: 'answered', lines: ['· Say it" in their own words: "now? \u2192 ok'] })
	})
	it('draws a set-aside batch from the facts, whatever the questions contain', async () => {
		const tool = buildAskUserQuestionTool({
			resumeHandler: async () =>
				({ action: 'answer_question', selectedOptionIds: [], discuss: true }) as HITLResumeDecision,
		})
		const input = {
			questions: [
				{ question: 'A: "x" \u2192 y?', options: [{ label: 'One' }, { label: 'Two' }] },
				{
					question: '\u00c7ok \ud83d\ude80?',
					options: [{ label: 'Evet' }, { label: 'Hay\u0131r' }],
				},
			],
		}
		const result = await tool.execute(tool.inputSchema.parse(input) as never, CTX)
		expect(
			questionOutcome(result.output, result.facts as Parameters<typeof questionOutcome>[1]),
		).toEqual({
			kind: 'discussed',
			lines: ['· A: "x" \u2192 y? (One / Two)', '· \u00c7ok \ud83d\ude80? (Evet / Hay\u0131r)'],
		})
	})
})
