import { describe, expect, it } from 'vitest'
import { focusOrder } from '../model.js'
import { rowKey } from '../render.js'
import {
	createScreenState,
	filterModel,
	focusKeys,
	newSessionWorkspace,
	screenKey,
	screenPress,
	screenWheel,
} from '../screen.js'
import { sampleModel } from './support/sample.js'

const key = (char: string) => ({ kind: 'char' as const, char })

describe('filtering by what is typed', () => {
	it('keeps a workspace whose name or folder matches with all its sessions', () => {
		const out = filterModel(sampleModel(), 'dev/site')
		expect(out.workspaces.map((g) => g.name)).toEqual(['site'])
		expect(out.workspaces[0]?.sessions.length).toBe(1)
	})

	it('keeps a session that matches, or has an agent under it that does, and counts what is left', () => {
		const out = filterModel(sampleModel(), 'scout-api')
		expect(out.workspaces.map((g) => g.name)).toEqual(['api'])
		expect(out.workspaces[0]?.sessions.map((s) => s.name)).toEqual(['migrate billing'])
		expect(out.sessions).toBe(1)
	})

	it('has no rows for text nothing matches, and the whole model for blank text', () => {
		expect(filterModel(sampleModel(), 'zzzz').workspaces).toEqual([])
		const model = sampleModel()
		expect(filterModel(model, '  ')).toBe(model)
	})
})

describe('moving focus', () => {
	const model = sampleModel()
	const order = focusKeys(model, new Set())

	it('wraps from the last row through the box to the first, and back', () => {
		const state = createScreenState(order.at(-2))
		screenKey(state, model, { kind: 'down' })
		expect(state.focus).toBe('box')
		screenKey(state, model, { kind: 'down' })
		expect(state.focus).toBe(order[0])
		screenKey(state, model, { kind: 'up' })
		expect(state.focus).toBe('box')
	})

	it('goes to the parent with left and opens the session with right', () => {
		const node = focusOrder(model).find((t) => t.kind === 'node' && t.node.name === 'writer')
		expect(node).toBeDefined()
		if (!node || node.kind !== 'node') return
		const state = createScreenState(rowKey(node))
		screenKey(state, model, { kind: 'left' })
		expect(state.focus).toBe(`n:${node.session.key}:wf1`)
		screenKey(state, model, { kind: 'left' })
		expect(state.focus).toBe(`s:${node.session.key}`)
		expect(screenKey(state, model, { kind: 'right' })).toEqual({
			kind: 'open',
			session: node.session.key,
		})
	})
})

describe('enter', () => {
	const model = sampleModel()

	it('opens a session, from a session row or from an agent under it', () => {
		const session = focusOrder(model).find((t) => t.kind === 'session')
		if (!session || session.kind !== 'session') throw new Error('no session')
		const state = createScreenState(rowKey(session))
		expect(screenKey(state, model, { kind: 'enter' })).toEqual({
			kind: 'open',
			session: session.session.key,
		})
	})

	it('folds and unfolds a workspace', () => {
		const state = createScreenState('w:w-api')
		expect(screenKey(state, model, { kind: 'enter' })).toEqual({ kind: 'none' })
		expect(state.collapsed.has('w-api')).toBe(true)
		expect(focusKeys(model, state.collapsed).some((k) => k.startsWith('s:billing'))).toBe(false)
		screenKey(state, model, { kind: 'enter' })
		expect(state.collapsed.has('w-api')).toBe(false)
	})

	it('starts a session in the workspace of the focused row with the typed text, and does nothing for an empty box', () => {
		const state = createScreenState('s:billing')
		expect(screenKey(state, model, { kind: 'enter' })).toEqual({ kind: 'open', session: 'billing' })
		for (const c of 'fix it') screenKey(state, model, key(c))
		expect(state.focus).toBe('box')
		expect(screenKey(state, model, { kind: 'enter' })).toEqual({
			kind: 'create',
			workspace: 'w-api',
			text: 'fix it',
		})
		const empty = createScreenState('box')
		expect(screenKey(empty, model, { kind: 'enter' })).toEqual({ kind: 'none' })
	})
})

