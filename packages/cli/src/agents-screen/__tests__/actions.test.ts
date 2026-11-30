import { describe, expect, it } from 'vitest'
import { buildAgentsModel } from '../model.js'
import { layoutAgentsScreen, lineText, renderAgentsScreen } from '../render.js'
import {
	createScreenState,
	newSessionWorkspace,
	screenKey,
	screenPaste,
	stopQuestion,
} from '../screen.js'
import { NOW, sampleInput, sampleModel } from './support/sample.js'

const key = (char: string) => ({ kind: 'char' as const, char })
const CTRL_X = '\x18'

describe('a paste onto the screen', () => {
	it('goes into the open reply panel as one line, never as Enter or Esc', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		screenKey(state, model, key(' '))
		screenPaste(state, 'line one\nline two \x1b[31m sk\r\nend')
		expect(state.reply?.text).toBe('line one line two [31m sk end')
		expect(state.boxText).toBe('')
		expect(state.reply).toBeDefined()
	})

	it('goes into the box when no panel is open', () => {
		const state = createScreenState('s:billing')
		screenPaste(state, 'a\nb')
		expect(state.boxText).toBe('a b')
		expect(state.focus).toBe('box')
	})
})

describe('the reply panel on an ended agent', () => {
	it('does not open, and says why', () => {
		const state = createScreenState('n:billing:a2')
		expect(screenKey(state, sampleModel(), key(' '))).toEqual({
			kind: 'note',
			text: 'scout-web has already ended',
		})
		expect(state.reply).toBeUndefined()
	})
})

describe('the stop question over a waiting session', () => {
	it('says the question is dismissed', () => {
		expect(stopQuestion('x', true)).toContain('Dismiss the question')
	})
})

describe('the reply panel keys', () => {
	it('opens on space over a session or an agent, not over a task, the box or a workspace', () => {
		const model = sampleModel()
		const open = (focus: string) => {
			const state = createScreenState(focus)
			screenKey(state, model, key(' '))
			return state
		}
		expect(open('s:billing').reply).toEqual({ key: 's:billing', text: '', options: 0 })
		expect(open('n:billing:a3').reply?.key).toBe('n:billing:a3')
		expect(open('n:billing:j1').reply).toBeUndefined()
		expect(open('w:w-api').reply).toBeUndefined()
		// A space in the box is text.
		const box = createScreenState('box')
		screenKey(box, model, key(' '))
		expect(box.reply).toBeUndefined()
		expect(box.boxText).toBe(' ')
	})

	it('types, sends on enter to the session or the agent, and closes', () => {
		const model = sampleModel()
		const state = createScreenState('n:billing:a3')
		screenKey(state, model, key(' '))
		for (const c of 'ok') screenKey(state, model, key(c))
		expect(state.reply?.text).toBe('ok')
		screenKey(state, model, { kind: 'backspace' })
		screenKey(state, model, key('k'))
		expect(screenKey(state, model, { kind: 'enter' })).toEqual({
			kind: 'reply',
			session: 'billing',
			node: 'a3',
			text: 'ok',
		})
		expect(state.reply).toBeUndefined()
		const session = createScreenState('s:billing')
		screenKey(session, model, key(' '))
		screenKey(session, model, key('x'))
		expect(screenKey(session, model, { kind: 'enter' })).toEqual({
			kind: 'reply',
			session: 'billing',
			text: 'x',
		})
	})

	it('answers a numbered question with a digit only while the line is empty and the answer exists', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		screenKey(state, model, key(' '))
		if (state.reply) state.reply.options = 3
		expect(screenKey(state, model, key('4'))).toEqual({ kind: 'none' })
		expect(state.reply?.text).toBe('4')
		state.reply!.text = ''
		expect(screenKey(state, model, key('2'))).toEqual({
			kind: 'answer',
			session: 'billing',
			digit: 2,
		})
		expect(state.reply).toBeUndefined()
	})

	it('closes on space over an empty line and on escape, and the right arrow opens the session', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		screenKey(state, model, key(' '))
		screenKey(state, model, key(' '))
		expect(state.reply).toBeUndefined()
		screenKey(state, model, key(' '))
		screenKey(state, model, key('a'))
		screenKey(state, model, { kind: 'escape' })
		expect(state.reply).toBeUndefined()
		screenKey(state, model, key(' '))
		expect(screenKey(state, model, { kind: 'right' })).toEqual({ kind: 'open', session: 'billing' })
	})

	it('drops the panel when its row has gone away', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		screenKey(state, model, key(' '))
		const smaller = buildAgentsModel([], [])
		screenKey(state, smaller, key('a'))
		expect(state.reply).toBeUndefined()
	})
})

