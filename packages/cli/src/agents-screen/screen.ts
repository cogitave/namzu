/**
 * What a person does on the agents screen, as state and keys. Pure: a key goes in with the
 * model it was pressed against, the state changes in place, and what the host has to do about
 * it (open a session, start one, leave) comes back as an action. Nothing here draws or reads
 * the terminal.
 */

import type { NavKey } from '../workspaces/input.js'
import {
	type AgentNode,
	type AgentsModel,
	type FocusTarget,
	type SessionRow,
	type WorkspaceGroup,
	focusOrder,
} from './model.js'
import { rowKey } from './render.js'

export interface ScreenState {
	/** The key of the row with focus (see `rowKey`), `box`, or none yet. */
	focus: string | undefined
	/** What is typed in the box; it filters the list and, on Enter, starts a session. */
	boxText: string
	/** The shortcuts grid is showing. */
	help: boolean
	/** Sessions whose tree the person folded (true) or opened (false); the rest follow the default. */
	readonly folds: Map<string, boolean>
	/** Workspaces folded under their header. */
	readonly collapsed: Set<string>
	/** First list row drawn after the wheel moved it; undefined follows the focused row. */
	scroll: number | undefined
	/** The first Esc over typed text happened; a second one clears it. */
	escArmed: boolean
	/** The first ctrl+c happened; a second one leaves. */
	quitArmed: boolean
	/** The workspace of the row that last had focus: where a new session goes. */
	workspace: string | undefined
}

export function createScreenState(focus?: string): ScreenState {
	return {
		focus,
		boxText: '',
		help: false,
		folds: new Map(),
		collapsed: new Set(),
		scroll: undefined,
		escArmed: false,
		quitArmed: false,
		workspace: undefined,
	}
}

/** What the host does after a key. */
export type ScreenAction =
	| { readonly kind: 'none' }
	| { readonly kind: 'open'; readonly session: string }
	| { readonly kind: 'create'; readonly workspace: string; readonly text: string }
	| { readonly kind: 'back' }
	| { readonly kind: 'panes' }
	| { readonly kind: 'quit' }

const NONE: ScreenAction = { kind: 'none' }

/** The rows the box's text lets through: a workspace whose name or folder matches keeps every session, else a session keeps itself when it, or an agent under it, matches. */
export function filterModel(model: AgentsModel, text: string): AgentsModel {
	const needle = text.trim().toLowerCase()
	if (needle === '') return model
	const has = (value: string | undefined): boolean => value?.toLowerCase().includes(needle) === true
	const nodeMatches = (nodes: readonly AgentNode[]): boolean =>
		nodes.some((n) => has(n.name) || has(n.detail) || nodeMatches(n.children))
	const sessionMatches = (s: SessionRow): boolean =>
		has(s.name) || has(s.detail) || nodeMatches(s.nodes)
	const workspaces: WorkspaceGroup[] = []
	for (const group of model.workspaces) {
		const own = has(group.name) || has(group.path)
		const sessions = own ? group.sessions : group.sessions.filter(sessionMatches)
		if (!own && sessions.length === 0) continue
		workspaces.push({
			...group,
			sessions,
			agents: sessions.reduce((sum, s) => sum + s.agents, 0),
		})
	}
	const all = workspaces.flatMap((g) => g.sessions)
	const count = (state: SessionRow['shown']) => all.filter((s) => s.shown === state).length
	return {
		workspaces,
		counts: {
			needsYou: count('needs-you'),
			working: count('working'),
			finished: count('finished'),
			failed: count('failed'),
		},
		sessions: all.length,
		agents: workspaces.reduce((sum, g) => sum + g.agents, 0),
	}
}

/** The keys the list can be stood on, in reading order, with the box last. */
export function focusKeys(model: AgentsModel, collapsed: ReadonlySet<string>): string[] {
	return [...focusOrder(model, collapsed).map(rowKey), 'box']
}

function targetOf(
	model: AgentsModel,
	collapsed: ReadonlySet<string>,
	key: string | undefined,
): FocusTarget | undefined {
	if (key === undefined || key === 'box') return undefined
	return focusOrder(model, collapsed).find((t) => rowKey(t) === key)
}

function move(state: ScreenState, order: readonly string[], delta: number): void {
	const at = state.focus === undefined ? -1 : order.indexOf(state.focus)
	const next =
		at === -1 ? (delta > 0 ? 0 : order.length - 1) : (at + delta + order.length) % order.length
	state.focus = order[next]
}

/** The parent of a tree row: the node above it, else its session. */
function parentKey(target: Extract<FocusTarget, { kind: 'node' }>): string {
	const find = (nodes: readonly AgentNode[], parent: string): string | undefined => {
		for (const node of nodes) {
			if (node.id === target.node.id) return parent
			const inner = find(node.children, `n:${target.session.key}:${node.id}`)
			if (inner) return inner
		}
		return undefined
	}
	return find(target.session.nodes, `s:${target.session.key}`) ?? `s:${target.session.key}`
}