describe('typing, escape and the grid', () => {
	const model = sampleModel()

	it('types into the box, edits it, and a ? on an empty box shows the grid instead', () => {
		const state = createScreenState('s:billing')
		screenKey(state, model, key('a'))
		screenKey(state, model, key('b'))
		expect(state.boxText).toBe('ab')
		screenKey(state, model, { kind: 'backspace' })
		expect(state.boxText).toBe('a')
		screenKey(state, model, key('?'))
		expect(state.boxText).toBe('a?')
		screenKey(state, model, key('\x15'))
		expect(state.boxText).toBe('')
		screenKey(state, model, key('?'))
		expect(state.help).toBe(true)
		expect(state.boxText).toBe('')
		screenKey(state, model, { kind: 'escape' })
		expect(state.help).toBe(false)
	})

	it('clears typed text on the second escape and goes back on an escape with nothing typed', () => {
		const state = createScreenState('box')
		screenKey(state, model, key('x'))
		expect(screenKey(state, model, { kind: 'escape' })).toEqual({ kind: 'none' })
		expect(state.boxText).toBe('x')
		screenKey(state, model, { kind: 'escape' })
		expect(state.boxText).toBe('')
		expect(screenKey(state, model, { kind: 'escape' })).toEqual({ kind: 'back' })
	})

	it('asks twice with ctrl+c, and any key in between starts over', () => {
		const state = createScreenState('s:billing')
		expect(screenKey(state, model, key('\x03'))).toEqual({ kind: 'none' })
		expect(state.quitArmed).toBe(true)
		expect(screenKey(state, model, key('\x03'))).toEqual({ kind: 'quit' })
		screenKey(state, model, key('\x03'))
		screenKey(state, model, { kind: 'down' })
		expect(screenKey(state, model, key('\x03'))).toEqual({ kind: 'none' })
	})

	it('folds the agents of a session with ctrl+e and of a whole workspace from its header', () => {
		const state = createScreenState('s:billing')
		screenKey(state, model, key('\x05'))
		expect(state.folds.get('billing')).toBe(true)
		const header = createScreenState('w:w-api')
		screenKey(header, model, key('\x05'))
		expect([...header.folds.values()].every((v) => v === true)).toBe(true)
	})
})

describe('the pointer', () => {
	it('focuses the row a press lands on, and scrolls with the wheel within what there is', () => {
		const model = sampleModel()
		const state = createScreenState('box')
		const hits = ['w:w-api', undefined, 's:billing']
		screenPress(state, model, hits, 2)
		expect(state.focus).toBe('s:billing')
		screenPress(state, model, hits, 1)
		expect(state.focus).toBe('s:billing')
		const layout = { start: 2, total: 20, room: 10 }
		screenWheel(state, layout, 3)
		expect(state.scroll).toBe(5)
		screenWheel(state, layout, 30)
		expect(state.scroll).toBe(10)
		screenWheel(state, layout, -99)
		expect(state.scroll).toBe(0)
	})
})

describe('where a new session goes while a filter is on', () => {
	it('is the first workspace the filter leaves, not one it hides', () => {
		const full = sampleModel()
		const state = createScreenState()
		state.workspace = 'w-site'
		state.boxText = 'scout-api'
		state.focus = 'box'
		const visible = filterModel(full, state.boxText)
		expect(visible.workspaces.map((g) => g.id)).not.toContain('w-site')
		expect(newSessionWorkspace(state, visible)).toBe('w-api')
		expect(screenKey(state, visible, { kind: 'enter' })).toEqual({
			kind: 'create',
			workspace: 'w-api',
			text: 'scout-api',
		})
	})

	it('keeps the focused workspace while it is on screen, and the last one when nothing is', () => {
		const state = createScreenState()
		state.workspace = 'w-site'
		expect(newSessionWorkspace(state, sampleModel())).toBe('w-site')
		expect(newSessionWorkspace(state, filterModel(sampleModel(), 'zzzz'))).toBe('w-site')
	})
})
