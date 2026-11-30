import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { focusOrder } from '../model.js'
import { clip, detailColumn, lineText, renderAgentsScreen, rowKey } from '../render.js'
import { MOCK_COLOURS, MOCK_FOCUS_BACKGROUND, hexNumber, screenOf } from './support/ansi.js'
import { sampleInput, sampleModel } from './support/sample.js'

const fixture = (name: string): string[] =>
	readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
		.replace(/\n$/u, '')
		.split('\n')

const SIZES = [
	{ columns: 150, rows: 30, file: 'agents-screen-150.txt' },
	{ columns: 80, rows: 31, file: 'agents-screen-80.txt' },
] as const

describe('the rows match the design mock', () => {
	for (const { columns, rows, file } of SIZES) {
		it(`at ${columns} columns, as plain text`, () => {
			const lines = renderAgentsScreen(sampleInput(columns, rows)).map(lineText)
			expect(lines).toEqual(fixture(file).map((l) => l.trimEnd()))
		})

		it(`at ${columns} columns, on a headless terminal`, async () => {
			const lines = renderAgentsScreen(sampleInput(columns, rows))
			const screen = await screenOf(lines, columns, rows)
			expect(screen.text.map((l) => l.trimEnd())).toEqual(fixture(file).map((l) => l.trimEnd()))
			// The focus row is tinted across its whole width and carries the pointer in the suggestion colour.
			const focused = screen.text.findIndex((l) => l.startsWith('❯ ') && l.includes('writer'))
			expect(focused).toBeGreaterThan(0)
			for (const x of [0, 10, columns - 1])
				expect(screen.bg(x, focused)).toBe(hexNumber(MOCK_FOCUS_BACKGROUND))
			expect(screen.fg(0, focused)).toBe(hexNumber(MOCK_COLOURS.suggestion))
			// Colours by role: the needs-you word in warning, the failed word in error.
			const needs = screen.text.findIndex((l) => l.includes('Needs you ·'))
			expect(screen.fg(screen.text[needs]?.indexOf('Needs you') ?? 0, needs)).toBe(
				hexNumber(MOCK_COLOURS.warning),
			)
			const failed = screen.text.findIndex((l) => l.includes('Failed ·'))
			expect(screen.fg(screen.text[failed]?.indexOf('Failed') ?? 0, failed)).toBe(
				hexNumber(MOCK_COLOURS.error),
			)
			const done = screen.text.findIndex((l) => l.includes('Finished ·'))
			expect(screen.fg(screen.text[done]?.indexOf('Finished') ?? 0, done)).toBe(
				hexNumber(MOCK_COLOURS.success),
			)
			screen.dispose()
		})
	}
})

describe('layout audit', () => {
	const audit = (columns: number, rows: number, focus?: string) => {
		const lines = renderAgentsScreen({ ...sampleInput(columns, rows), ...(focus ? { focus } : {}) })
		const text = lines.map(lineText)
		expect(lines).toHaveLength(rows)
		return text
	}

	it('never draws a line wider than the screen, at any width', async () => {
		const { default: stringWidth } = await import('string-width')
		for (let columns = 20; columns <= 200; columns += 3) {
			for (const line of audit(columns, 30)) expect(stringWidth(line)).toBeLessThanOrEqual(columns)
		}
	})

	it('aligns the detail column and right-aligns every age two columns from the edge', async () => {
		const { default: stringWidth } = await import('string-width')
		for (const columns of [60, 80, 100, 120, 150, 200]) {
			const col = detailColumn(columns)
			const text = audit(columns, 30)
			const list = text.slice(4, -4).filter((l) => /\s\d+[smhd]$/u.test(l))
			expect(list.length).toBeGreaterThan(8)
			for (const line of list) {
				expect(stringWidth(line)).toBe(columns - 2)
				// The name never reaches the detail column.
				expect(line.slice(0, col - 1).endsWith(' ') || stringWidth(line.slice(0, col)) <= col).toBe(
					true,
				)
				expect(line[col - 1]).toBe(' ')
			}
		}
	})

	it('keeps the bottom block on the last four rows and the header on the first three', () => {
		for (const [columns, rows] of [
			[150, 30],
			[80, 31],
			[80, 12],
			[60, 40],
		] as const) {
			const text = audit(columns, rows)
			expect(text[rows - 4]).toBe('─'.repeat(columns))
			expect(text[rows - 3]).toContain('describe a task for a new session in api')
			expect(text[rows - 2]).toBe('─'.repeat(columns))
			expect(text[rows - 1]?.startsWith('  ')).toBe(true)
			expect(text[0]).toContain('Namzu v61.0.0')
			expect(text[2]).toContain('1 needs you')
		}
	})

	it('scrolls the list so the focused row stays visible when the list is taller than the room', () => {
		const targets = focusOrder(sampleModel()).map(rowKey)
		for (const key of targets) {
			const text = renderAgentsScreen({ ...sampleInput(80, 14), focus: key }).map(lineText)
			expect(text.filter((l) => l.startsWith('❯ ') && !l.includes('describe')).length).toBe(1)
		}
	})

	it('truncates a long name and detail with an ellipsis instead of overlapping', () => {
		const text = audit(80, 31)
		expect(text.some((l) => l.includes('fix flaky retry …'))).toBe(true)
		expect(clip('abcdef', 4)).toBe('abc…')
		expect(clip('abc', 4)).toBe('abc')
		expect(clip('abc', 0)).toBe('')
	})

	it('reads an empty screen: nothing running, no sessions', () => {
		const empty = renderAgentsScreen({
			...sampleInput(100, 14),
			model: {
				workspaces: [],
				workspaceCount: 0,
				counts: { needsYou: 0, working: 0, finished: 0, failed: 0 },
				sessions: 0,
				agents: 0,
			},
			focus: undefined,
			banner: false,
		}).map(lineText)
		expect(empty[2]).toContain('nothing running')
		expect(empty[4]).toContain('No sessions yet')
	})
})

