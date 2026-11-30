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
	type Grouping,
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
	/** By workspace, or by state (Needs input, Working, Completed); remembered by the host. */
	grouping: Grouping
	/** The reply panel, open on the row it names. */
	reply: ReplyState | undefined
	/** The session whose current turn the first ctrl+x asked about; a second one stops it. */
	stopArmed: string | undefined
	/** A line the host shows for a moment in place of the hint row (what was sent, what could not be). */
	note: { readonly text: string; readonly at: number } | undefined
}

/** The reply panel of one row: what is typed, and how many numbered answers it offers. */
export interface ReplyState {
	/** The row it is open on (see `rowKey`). */
	readonly key: string
	text: string
	/** Set by the host when it draws the panel: how many numbered answers the session is asking for. */
	options: number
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
		grouping: 'workspace',
		reply: undefined,
		stopArmed: undefined,
		note: undefined,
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
	/** Send what was typed to a session, or to one of its agents when `node` names it. */
	| {
			readonly kind: 'reply'
			readonly session: string
			readonly node?: string
			readonly text: string
	  }
	/** Answer the numbered question a session is asking, by its number (1 to 9). */
	| { readonly kind: 'answer'; readonly session: string; readonly digit: number }
	/** Stop an agent, workflow, teammate or background task (`node`), or a session's current turn (no `node`). */
	| { readonly kind: 'stop'; readonly session: string; readonly node?: string }
	/** A line for the host to show in place of the hint row. */
	| { readonly kind: 'note'; readonly text: string }
	/** Pin or unpin a session. */
	| { readonly kind: 'pin'; readonly session: string }
	/** Something the host remembers changed (the grouping). */
	| { readonly kind: 'remember' }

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
		// Only a workspace is matched by its own name; a band or Pinned holds what its sessions say.
		const own = (group.kind ?? 'workspace') === 'workspace' && (has(group.name) || has(group.path))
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
		workspaceCount: model.workspaceCount,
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

/** The workspace a row belongs to; a Pinned or band header belongs to none. */
function workspaceOf(target: FocusTarget): string | undefined {
	if (target.kind === 'workspace')
		return (target.workspace.kind ?? 'workspace') === 'workspace' ? target.workspace.id : undefined
	return target.session.workspaceId
}

/** Where a new session goes: the last focused workspace while it is on screen, else the first one the filter leaves. */
export function newSessionWorkspace(
	state: Pick<ScreenState, 'workspace'>,
	model: AgentsModel,
): string | undefined {
	const known = (id: string): boolean =>
		model.workspaces.some(
			(g) =>
				((g.kind ?? 'workspace') === 'workspace' && g.id === id) ||
				g.sessions.some((s) => s.workspaceId === id),
		)
	if (state.workspace !== undefined && known(state.workspace)) return state.workspace
	// A filter that hides every workspace leaves the first one that is left, so a typed line still starts a session.
	const first = model.workspaces.find((g) => (g.kind ?? 'workspace') === 'workspace')
	return first?.id ?? model.workspaces[0]?.sessions[0]?.workspaceId ?? state.workspace
}

/** The rows `ctrl+f` steps through: those whose own words hold the text typed in the box. */
function matches(model: AgentsModel, collapsed: ReadonlySet<string>, text: string): string[] {
	const needle = text.trim().toLowerCase()
	if (needle === '') return []
	const has = (value: string | undefined): boolean => value?.toLowerCase().includes(needle) === true
	return focusOrder(model, collapsed)
		.filter((t) => {
			if (t.kind === 'workspace')
				return (
					(t.workspace.kind ?? 'workspace') === 'workspace' &&
					(has(t.workspace.name) || has(t.workspace.path))
				)
			if (t.kind === 'session') return has(t.session.name) || has(t.session.detail)
			return has(t.node.name) || has(t.node.detail)
		})
		.map(rowKey)
}

/** A line of the stop question the first ctrl+x on a session shows. */
export function stopQuestion(name: string, asking = false): string {
	if (asking)
		return `Dismiss the question and stop ${name}? ctrl+x again to stop it · esc to keep it`
	return `Stop what ${name} is doing now? ctrl+x again to stop it · esc to keep it`
}

/** Pasted text as one line: line breaks become spaces, other control bytes (an Esc among them) are dropped. */
export function pastedLine(text: string): string {
	return [...text.replace(/\s*[\r\n]+\s*/g, ' ')]
		.map((c) => (c === '\t' ? ' ' : c))
		.filter(printable)
		.join('')
}

/** A bracketed paste: into the reply panel when it is open, else into the box. Never read as keys. */
export function screenPaste(state: ScreenState, text: string): void {
	const clean = pastedLine(text)
	state.escArmed = false
	state.quitArmed = false
	state.stopArmed = undefined
	state.note = undefined
	if (clean === '') return
	if (state.reply) {
		state.reply.text += clean
		return
	}
	state.boxText += clean
	state.focus = 'box'
}

/** Control bytes a person types into the panel's line are dropped; text and spaces go in. */
function printable(c: string): boolean {
	return c !== '' && c >= ' ' && c !== '\x7f'
}

/** The row's node, when the row is a tree row. */
function nodeIdOf(row: Extract<FocusTarget, { kind: 'session' | 'node' }>): string | undefined {
	return row.kind === 'node' ? row.node.id : undefined
}

/** What ctrl+x does on a row: a tree row is stopped at once, a session asks first. */
function stopKey(
	state: ScreenState,
	row: Extract<FocusTarget, { kind: 'session' | 'node' }>,
	armed: string | undefined,
): ScreenAction {
	if (row.kind === 'node') return { kind: 'stop', session: row.session.key, node: row.node.id }
	const key = `s:${row.session.key}`
	if (armed === key) return { kind: 'stop', session: row.session.key }
	state.stopArmed = key
	return NONE
}

/** A key pressed while the reply panel is open; the panel takes every key until it closes. */
function replyKey(
	state: ScreenState,
	panel: ReplyState,
	row: Extract<FocusTarget, { kind: 'session' | 'node' }>,
	key: NavKey,
	armed: { readonly armedQuit: boolean; readonly armedStop: string | undefined },
): ScreenAction | undefined {
	const session = row.session.key
	switch (key.kind) {
		case 'escape':
			state.reply = undefined
			return NONE
		case 'enter': {
			const text = panel.text.trim()
			if (text === '') return NONE
			state.reply = undefined
			const node = nodeIdOf(row)
			return { kind: 'reply', session, text, ...(node ? { node } : {}) }
		}
		case 'right':
			// An empty line has nothing to move over: the arrow opens the session, as in the list.
			if (panel.text === '') {
				state.reply = undefined
				return { kind: 'open', session }
			}
			return NONE
		case 'backspace':
			panel.text = [...panel.text].slice(0, -1).join('')
			return NONE
		case 'char': {
			const c = key.char
			if (c === '\x03') {
				if (armed.armedQuit) return { kind: 'quit' }
				state.quitArmed = true
				return NONE
			}
			if (c === '\x18') return stopKey(state, row, armed.armedStop)
			if (c === '\x15') {
				panel.text = ''
				return NONE
			}
			if (c === ' ' && panel.text === '') {
				state.reply = undefined
				return NONE
			}
			if (panel.text === '' && /^[1-9]$/.test(c) && Number(c) <= panel.options) {
				state.reply = undefined
				return { kind: 'answer', session, digit: Number(c) }
			}
			if (printable(c)) panel.text += c
			return NONE
		}
		default:
			return NONE
	}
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
	const armedStop = state.stopArmed
	state.stopArmed = undefined
	state.note = undefined
	const touch = (): void => {
		const at = targetOf(model, state.collapsed, state.focus)
		const id = at ? workspaceOf(at) : undefined
		if (id !== undefined) state.workspace = id
	}
	touch()

	if (state.reply) {
		const panel = state.reply
		const row = targetOf(model, state.collapsed, panel.key)
		// The row went away (its session ended, the filter dropped it): the panel goes with it.
		if (!row || row.kind === 'workspace') {
			state.reply = undefined
		} else {
			const action = replyKey(state, panel, row, key, { armedQuit, armedStop })
			if (action) return action
			return NONE
		}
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
			// The first ctrl+x asked; esc keeps the turn running.
			if (armedStop) return NONE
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
			if (c === '\x18') {
				if (target?.kind === 'session' || target?.kind === 'node')
					return stopKey(state, target, armedStop)
				return NONE
			}
			if (c === '\x14') {
				// ctrl+t: pin the focused session (a tree row pins the session it hangs under).
				if (target?.kind === 'session' || target?.kind === 'node')
					return { kind: 'pin', session: target.session.key }
				return NONE
			}
			if (c === '\x13') {
				state.grouping = state.grouping === 'workspace' ? 'state' : 'workspace'
				return { kind: 'remember' }
			}
			if (c === '\x06') {
				// ctrl+f: with text in the box, the next row that holds it; without, the box itself.
				const found = matches(model, state.collapsed, state.boxText)
				if (found.length === 0) {
					state.focus = 'box'
					return NONE
				}
				const at = state.focus === undefined ? -1 : found.indexOf(state.focus)
				state.focus = found[(at + 1) % found.length]
				touch()
				return NONE
			}
			if (c === ' ' && (target?.kind === 'session' || target?.kind === 'node')) {
				// A background task takes no reply; everything else opens the panel on its row.
				if (target.kind === 'node' && target.node.kind === 'task') return NONE
				// An ended agent takes no reply either.
				if (
					target.kind === 'node' &&
					(target.node.state === 'finished' ||
						target.node.state === 'failed' ||
						target.node.state === 'stopped')
				)
					return { kind: 'note', text: `${target.node.name} has already ended` }
				state.reply = { key: rowKey(target), text: '', options: 0 }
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
	const id = at ? workspaceOf(at) : undefined
	if (id !== undefined) state.workspace = id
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
