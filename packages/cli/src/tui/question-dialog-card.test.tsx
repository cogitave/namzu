/**
 * The card for several questions: what it shows, what its keys do, and what
 * it hands back. Each step awaits the rendered frame, never a wall clock.
 */

import { render } from 'ink-testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { QuestionDialog } from './QuestionDialog.js'
import type { QuestionAnswer, UserQuestion } from './agent.js'

const DOWN = '\u001b[B'
const RIGHT = '\u001b[C'
const LEFT = '\u001b[D'
const ENTER = '\r'
const ESC = '\u001b'
const CTRL_C = '\u0003'

const opts = (...labels: string[]) =>
	labels.map((label, i) => ({ id: `opt_${i + 1}`, label, description: `about ${label}` }))

const question: UserQuestion = {
	questionId: 'toolu_1',
	question: 'Who is it for?',
	header: 'Audience',
	options: opts('Board', 'Engineers'),
	multiSelect: false,
	allowFreeText: true,
	questions: [
		{
			id: 'toolu_1#0',
			question: 'Who is it for?',
			header: 'Audience',
			options: opts('Board', 'Engineers'),
			multiSelect: false,
			allowFreeText: true,
		},
		{
			id: 'toolu_1#1',
			question: 'Which environments?',
			header: 'Environment',
			options: [
				{ id: 'opt_1', label: 'Staging' },
				{ id: 'opt_2', label: 'Production', preview: 'live traffic\nreal money' },
				{ id: 'opt_3', label: 'Canary' },
			],
			multiSelect: true,
			allowFreeText: false,
		},
		{
			id: 'toolu_1#2',
			question: 'What is it for?',
			header: 'Purpose',
			options: opts('Report', 'Audit'),
			multiSelect: false,
			allowFreeText: true,
		},
	],
}

const mounted: Array<{ unmount: () => void }> = []
afterEach(() => {
	for (const m of mounted.splice(0)) m.unmount()
})

function open(asked: UserQuestion = question, columns = 100) {
	const answers: Array<{ answer: QuestionAnswer }> = []
	const harness = render(
		<QuestionDialog
			question={asked}
			columns={columns}
			onAnswer={(answer) => answers.push({ answer })}
		/>,
	)
	mounted.push(harness)
	/** Write a key, then wait until the frame has been redrawn for it. */
	const press = async (key: string, shows?: string) => {
		harness.stdin.write(key)
		if (shows) await vi.waitFor(() => expect(harness.lastFrame()).toContain(shows))
		else await new Promise((resolve) => setImmediate(resolve))
	}
	return { harness, answers, press, frame: () => harness.lastFrame() ?? '' }
}

describe('a card with three questions', () => {
	it('shows a tab for each question and the first question', async () => {
		const { frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))
		for (const label of ['Audience', 'Environment', 'Purpose', 'Submit']) {
			expect(frame()).toContain(label)
		}
		expect(frame()).toContain('Other…')
		expect(frame()).toContain('esc cancel')
	})

	it('answers a batch: a single choice, a multi-select and an "other" text, then reviews', async () => {
		const { answers, press, frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))

		// 1. A single choice moves on by itself.
		await press(DOWN)
		await press(ENTER, 'Which environments?')
		expect(frame()).toContain('☒ Audience')

		// 2. A multi-select toggles, previews the focused option, and moves on from its last row.
		await press(' ', '[x] Staging')
		await press(DOWN, 'live traffic')
		await press(' ', '[x] Production')
		await press(DOWN)
		await press(DOWN)
		await press(ENTER, 'What is it for?')

		// 3. "Other…" is typed in place.
		await press(DOWN)
		await press(DOWN)
		await press(ENTER)
		for (const ch of 'monthly cost report') await press(ch)
		await press(ENTER, 'Review your answers')

		expect(frame()).toContain('Engineers')
		expect(frame()).toContain('Staging, Production')
		expect(frame()).toContain('monthly cost report')
		expect(frame()).not.toContain('You have not answered all questions')
		expect(answers).toEqual([])

		await press(ENTER)
		expect(answers).toHaveLength(1)
		expect(answers[0]?.answer).toEqual({
			kind: 'answer',
			selectedOptionIds: [],
			answers: [
				{ questionId: 'toolu_1#0', selectedOptionIds: ['opt_2'] },
				{ questionId: 'toolu_1#1', selectedOptionIds: ['opt_1', 'opt_2'] },
				{ questionId: 'toolu_1#2', selectedOptionIds: [], freeText: 'monthly cost report' },
			],
		})
	})

	it('warns on the review tab when a question was left alone, and submits what was answered', async () => {
		const { answers, press, frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))
		await press(ENTER, 'Which environments?')
		await press(RIGHT, 'What is it for?')
		await press(RIGHT, 'Review your answers')
		expect(frame()).toContain('You have not answered all questions')
		await press(ENTER)
		expect(answers[0]?.answer).toEqual({
			kind: 'answer',
			selectedOptionIds: [],
			answers: [{ questionId: 'toolu_1#0', selectedOptionIds: ['opt_1'] }],
		})
	})

	it('moves back with the left arrow and keeps what was chosen', async () => {
		const { press, frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))
		await press(ENTER, 'Which environments?')
		await press(LEFT, 'Who is it for?')
		expect(frame()).toContain('☒ Audience')
	})

	it('cancel on the review tab and Esc skip the whole batch', async () => {
		const first = open()
		await vi.waitFor(() => expect(first.frame()).toContain('Who is it for?'))
		await first.press(ENTER, 'Which environments?')
		await first.press(RIGHT)
		await first.press(RIGHT, 'Review your answers')
		await first.press(DOWN)
		await first.press(ENTER)
		expect(first.answers.map((a) => a.answer)).toEqual([{ kind: 'skip' }])

		const second = open()
		await vi.waitFor(() => expect(second.frame()).toContain('Who is it for?'))
		await second.press(ENTER, 'Which environments?')
		await second.press(ESC)
		await vi.waitFor(() => expect(second.answers).toHaveLength(1))
		expect(second.answers[0]?.answer).toEqual({ kind: 'skip' })
	})

	it('treats Ctrl+C as stopping the turn', async () => {
		const { answers, press, frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))
		await press(CTRL_C)
		await vi.waitFor(() => expect(answers).toHaveLength(1))
		expect(answers[0]?.answer).toEqual({ kind: 'abort' })
	})

	it('leaves the typed text out when Esc backs out of "Other…"', async () => {
		const { press, frame } = open()
		await vi.waitFor(() => expect(frame()).toContain('Who is it for?'))
		await press(DOWN)
		await press(DOWN)
		await press(ENTER)
		await press('x', '3. x')
		await press(ESC, 'Other…')
		expect(frame()).toContain('☐ Audience')
	})
})