describe('stopping', () => {
	it('asks on a session and stops on the second press; a tree row stops at once', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		expect(screenKey(state, model, key(CTRL_X))).toEqual({ kind: 'none' })
		expect(state.stopArmed).toBe('s:billing')
		expect(screenKey(state, model, key(CTRL_X))).toEqual({ kind: 'stop', session: 'billing' })
		const node = createScreenState('n:billing:a1')
		expect(screenKey(node, model, key(CTRL_X))).toEqual({
			kind: 'stop',
			session: 'billing',
			node: 'a1',
		})
	})

	it('forgets the question on any other key, and escape keeps the session going', () => {
		const model = sampleModel()
		const state = createScreenState('s:billing')
		screenKey(state, model, key(CTRL_X))
		screenKey(state, model, { kind: 'escape' })
		expect(state.stopArmed).toBeUndefined()
		screenKey(state, model, key(CTRL_X))
		screenKey(state, model, { kind: 'down' })
		expect(screenKey(state, model, key(CTRL_X))).not.toEqual({ kind: 'stop', session: 'billing' })
		expect(stopQuestion('x')).toContain('ctrl+x again')
	})

	it('does nothing on a workspace header', () => {
		const state = createScreenState('w:w-api')
		expect(screenKey(state, sampleModel(), key(CTRL_X))).toEqual({ kind: 'none' })
		expect(state.stopArmed).toBeUndefined()
	})
})

describe('pin, group and find', () => {
	it('pins the session under the cursor, also from one of its rows', () => {
		const model = sampleModel()
		expect(screenKey(createScreenState('s:flaky'), model, key('\x14'))).toEqual({
			kind: 'pin',
			session: 'flaky',
		})
		expect(screenKey(createScreenState('n:billing:a1'), model, key('\x14'))).toEqual({
			kind: 'pin',
			session: 'billing',
		})
		expect(screenKey(createScreenState('box'), model, key('\x14'))).toEqual({ kind: 'none' })
	})

	it('switches the grouping and says the host has something to remember', () => {
		const state = createScreenState('s:billing')
		expect(screenKey(state, sampleModel(), key('\x13'))).toEqual({ kind: 'remember' })
		expect(state.grouping).toBe('state')
		screenKey(state, sampleModel(), key('\x13'))
		expect(state.grouping).toBe('workspace')
	})

	it('steps through the rows that hold the box text, wrapping, and goes to the box with no text', () => {
		const model = sampleModel()
		const state = createScreenState('box')
		state.boxText = 'scout'
		screenKey(state, model, key('\x06'))
		expect(state.focus).toBe('n:billing:a1')
		screenKey(state, model, key('\x06'))
		expect(state.focus).toBe('n:billing:a2')
		screenKey(state, model, key('\x06'))
		expect(state.focus).toBe('n:billing:a1')
		const empty = createScreenState('s:billing')
		screenKey(empty, model, key('\x06'))
		expect(empty.focus).toBe('box')
	})
})

describe('grouping in the model', () => {
	const workspaces = [
		{ id: 'w1', name: 'api', path: '~/api' },
		{ id: 'w2', name: 'web', path: '~/web' },
	]
	const sessions = [
		{ key: 'a', workspaceId: 'w1', name: 'one', state: 'working' as const, since: NOW },
		{ key: 'b', workspaceId: 'w2', name: 'two', state: 'needs-you' as const, since: NOW },
		{ key: 'c', workspaceId: 'w2', name: 'three', state: 'finished' as const, since: NOW },
		{ key: 'd', workspaceId: 'w1', name: 'four', state: 'idle' as const, since: NOW, pinned: true },
	]

	it('puts pinned sessions first in a Pinned group, out of their workspace', () => {
		const model = buildAgentsModel(workspaces, sessions)
		expect(model.workspaces.map((g) => g.name)).toEqual(['Pinned', 'web', 'api'])
		expect(model.workspaces[0]?.sessions.map((s) => s.key)).toEqual(['d'])
		expect(model.workspaces.find((g) => g.name === 'api')?.sessions.map((s) => s.key)).toEqual([
			'a',
		])
		expect(model.workspaceCount).toBe(2)
		expect(model.sessions).toBe(4)
	})

	it('groups by state into Needs input, Working and Completed, with the workspace kept on each row', () => {
		const model = buildAgentsModel(workspaces, sessions, { grouping: 'state' })
		expect(model.workspaces.map((g) => [g.name, g.sessions.map((s) => s.key)])).toEqual([
			['Pinned', ['d']],
			['Needs input', ['b']],
			['Working', ['a']],
			['Completed', ['c']],
		])
		expect(model.workspaces[1]?.sessions[0]?.workspaceName).toBe('web')
		expect(model.workspaceCount).toBe(2)
	})

	it('a new session goes to the workspace of the focused row, not to a band', () => {
		const model = buildAgentsModel(workspaces, sessions, { grouping: 'state' })
		const state = createScreenState('s:b')
		screenKey(state, model, key('\x0e'))
		screenKey(state, model, { kind: 'up' })
		expect(newSessionWorkspace(state, model)).toBe('w2')
		// A band header belongs to no workspace: standing on it leaves the last one in place.
		const header = createScreenState('w:group:working')
		header.workspace = 'w2'
		screenKey(header, model, { kind: 'up' })
		screenKey(header, model, { kind: 'down' })
		expect(newSessionWorkspace(header, model)).toBe('w2')
	})

	it('shows an interrupted session as stopped but keeps its live agents on its mark', () => {
		const model = buildAgentsModel(workspaces, [
			{ key: 'a', workspaceId: 'w1', name: 'one', state: 'working', interrupted: true, since: NOW },
			{
				key: 'b',
				workspaceId: 'w1',
				name: 'two',
				state: 'working',
				interrupted: true,
				since: NOW,
				nodes: [{ id: 'a1', kind: 'agent', state: 'working', name: 'x', since: NOW }],
			},
		])
		const rows = model.workspaces[0]?.sessions ?? []
		expect(rows.find((s) => s.key === 'a')?.shown).toBe('stopped')
		expect(rows.find((s) => s.key === 'b')?.shown).toBe('working')
	})
})

