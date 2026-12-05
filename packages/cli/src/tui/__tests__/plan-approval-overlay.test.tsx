import { Box } from 'ink'
import { render } from 'ink-testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PlanApprovalAnswer } from '../../plan/approval.js'
import { PlanApprovalOverlay } from '../PlanApprovalOverlay.js'
import { APPROVAL_SETTLE_MS } from '../consent-timing.js'
import { displayWidth } from '../markdown-wrap.js'

/**
 * The plan approval box: what it shows, which key answers what, and that a
 * key already in flight cannot approve a plan nobody has read.
 */

const PLAN = '# Plan: greet\n\n## Approach\n1. Add a hello line.\n\n## Verify\n- cat README.md'
const request = (bypassAvailable = false, autoAvailable = false) => ({
	plan: PLAN,
	autoAvailable,
	planPath: '/h/.namzu/projects/p/01a17d20-db3f-74be-8c86-9a9a0f7660a9/plans/plan.md',
	bypassAvailable,
})

const KEY = {
	enter: '\r',
	esc: '\x1b',
	down: '\x1b[B',
	up: '\x1b[A',
	shiftTab: '\x1b[Z',
	ctrlC: '\x03',
}

let clock = 0
const now = () => clock

function mount(opts: { bypass?: boolean; auto?: boolean; rows?: number } = {}) {
	clock = 1_000
	const answers: PlanApprovalAnswer[] = []
	const interrupts: number[] = []
	const harness = render(
		<PlanApprovalOverlay
			request={request(opts.bypass, opts.auto)}
			columns={100}
			rows={opts.rows ?? 40}
			now={now}
			onAnswer={(answer) => answers.push(answer)}
			onInterrupt={() => interrupts.push(1)}
		/>,
	)
	return { ...harness, answers, interrupts }
}
const settle = () => {
	clock += APPROVAL_SETTLE_MS + 1
}
// Ink reads stdin on a later tick; flush it before looking at what a key did.
const tick = () => new Promise((resolve) => setTimeout(resolve, 20))
async function press(h: ReturnType<typeof mount>, ...keys: string[]) {
	for (const key of keys) {
		h.stdin.write(key)
		await tick()
	}
}

afterEach(() => vi.restoreAllMocks())