const lone: UserQuestion = {
	questionId: 'toolu_9',
	question: 'Which database?',
	options: opts('Postgres', 'SQLite', 'MongoDB'),
	multiSelect: false,
	allowFreeText: true,
	discussable: true,
}

const WORDS = Array.from({ length: 32 }, (_, i) => `w${String(i + 1).padStart(2, '0')}`).join(' ')

async function typeOther(h: ReturnType<typeof open>, text: string, rowsDown = 3): Promise<void> {
	await vi.waitFor(() => expect(h.frame()).toContain('Which database?'))
	for (let i = 0; i < rowsDown; i += 1) await h.press(DOWN)
	await h.press(ENTER)
	// One write for the whole text, as a paste arrives.
	await h.press(text, text.slice(-3))
}

describe('the Other row of a lone question', () => {
	for (const columns of [40, 60, 100, 160]) {
		it(`wraps ${WORDS.length} typed characters whole at ${columns} columns`, async () => {
			const h = open(lone, columns)
			await typeOther(h, WORDS)
			const rows = h.frame().split('\n')
			const inner = rows
				.map((row) => row.replace(/^[│┌└]\s?/, '').replace(/\s*[│┐┘]$/, ''))
				.join('\n')
			// Every word is on screen, and none is cut off or replaced by an ellipsis.
			for (const word of WORDS.split(' ')) expect(inner).toContain(word)
			expect(inner).not.toContain('…▌')
			for (const row of inner.split('\n').filter((r) => !r.includes('─')))
				expect(row.trimEnd().length).toBeLessThanOrEqual(columns)
			// A long text takes more than one row, and the second sits under the first's text.
			if (columns <= 100) {
				const first = rows.findIndex((row) => row.includes('w01'))
				expect(rows[first + 1]).toMatch(/^│\s{4,}\S/)
			}
		})
	}

	it('moves the cursor with the arrows and inserts where it stands', async () => {
		const h = open(lone, 100)
		await typeOther(h, 'abcdef')
		for (let i = 0; i < 3; i += 1) await h.press(LEFT)
		await h.press('X', 'abcXdef')
		await h.press('\u007f', 'abcdef')
		expect(h.frame()).not.toContain('abcXdef')
	})

	it('hands back the whole typed text, however long', async () => {
		const h = open(lone, 40)
		await typeOther(h, WORDS)
		await h.press(ENTER)
		await vi.waitFor(() => expect(h.answers).toHaveLength(1))
		expect(h.answers[0]?.answer).toEqual({
			kind: 'answer',
			selectedOptionIds: [],
			freeText: WORDS,
		})
	})

	it('offers Chat about this, which answers nothing and asks to talk it over', async () => {
		const h = open(lone, 100)
		await vi.waitFor(() => expect(h.frame()).toContain('Chat about this'))
		await h.press(DOWN)
		await h.press(DOWN)
		await h.press(DOWN)
		await h.press(DOWN)
		await h.press(ENTER)
		await vi.waitFor(() => expect(h.answers).toHaveLength(1))
		expect(h.answers[0]?.answer).toEqual({ kind: 'discuss' })
	})

	for (const columns of [40, 60, 100, 160]) {
		it(`draws the rule above Chat about this as wide as the card at ${columns} columns`, async () => {
			const h = open(lone, columns)
			await vi.waitFor(() => expect(h.frame()).toContain('Chat about this'))
			const rule = h
				.frame()
				.split('\n')
				.find((row) => row.startsWith('│') && row.includes('─'))
			// The card is as wide as the screen up to 100 columns, less its border and padding.
			expect(rule?.replace(/[│\s]/g, '').length).toBe(Math.min(columns, 100) - 4)
		})
	}

	it('does not offer Chat about this to a multiple choice or a host screen', async () => {
		const multi = open({ ...lone, multiSelect: true }, 100)
		await vi.waitFor(() => expect(multi.frame()).toContain('Which database?'))
		expect(multi.frame()).not.toContain('Chat about this')
		const host = open({ ...lone, discussable: undefined }, 100)
		await vi.waitFor(() => expect(host.frame()).toContain('Which database?'))
		expect(host.frame()).not.toContain('Chat about this')
	})
})