describe('the reply panel drawn', () => {
	const panel = {
		title: 'migrate billing',
		state: 'needs-you' as const,
		lines: ['Run migration 0042 on staging?'],
		options: ['Yes, once', 'Yes, always', 'No'],
		text: '',
	}
	const draw = (columns: number, rows: number, extra = {}) =>
		layoutAgentsScreen({ ...sampleInput(columns, rows), focus: 's:billing', panel, ...extra })

	it('is a rounded box under the list with the question, numbered answers and the reply line, and its own footer', () => {
		const layout = draw(150, 30)
		const text = layout.lines.map(lineText)
		const top = text.findIndex((l) => l.startsWith('  ╭─ migrate billing · Needs you'))
		expect(top).toBeGreaterThan(0)
		expect(text[top + 1]).toContain('│ Run migration 0042 on staging?')
		expect(text[top + 2]).toMatch(/│ 1 +Yes, once/u)
		expect(text[top + 4]).toMatch(/│ 3 +No/u)
		expect(text[top + 5]).toMatch(/│ ❯ reply/u)
		expect(text[top + 6]).toMatch(/^ {2}╰─+╯$/u)
		expect(text.at(-1)).toBe('  enter send · space close · ctrl+x stop')
		expect(layout.cursor).toEqual({ x: 6, y: top + 5 })
		expect(layout.lines).toHaveLength(30)
	})

	it('names an agent in the placeholder and shows what is typed with the cursor after it', () => {
		const layout = draw(80, 30, { panel: { ...panel, agent: 'writer', text: 'hello' } })
		const text = layout.lines.map(lineText)
		const at = text.findIndex((l) => l.includes('❯ hello'))
		expect(at).toBeGreaterThan(0)
		expect(layout.cursor).toEqual({ x: 2 + 4 + 5, y: at })
		const empty = draw(80, 30, { panel: { ...panel, agent: 'writer' } }).lines.map(lineText)
		expect(empty.some((l) => l.includes('❯ reply to writer'))).toBe(true)
	})

	it('never draws a line wider than the screen and keeps the focused row visible at 80 and at 100 columns, tall or short', () => {
		for (const columns of [60, 80, 100, 150]) {
			for (const rows of [16, 24, 40]) {
				const layout = draw(columns, rows)
				expect(layout.lines).toHaveLength(rows)
				for (const line of layout.lines.map(lineText)) {
					expect([...line].length).toBeLessThanOrEqual(columns)
				}
				expect(layout.lines.some((l) => l.focus)).toBe(true)
			}
		}
	})

	it('shows a long reply by its end', () => {
		const layout = draw(80, 30, { panel: { ...panel, text: 'x'.repeat(200) } })
		const row = layout.lines.map(lineText).find((l) => l.includes('❯ …xxx')) as string
		expect([...row].length).toBeLessThanOrEqual(80)
		expect(row.endsWith('│')).toBe(true)
	})
})

describe('bands and pins drawn', () => {
	it('draws the Pinned and state group headers with the workspace as a column of each row', () => {
		const model = buildAgentsModel(
			[{ id: 'w1', name: 'api', path: '~/api' }],
			[
				{ key: 'a', workspaceId: 'w1', name: 'one', state: 'working', since: NOW },
				{ key: 'b', workspaceId: 'w1', name: 'two', state: 'needs-you', since: NOW, detail: 'ok?' },
				{ key: 'p', workspaceId: 'w1', name: 'kept', state: 'idle', since: NOW, pinned: true },
			],
			{ grouping: 'state' },
		)
		const text = renderAgentsScreen({
			...sampleInput(120, 24),
			model,
			summary: model,
			focus: 's:a',
			banner: false,
		}).map(lineText)
		const joined = text.join('\n')
		expect(joined).toMatch(/Pinned +1 session/u)
		expect(joined).toMatch(/Needs input +1 session/u)
		expect(joined).toMatch(/Working +1 session/u)
		expect(joined).toMatch(/two +api · Needs you · ok\?/u)
		expect(joined).toMatch(/kept +api · Idle/u)
	})
})