describe('the hint row follows the focused row', () => {
	const hint = (focus: string, columns = 150, boxText?: string) =>
		(renderAgentsScreen({
			...sampleInput(columns, 30),
			focus,
			...(boxText !== undefined ? { boxText } : {}),
		}).at(-1) as ReturnType<typeof renderAgentsScreen>[number]) &&
		lineText(
			renderAgentsScreen({
				...sampleInput(columns, 30),
				focus,
				...(boxText !== undefined ? { boxText } : {}),
			}).at(-1) as never,
		)

	it('names the keys of a workspace, a session, an agent, a task and the box', () => {
		expect(hint('w:w-api')).toBe('  enter to collapse · ctrl+s to group · ? for shortcuts')
		expect(hint('s:billing')).toBe(
			'  enter to open · space to reply · ctrl+x to stop · ctrl+e to fold · ctrl+t to pin · ctrl+s to group · ctrl+f to find · ? for shortcuts',
		)
		expect(hint('s:nav')).toBe(
			'  enter to resume · space to reply · ctrl+x to stop · ctrl+t to pin · ctrl+s to group · ctrl+f to find · ? for shortcuts',
		)
		expect(hint('n:billing:a1')).toContain('← to session')
		expect(hint('n:billing:j1')).toBe(
			'  enter to view · ctrl+x to stop · ← to session · ? for shortcuts',
		)
		expect(hint('box', 150, 'fix it')).toBe(
			'  enter to create · esc×2 to clear · ctrl+f to find · ? for shortcuts',
		)
		expect(hint('box')).toContain('↑ to go to the list')
	})

	it('shortens the hints below 100 columns', () => {
		expect(hint('n:billing:a3', 80)).toBe(
			'  enter view · space reply · ctrl+x stop · ← session · ? help',
		)
		expect(hint('s:nav', 80)).toBe('  enter resume · space reply · ctrl+x stop · ? help')
	})
})

describe('animation and banner', () => {
	it('cycles the working mark through the spinner frames', () => {
		const marks = [0, 1, 2, 3].map((frame) => {
			const text = renderAgentsScreen({ ...sampleInput(150, 30), frame }).map(lineText)
			return text.find((l) => l.includes('scout-api'))?.[11]
		})
		expect(marks).toEqual(['✻', '✽', '✢', '✻'])
	})

	it('drops the banner when the person did not come from a session', () => {
		const text = renderAgentsScreen({ ...sampleInput(150, 30), banner: false }).map(lineText)
		expect(text.some((l) => l.includes('Your conversation'))).toBe(false)
		expect(text[3]).toBe('')
		expect(text[4]).toContain('api')
	})
})

describe('a workspace header with a long folder', () => {
	it('cuts the folder at its start and keeps the branch and the marks', () => {
		const model = sampleModel()
		const long = '~/aaaa/bbbb/cccc/dddd/eeee/ffff/gggg/hhhh/iiii/jjjj/kkkk/llll/mmmm/nnnn/site'
		const input = sampleInput(100, 30)
		const first = model.workspaces.map((g) =>
			g.name === 'api' ? { ...g, path: long, ahead: 2, behind: 1 } : g,
		)
		const lines = renderAgentsScreen({ ...input, model: { ...model, workspaces: first } }).map(
			lineText,
		)
		const header = lines.find((l) => /^\s*api\s/u.test(l)) as string
		expect(header).toContain('main ↑2 ↓1')
		expect(header).toContain('…')
		expect(header).toContain('/site')
		for (const l of lines) expect(clip(l, 100)).toBe(l)
	})

	it('draws a workspace with no sessions as a header of its own', () => {
		const model = sampleModel()
		const empty = { ...model.workspaces[0], id: 'w-empty', name: 'empty', sessions: [], agents: 0 }
		const lines = renderAgentsScreen({
			...sampleInput(100, 30),
			model: { ...model, workspaces: [...model.workspaces, empty as never] },
		}).map(lineText)
		expect(lines.some((l) => l.includes('empty') && l.includes('0 sessions'))).toBe(true)
	})
})

describe('only the visible window is drawn', () => {
	it('keeps the focused row on screen in a long list and matches a one-row-at-a-time scroll', () => {
		const model = sampleModel()
		const base = model.workspaces[0]?.sessions[0]
		if (!base) throw new Error('sample has no session')
		const many = Array.from({ length: 300 }, (_, i) => ({
			...base,
			key: `x${i}`,
			name: `job ${i}`,
		}))
		const big = {
			...model,
			workspaces: [{ ...(model.workspaces[0] as never as object), sessions: many }] as never,
		}
		const input = { ...sampleInput(100, 14), model: big as never }
		const last = rowKey({
			kind: 'session',
			session: many[299],
			workspace: big.workspaces[0],
		} as never)
		const lines = renderAgentsScreen({ ...input, focus: last }).map(lineText)
		expect(lines).toHaveLength(14)
		expect(lines.some((l) => l.startsWith('❯ ') && l.includes('job 299'))).toBe(true)
		expect(lines.some((l) => l.includes('job 0 '))).toBe(false)
	})
})