describe('the plan approval box', () => {
	it.each([
		[80, 12],
		[80, 16],
		[40, 12],
		[100, 24],
	])('keeps the focused choice and keys visible at %ix%i', async (columns, rows) => {
		vi.useFakeTimers()
		clock = 1_000
		const answers: PlanApprovalAnswer[] = []
		const h = render(
			<Box width={columns} flexDirection="column">
				<PlanApprovalOverlay
					request={{ ...request(false, true), newSessionAvailable: true }}
					columns={columns}
					rows={rows}
					now={now}
					onAnswer={(answer) => answers.push(answer)}
				/>
			</Box>,
		)
		const send = async (key: string) => {
			h.stdin.write(key)
			await vi.advanceTimersByTimeAsync(70)
		}
		const expectVisible = (choice: number) => {
			const frame = h.lastFrame() ?? ''
			const lines = frame.split('\n')
			expect(lines.length).toBeLessThanOrEqual(rows - 3)
			for (const line of lines.filter((line) => line.startsWith('│'))) {
				expect(line.endsWith('│')).toBe(true)
				expect(displayWidth([{ text: line }])).toBe(columns)
			}
			expect(frame).toContain(`❯ ${choice}.`)
			expect(frame).toContain('enter confirm')
			expect(frame).toMatch(/╰─+╯\s*$/u)
		}
		try {
			if (rows === 12) {
				expect(h.lastFrame()).toContain('1-2/5')
				await send('\x1b[6~')
				expect(h.lastFrame()).toMatch(/rows 2-2\/\d+/u)
			}
			for (let choice = 1; choice <= 5; choice++) {
				expectVisible(choice)
				if (choice < 5) await send(KEY.down)
			}
			if (columns >= 80) expect(h.lastFrame()).toContain('Start a new session with this plan')
			await send(KEY.up)
			expectVisible(4)
			await send('İş 👋 計 '.repeat(20))
			expectVisible(4)
			expect(h.lastFrame()).toMatch(/İş 👋 計.*…/u)
			await send(KEY.down)
			settle()
			await send(KEY.enter)
			expect(h.lastFrame()).toMatch(/Permissions for the new session|New session permissions/u)
			expectVisible(1)
			await send(KEY.enter)
			expect(answers).toEqual([{ kind: 'new-session', mode: 'classify' }])
		} finally {
			h.unmount()
			vi.useRealTimers()
		}
	})

	it('shows the plan and the three rows in order, never the folder the plan is kept in', () => {
		const h = mount()
		const frame = h.lastFrame() ?? ''
		expect(frame).toContain('Plan ready for review')
		expect(frame).not.toContain('plans/plan.md')
		expect(frame).not.toContain('.namzu')
		expect(frame).toContain('Add a hello line.')
		expect(frame).toMatch(
			/1\. Yes, and auto-accept edits[\s\S]*2\. Yes, and ask before each edit[\s\S]*3\. No, keep planning/,
		)
		expect(frame).toContain('❯ 1.')
		h.unmount()
	})

	it('offers running without asking in place of the first row when the session may', () => {
		const frame = mount({ bypass: true }).lastFrame() ?? ''
		expect(frame).toContain('1. Yes, and run every tool without asking')
		expect(frame).not.toContain('auto-accept edits')
	})

	it('Enter on the first row approves with accept-edits, the second with prompt', async () => {
		const first = mount()
		settle()
		await press(first, KEY.enter)
		expect(first.answers).toEqual([{ kind: 'approve', mode: 'accept-edits' }])
		const second = mount()
		settle()
		await press(second, KEY.down, KEY.enter)
		expect(second.answers).toEqual([{ kind: 'approve', mode: 'prompt' }])
	})

	it('offers auto mode first when the session can enter it, and keeps the other rows', async () => {
		const h = mount({ auto: true })
		const frame = h.lastFrame() ?? ''
		expect(frame).toMatch(
			/1\. Yes, and use auto mode[\s\S]*2\. Yes, and auto-accept edits[\s\S]*3\. Yes, and ask before each edit[\s\S]*4\. No, keep planning/,
		)
		settle()
		await press(h, KEY.enter)
		expect(h.answers).toEqual([{ kind: 'approve', mode: 'classify' }])
		const second = mount({ auto: true })
		settle()
		await press(second, '2')
		expect(second.answers).toEqual([{ kind: 'approve', mode: 'accept-edits' }])
		const last = mount({ auto: true })
		settle()
		await press(last, ...'tighter'.split(''), KEY.enter)
		expect(last.answers).toEqual([{ kind: 'keep-planning', feedback: 'tighter' }])
		const bypass = mount({ auto: true, bypass: true })
		expect(bypass.lastFrame()).toMatch(
			/1\. Yes, and use auto mode[\s\S]*2\. Yes, and run every tool without asking/,
		)
	})

	it('shows the plan as formatted text, not as markdown source', () => {
		clock = 1_000
		const plan = [
			'# Plan',
			'',
			'## Why',
			'Budgets need a **monthly** limit in `budgets.csv`.',
			'',
			'| file | change |',
			'| --- | --- |',
			'| `src/a.ts` | add the loader |',
			'',
			'```ts',
			'const x = 1',
			'```',
		].join('\n')
		const h = render(
			<PlanApprovalOverlay
				request={{ ...request(), plan }}
				columns={100}
				rows={40}
				now={now}
				onAnswer={() => {}}
			/>,
		)
		const frame = h.lastFrame() ?? ''
		expect(frame).not.toMatch(/^.*│\s+#+ /m)
		expect(frame).not.toContain('**')
		expect(frame).not.toContain('`')
		expect(frame).not.toContain('| --- |')
		expect(frame).toContain('Why')
		expect(frame).toContain('monthly limit in budgets.csv')
		expect(frame).toContain('src/a.ts')
		expect(frame).toContain('const x = 1')
		h.unmount()
	})

	it('counts the pager in rows as drawn, so a wrapped table still fits from 17 rows', () => {
		clock = 1_000
		const table = [
			'| file | what changes | why |',
			'| --- | --- | --- |',
			...Array.from(
				{ length: 30 },
				(_, i) =>
					`| src/budgets/file-${i}.ts | add a loader that reads the monthly limits | row ${i} |`,
			),
		].join('\n')
		for (const [cols, screenRows] of [
			[100, 32],
			[80, 24],
			[60, 17],
		] as const) {
			const h = render(
				<PlanApprovalOverlay
					request={{ ...request(false, true), plan: `# Plan\n\n${table}` }}
					columns={cols}
					rows={screenRows}
					now={now}
					onAnswer={() => {}}
				/>,
			)
			const frame = h.lastFrame() ?? ''
			expect(frame.split('\n').length).toBeLessThanOrEqual(screenRows - 3)
			expect(frame).toContain('4. No, keep planning')
			expect(frame).toMatch(/rows 1-\d+\/\d+/)
			h.unmount()
		}
	})

	it('picks by digit, and a session that may bypass approves with bypass', async () => {
		const h = mount({ bypass: true })
		settle()
		await press(h, '1')
		expect(h.answers).toEqual([{ kind: 'approve', mode: 'bypass' }])
		const two = mount()
		settle()
		await press(two, '2')
		expect(two.answers).toEqual([{ kind: 'approve', mode: 'prompt' }])
	})

	it('ignores an approving key that arrives before the box has settled, but never a refusal', async () => {
		const h = mount()
		await press(h, KEY.enter, '1')
		expect(h.answers).toEqual([])
		await press(h, KEY.esc)
		expect(h.answers).toEqual([{ kind: 'keep-planning' }])
	})

	it('sends typed words back with "keep planning", and ignores Enter on an empty text row', async () => {
		const h = mount()
		settle()
		await press(h, '3')
		expect(h.lastFrame()).toContain('Tell namzu what to change')
		await press(h, KEY.enter)
		expect(h.answers).toEqual([])
		await press(h, ...'cover the migration'.split(''))
		expect(h.lastFrame()).toContain('3. No, keep planning: cover the migration')
		await press(h, KEY.enter)
		expect(h.answers).toEqual([{ kind: 'keep-planning', feedback: 'cover the migration' }])
	})

	it('starts the feedback when a letter is typed anywhere, and digits are text on that row', async () => {
		const h = mount()
		settle()
		await press(h, 'a', '2', 'b')
		expect(h.lastFrame()).toContain('keep planning: a2b')
		expect(h.answers).toEqual([])
	})

	it('Shift+Tab approves the first row with whatever was typed', async () => {
		const h = mount()
		settle()
		await press(h, ...'ship it'.split(''), KEY.shiftTab)
		expect(h.answers).toEqual([{ kind: 'approve', mode: 'accept-edits', feedback: 'ship it' }])
	})

	it('Esc keeps planning without words, and Ctrl+C stops the reply instead of answering', async () => {
		const h = mount()
		await press(h, KEY.ctrlC)
		expect(h.interrupts).toEqual([1])
		expect(h.answers).toEqual([])
		await press(h, KEY.esc)
		expect(h.answers).toEqual([{ kind: 'keep-planning' }])
	})

	it('pages a plan longer than the screen', async () => {
		const long = Array.from({ length: 80 }, (_, i) => `- line ${i + 1}`).join('\n')
		clock = 1_000
		const h = render(
			<PlanApprovalOverlay
				request={{ ...request(), plan: long }}
				columns={100}
				rows={24}
				now={now}
				onAnswer={() => {}}
			/>,
		)
		expect(h.lastFrame()).toContain('line 1')
		expect(h.lastFrame()).not.toContain('line 80')
		expect(h.lastFrame()).toContain('rows 1-8/80')
		h.stdin.write('\x1b[6~')
		await tick()
		expect(h.lastFrame()).not.toContain('- line 1\n')
		expect(h.lastFrame()).toContain('rows 9-16/80')
	})

	it.each([18, 20, 22, 24, 30, 40, 60])(
		'keeps the box, the question and every answer on a %i-row screen',
		(screenRows) => {
			const long = Array.from(
				{ length: 80 },
				(_, i) => `- line ${i + 1} ${'word '.repeat(i % 3 === 0 ? 30 : 2)}`,
			).join('\n')
			clock = 1_000
			for (const planPath of [request().planPath, '/work/notes/my-plan.md']) {
				const h = render(
					<PlanApprovalOverlay
						request={{ ...request(), plan: long, planPath }}
						columns={100}
						rows={screenRows}
						now={now}
						onAnswer={() => {}}
					/>,
				)
				const frame = h.lastFrame() ?? ''
				// The conversation keeps its waiting line and a blank row above the box.
				expect(frame.split('\n').length).toBeLessThanOrEqual(screenRows - 3)
				expect(frame).toContain('Do you want to start on this plan?')
				expect(frame).toContain('1. Yes, and auto-accept edits')
				expect(frame).toContain('3. No, keep planning')
				expect(frame).toContain('ctrl+c stop')
				h.unmount()
			}
		},
	)
})