function foldSession(state: ScreenState, session: SessionRow): void {
	if (session.nodes.length === 0) return
	state.folds.set(session.key, !session.folded)
}

/** Where a new session goes: the last focused workspace while it is on screen, else the first one the filter leaves. */
export function newSessionWorkspace(
	state: Pick<ScreenState, 'workspace'>,
	model: AgentsModel,
): string | undefined {
	const shown =
		state.workspace !== undefined && model.workspaces.some((g) => g.id === state.workspace)
	// A filter that hides every workspace leaves the last one, so a typed line still starts a session.
	return shown ? state.workspace : (model.workspaces[0]?.id ?? state.workspace)
}

/** A key typed or pressed on the screen. `model` is what the list shows now (after the filter). */
export function screenKey(state: ScreenState, model: AgentsModel, key: NavKey): ScreenAction {
	const armedEsc = state.escArmed
	const armedQuit = state.quitArmed
	state.escArmed = false
	state.quitArmed = false
	state.scroll = undefined
	const order = focusKeys(model, state.collapsed)
	const target = targetOf(model, state.collapsed, state.focus)
	if (target) state.workspace = target.workspace.id
	const touch = (): void => {
		const at = targetOf(model, state.collapsed, state.focus)
		if (at) state.workspace = at.workspace.id
	}

	switch (key.kind) {
		case 'up':
			move(state, order, -1)
			touch()
			return NONE
		case 'down':
			move(state, order, 1)
			touch()
			return NONE
		case 'left':
			if (target?.kind === 'node') state.focus = parentKey(target)
			return NONE
		case 'right':
			if (target?.kind === 'session' || target?.kind === 'node')
				return { kind: 'open', session: target.session.key }
			return NONE
		case 'enter': {
			if (state.focus === 'box' || state.focus === undefined) {
				const text = state.boxText.trim()
				if (text === '') return NONE
				const workspace = newSessionWorkspace(state, model)
				return workspace === undefined ? NONE : { kind: 'create', workspace, text }
			}
			if (target?.kind === 'workspace') {
				if (state.collapsed.has(target.workspace.id)) state.collapsed.delete(target.workspace.id)
				else if (target.workspace.sessions.length > 0) state.collapsed.add(target.workspace.id)
				return NONE
			}
			if (target) return { kind: 'open', session: target.session.key }
			return NONE
		}
		case 'escape':
			if (state.help) {
				state.help = false
				return NONE
			}
			if (state.boxText !== '') {
				if (armedEsc) state.boxText = ''
				else state.escArmed = true
				return NONE
			}
			return { kind: 'back' }
		case 'backspace':
			if (state.boxText !== '') {
				state.boxText = [...state.boxText].slice(0, -1).join('')
				state.focus = 'box'
			}
			return NONE
		case 'tab':
		case 'backtab':
			return NONE
		case 'char': {
			const c = key.char
			if (c === '\x03') {
				if (armedQuit) return { kind: 'quit' }
				state.quitArmed = true
				return NONE
			}
			if (c === '\x10') {
				move(state, order, -1)
				touch()
				return NONE
			}
			if (c === '\x0e') {
				move(state, order, 1)
				touch()
				return NONE
			}
			if (c === '\x15') {
				state.boxText = ''
				return NONE
			}
			if (c === '\x05') {
				if (target?.kind === 'session' || target?.kind === 'node')
					foldSession(state, target.session)
				else if (target?.kind === 'workspace') {
					const withNodes = target.workspace.sessions.filter((s) => s.nodes.length > 0)
					const fold = withNodes.some((s) => !s.folded)
					for (const s of withNodes) state.folds.set(s.key, fold)
				}
				return NONE
			}
			// Every other control byte means nothing here.
			if (c === '' || c < ' ' || c === '\x7f') return NONE
			if (c === '?' && state.boxText === '') {
				state.help = !state.help
				return NONE
			}
			state.boxText += c
			state.focus = 'box'
			return NONE
		}
		default:
			return NONE
	}
}

/** A press on screen row `y`: the row it landed on takes focus. Returns the action, which is none for now. */
export function screenPress(
	state: ScreenState,
	model: AgentsModel,
	hits: readonly (string | undefined)[],
	y: number,
): void {
	const key = hits[y]
	if (key === undefined) return
	state.escArmed = false
	state.quitArmed = false
	state.scroll = undefined
	state.focus = key
	const at = targetOf(model, state.collapsed, key)
	if (at) state.workspace = at.workspace.id
}

/** The wheel: `delta` rows down (up when negative), clamped to what there is. */
export function screenWheel(
	state: ScreenState,
	layout: { readonly start: number; readonly total: number; readonly room: number },
	delta: number,
): void {
	const max = Math.max(0, layout.total - layout.room)
	state.scroll = Math.min(max, Math.max(0, (state.scroll ?? layout.start) + delta))
}
