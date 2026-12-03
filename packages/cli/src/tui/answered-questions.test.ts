import { describe, expect, it } from 'vitest'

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
