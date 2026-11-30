/**
 * The agents screen as lines of coloured spans at a given width. Pure: the model goes in, rows
 * come out; nothing here reads the terminal, the clock or the theme. A span carries a colour
 * role, and whoever draws the lines (the ink screen, a test's headless terminal) maps roles to
 * colours.
 *
 * Layout, from the top: a three-row header, a blank row, an optional banner and a blank row,
 * the list (workspace rows, session rows, tree rows), blank rows, and a bottom block pinned to
 * the last four rows: a rule, the box, a rule, one hint row that depends on what has focus.
 */

import stringWidth from 'string-width'
import { NAMZU_WORDMARK } from '../tui/logo.js'
import {
	type AgentNode,
	type AgentState,
	type AgentsModel,
	type FocusTarget,
	type SessionRow,
	type WorkspaceGroup,
	ageWord,
	focusOrder,
} from './model.js'

export type Role = 'text' | 'muted' | 'warning' | 'success' | 'error' | 'suggestion' | 'accent'

export interface Span {
	readonly text: string
	readonly role: Role
	readonly bold?: boolean
}

export interface Line {
	readonly spans: readonly Span[]
	/** The row has focus: drawn with the suggestion tint across the whole width. */
	readonly focus?: boolean
}

export interface ScreenInput {
	readonly model: AgentsModel
	readonly width: number
	readonly height: number
	readonly version: string
	readonly now: number
	/** The workspace new sessions go into, and what they start on. */
	readonly newSessions: {
		readonly workspace: string
		readonly model?: string
		readonly folder?: string
	}
	/** What the header counts when `model` is only the rows that pass the box's filter. */
	readonly summary?: AgentsModel
	/** Workspaces whose sessions are folded away under their header. */
	readonly collapsed?: ReadonlySet<string>
	/** First list row shown, when the wheel set it; absent keeps the focused row in view. */
	readonly scroll?: number
	/** The shortcuts grid replaces the hint row. */
	readonly help?: boolean
	/** Leave out the hints for keys that are not wired yet (reply, stop, remove, find). */
	readonly basicKeys?: boolean
	/** A line that replaces the hint row for a moment (an armed key's second press). */
	readonly notice?: string
	/** The row with focus, by {@link rowKey}; `box` for the box; absent for none. */
	readonly focus?: string
	/** Draw the banner a person sees when they came from a session. */
	readonly banner?: boolean
	/** What is typed in the box. */
	readonly boxText?: string
	/** Which frame of the working spinner to draw. */
	readonly frame?: number
	/** The reply panel under the list, open on the focused row. */
	readonly panel?: ReplyPanel
}

/** What the reply panel shows; the host reads it off the session and the row. */
export interface ReplyPanel {
	/** The row's name and what state it is in. */
	readonly title: string
	readonly state: AgentState
	/** What the session says it is on: the question, the need, or its last lines. */
	readonly lines: readonly string[]
	/** The numbered answers the session is asking for, in order (1 is the first). */
	readonly options: readonly string[]
	/** What is typed so far. */
	readonly text: string
	/** The row is a tree row: the placeholder names the agent. */
	readonly agent?: string
}

/** The key a row is addressed by: stable across redraws, so focus survives a refresh. */
export function rowKey(target: FocusTarget): string {
	if (target.kind === 'workspace') return `w:${target.workspace.id}`
	if (target.kind === 'session') return `s:${target.session.key}`
	return `n:${target.session.key}:${target.node.id}`
}

const SPINNER = ['✻', '✽', '✢'] as const

const MARK: Readonly<Record<AgentState, { readonly glyph: string; readonly role: Role }>> = {
	'needs-you': { glyph: '◆', role: 'warning' },
	working: { glyph: '✻', role: 'text' },
	finished: { glyph: '✓', role: 'success' },
	idle: { glyph: '∙', role: 'muted' },
	failed: { glyph: '✗', role: 'error' },
	stopped: { glyph: '⏹', role: 'muted' },
}

const STATE_WORD: Readonly<
	Record<AgentState, { readonly word: string; readonly role: Role } | undefined>
> = {
	'needs-you': { word: 'Needs you', role: 'warning' },
	working: undefined,
	finished: { word: 'Finished', role: 'success' },
	idle: { word: 'Idle', role: 'muted' },
	failed: { word: 'Failed', role: 'error' },
	stopped: { word: 'Stopped', role: 'muted' },
}

/** Words a node's detail may carry that name its state; they take the state's colour. */
const DETAIL_WORDS: Readonly<Record<string, Role>> = {
	done: 'success',
	'needs approval': 'warning',
	'needs you': 'warning',
	failed: 'error',
	stopped: 'muted',
}

/** Below this the screen drops what it can do without: kind words, the folder, long hints. */
const NARROW = 100
const MARGIN = 2
const SEP = ' · '

const width = (text: string): number => stringWidth(text)

/** `text` cut to `max` columns with an ellipsis, never cutting a character in two. */
export function clip(text: string, max: number): string {
	if (max <= 0) return ''
	if (width(text) <= max) return text
	let out = ''
	for (const ch of text) {
		if (width(`${out}${ch}`) > max - 1) break
		out += ch
	}
	return `${out}…`
}

/** Where the detail column starts: a quarter to a third of the width, never past 38. */
export function detailColumn(columns: number): number {
	return Math.min(38, Math.max(20, Math.round(columns * 0.3125)))
}

const span = (text: string, role: Role, bold?: boolean): Span => ({
	text,
	role,
	...(bold ? { bold } : {}),
})

function spansWidth(spans: readonly Span[]): number {
	return spans.reduce((sum, s) => sum + width(s.text), 0)
}

/**
 * One list row: left part up to the detail column, the detail, and the age right-aligned two
 * columns in from the edge. Focus puts the pointer in column 0 and tints the row.
 */
function listRow(args: {
	columns: number
	/** Spans before the name (indent, fold mark, state mark). */
	lead: readonly Span[]
	name: string
	nameRole: Role
	/** Detail spans, already in their colours; clipped here. */
	detail: readonly Span[]
	age: string | undefined
	focus: boolean
}): Line {
	const { columns, focus } = args
	const col = detailColumn(columns)
	const leadWidth = spansWidth(args.lead)
	const nameRoom = Math.max(1, col - leadWidth - 2)
	const name = clip(args.name, nameRoom)
	const spans: Span[] = [...args.lead]
	spans.push(focus ? span(name, 'suggestion', true) : span(name, args.nameRole))
	spans.push(span(' '.repeat(Math.max(1, col - leadWidth - width(name))), 'text'))

	const ageText = args.age ?? ''
	const ageRoom = ageText === '' ? 0 : width(ageText) + 1
	const room = Math.max(0, columns - MARGIN - col - ageRoom)
	let left = room
	for (const part of args.detail) {
		if (left <= 0) break
		const text = clip(part.text, left)
		spans.push({ ...part, text })
		left -= width(text)
		if (text !== part.text) break
	}
	if (ageText !== '') {
		const used = spansWidth(spans)
		spans.push(span(' '.repeat(Math.max(1, columns - MARGIN - width(ageText) - used)), 'text'))
		spans.push(span(ageText, 'muted'))
	}
	return { spans: focus ? withPointer(spans) : spans, ...(focus ? { focus: true } : {}) }
}

/** A focused row has the pointer in its first two columns, in place of the margin's. */
function withPointer(spans: readonly Span[]): Span[] {
	const [first, ...rest] = spans
	const kept = first ? first.text.slice(2) : ''
	return [
		span('❯ ', 'suggestion'),
		...(kept === '' ? [] : [span(kept, first?.role ?? 'text')]),
		...rest,
	]
}

function markSpan(state: AgentState, frame: number): Span {
	const mark = MARK[state]
	const glyph = state === 'working' ? (SPINNER[frame % SPINNER.length] ?? '✻') : mark.glyph
	return span(`${glyph} `, mark.role)
}

/** A detail made of ` · `-joined segments, a segment that names a state in that state's colour. */
function segmentSpans(segments: readonly string[], base: Role): Span[] {
	const out: Span[] = []
	segments.forEach((segment, index) => {
		if (index > 0) out.push(span(SEP, 'muted'))
		out.push(span(segment, DETAIL_WORDS[segment] ?? base))
	})
	return out
}

function sessionDetail(session: SessionRow, showWorkspace: boolean): Span[] {
	const out: Span[] = []
	// Under Pinned and the state bands the workspace is a column of its own, first in the detail.
	if (showWorkspace && session.workspaceName !== '') {
		out.push(span(session.workspaceName, 'text'))
		out.push(span(SEP, 'muted'))
	}
	const word = STATE_WORD[session.shown]
	// A folded session leads with how many agents it hides.
	if (session.folded && session.agents > 0) {
		out.push(span(`${session.agents} ${session.agents === 1 ? 'agent' : 'agents'}`, 'muted'))
		if (session.detail) out.push(span(`${SEP}${session.detail}`, 'muted'))
		return out
	}
	if (word) {
		out.push(span(word.word, word.role))
		if (session.detail) {
			out.push(span(SEP, 'muted'))
			out.push(span(session.detail, session.shown === 'needs-you' ? 'text' : 'muted'))
		}
		return out
	}
	if (session.detail) out.push(span(session.detail, 'muted'))
	return out
}

function nodeDetail(node: AgentNode, narrow: boolean): Span[] {
	const segments = (node.detail ?? '')
		.split(SEP)
		.map((s) => s.trim())
		.filter((s) => s !== '')
	if (narrow && node.kind === 'agent' && segments.length >= 2) {
		const first = segments[0] as string
		if (!(first in DETAIL_WORDS)) segments.shift()
	}
	const out: Span[] = []
	if (!narrow) {
		out.push(span(node.kind, 'muted'))
		if (segments.length > 0) out.push(span(SEP, 'muted'))
	}
	out.push(...segmentSpans(segments, 'muted'))
	return out
}

/** `text` cut at its start to `max` columns, so the last parts of a path stay. */
function clipStart(text: string, max: number): string {
	if (max <= 0) return ''
	if (width(text) <= max) return text
	let out = ''
	for (const ch of [...text].reverse()) {
		if (width(`${ch}${out}`) > max - 1) break
		out = `${ch}${out}`
	}
	return `…${out}`
}

/** The folder and the branch after a workspace's name: the branch stays, the folder gives way at its start. */
function headerRest(path: string, git: string | undefined, room: number): string {
	const lead = '  '
	const tail = git ? `${SEP}${git}` : ''
	const pathRoom = room - width(lead) - width(tail)
	if (pathRoom >= 4) return `${lead}${clipStart(path, pathRoom)}${tail}`
	// No room for a useful folder: the branch alone, or what fits of the folder.
	if (git && width(lead) + width(git) <= room) return `${lead}${git}`
	return clip(`${lead}${path}`, room)
}

function workspaceRow(
	group: WorkspaceGroup,
	columns: number,
	focus: boolean,
	collapsed: boolean,
): Line {
	const narrow = columns < NARROW
	const noun = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
	const counts =
		group.agents > 0
			? narrow
				? `${group.sessions.length}${SEP}${noun(group.agents, 'agent', 'agents')}`
				: `${noun(group.sessions.length, 'session', 'sessions')}${SEP}${noun(group.agents, 'agent', 'agents')}`
			: noun(group.sessions.length, 'session', 'sessions')
	const git = group.branch
		? [
				group.branch,
				...(group.ahead > 0 ? [`↑${group.ahead}`] : []),
				...(group.behind > 0 ? [`↓${group.behind}`] : []),
			].join(' ')
		: undefined
	const right = width(counts) + MARGIN
	const room = Math.max(0, columns - MARGIN - right - 1)
	const name = clip(group.name, room)
	const rest = headerRest(group.path, git, Math.max(0, room - width(name)))
	const spans: Span[] = [
		collapsed ? span('▸ ', 'muted') : span(' '.repeat(MARGIN), 'text'),
		span(name, 'text', true),
	]
	if (rest) spans.push(span(rest, 'muted'))
	const used = spansWidth(spans)
	spans.push(span(' '.repeat(Math.max(1, columns - MARGIN - width(counts) - used)), 'text'))
	spans.push(span(counts, 'muted'))
	if (focus) {
		spans[0] = span('❯ ', 'suggestion')
		spans[1] = span(name, 'suggestion', true)
	}
	return { spans, ...(focus ? { focus: true } : {}) }
}

function treeRows(
	session: SessionRow,
	columns: number,
	now: number,
	focusKey: string | undefined,
	frame: number,
): (() => Line)[] {
	const narrow = columns < NARROW
	const rows: (() => Line)[] = []
	const walk = (nodes: readonly AgentNode[], trail: readonly boolean[]) => {
		nodes.forEach((node, index) => {
			const last = index === nodes.length - 1
			const guide = trail.map((more) => (more ? '│  ' : '   ')).join('')
			const branch = last ? '└─ ' : '├─ '
			const key = `n:${session.key}:${node.id}`
			// Drawn only when the row is on screen: a long list costs what is visible.
			rows.push(() =>
				listRow({
					columns,
					lead: [
						span(' '.repeat(5), 'text'),
						span(`${guide}${branch}`, 'muted'),
						markSpan(node.shown, frame),
					],
					name: node.name,
					nameRole: 'text',
					detail: nodeDetail(node, narrow),
					age: ageWord(now - node.since),
					focus: focusKey === key,
				}),
			)
			walk(node.children, [...trail, !last])
		})
	}
	walk(session.nodes, [])
	return rows
}

function sessionRow(
	session: SessionRow,
	columns: number,
	now: number,
	focus: boolean,
	frame: number,
	showWorkspace: boolean,
): Line {
	const fold = session.nodes.length === 0 ? '  ' : session.folded ? '▸ ' : '▾ '
	return listRow({
		columns,
		lead: [span(' '.repeat(MARGIN), 'text'), span(fold, 'muted'), markSpan(session.shown, frame)],
		name: session.name,
		nameRole: 'text',
		detail: sessionDetail(session, showWorkspace),
		age: ageWord(now - session.since),
		focus,
	})
}

function header(input: ScreenInput): Line[] {
	const { columns, model } = { columns: input.width, model: input.summary ?? input.model }
	const narrow = columns < NARROW
	const logo = NAMZU_WORDMARK.split('\n')
	const mark = columns >= 48
	const indent = mark ? 24 : 0
	const first: Span[] = []
	const second: Span[] = []
	if (mark) {
		first.push(span(`${logo[0]}  `, 'accent', true))
		second.push(span(`${logo[1]}  `, 'accent', true))
	}
	const attribution = columns >= 52 ? ' · by Cogitave' : ''
	first.push(span(`Namzu v${input.version}`, 'text', true))
	if (attribution) first.push(span(attribution, 'muted'))
	const target = input.newSessions
	const where = [target.model, !narrow ? target.folder : undefined]
		.filter((part): part is string => part !== undefined && part !== '')
		.join(SEP)
	second.push(span('New sessions in ', 'muted'))
	second.push(span(target.workspace, 'text', true))
	if (where !== '') second.push(span(`: ${where}`, 'muted'))

	const c = model.counts
	const parts: Span[] = []
	const add = (n: number, label: string, role: Role) => {
		if (n === 0) return
		if (parts.length > 0) parts.push(span(SEP, 'muted'))
		parts.push(span(`${n} ${label}`, role))
	}
	add(c.needsYou, 'needs you', 'warning')
	add(c.working, 'working', 'text')
	add(c.finished, 'finished', 'success')
	add(c.failed, 'failed', 'error')
	if (parts.length === 0) parts.push(span('nothing running', 'muted'))
	const third: Span[] = [span(' '.repeat(indent), 'text'), ...parts]
	const totals = `${model.workspaceCount} ${model.workspaceCount === 1 ? 'workspace' : 'workspaces'}${SEP}${model.agents} ${model.agents === 1 ? 'agent' : 'agents'}`
	const gap = columns - MARGIN - width(totals) - spansWidth(third)
	if (gap >= 2) {
		third.push(span(' '.repeat(gap), 'text'))
		third.push(span(totals, 'muted'))
	}
	return [first, second, third].map((spans) => fitLine(spans, columns))
}

/** A line cut to the width, so no span can push past the last column. */
function fitLine(spans: readonly Span[], columns: number): Line {
	const out: Span[] = []
	let left = columns
	for (const s of spans) {
		if (left <= 0) break
		const text = width(s.text) <= left ? s.text : clip(s.text, left)
		out.push({ ...s, text })
		left -= width(text)
	}
	return { spans: out }
}

interface HintItem {
	readonly key: string
	readonly long: string
	readonly short: string
	readonly wideOnly?: boolean
}

function footer(
	target: FocusTarget | 'box' | undefined,
	boxText: string,
	columns: number,
	basicKeys: boolean,
): Line {
	const narrow = columns < NARROW
	const help = narrow ? '? help' : '? for shortcuts'
	const join = (items: readonly HintItem[]): Line => {
		const kept = items
			.filter((item) => !(narrow && item.wideOnly))
			.map((item) => (narrow ? `${item.key} ${item.short}` : `${item.key} to ${item.long}`))
		return fitLine(
			[span(' '.repeat(MARGIN), 'text'), span([...kept, help].join(SEP), 'muted')],
			columns,
		)
	}
	// Keys that are not wired yet are named only when `basicKeys` leaves them out of the hints.
	const more = (items: readonly HintItem[]): readonly HintItem[] => (basicKeys ? [] : items)
	const group: HintItem = { key: 'ctrl+s', long: 'group', short: 'group', wideOnly: true }
	if (target === 'box') {
		return boxText === ''
			? join([{ key: '↑', long: 'go to the list', short: 'list' }, group])
			: join([
					{ key: 'enter', long: 'create', short: 'create' },
					{ key: 'esc×2', long: 'clear', short: 'clear' },
					...more([{ key: 'ctrl+f', long: 'find', short: 'find', wideOnly: true }]),
				])
	}
	if (!target) return join([])
	if (target.kind === 'workspace') {
		return join([{ key: 'enter', long: 'collapse', short: 'collapse' }, group])
	}
	if (target.kind === 'session') {
		const s = target.session
		const open = s.shown === 'finished' ? 'resume' : 'open'
		return join([
			{ key: 'enter', long: open, short: open },
			...more([
				{ key: 'space', long: 'reply', short: 'reply' },
				{ key: 'ctrl+x', long: 'stop', short: 'stop' },
			]),
			...(s.nodes.length > 0
				? [{ key: 'ctrl+e', long: 'fold', short: 'fold', wideOnly: true }]
				: []),
			...more([
				{
					key: 'ctrl+t',
					long: s.pinned ? 'unpin' : 'pin',
					short: s.pinned ? 'unpin' : 'pin',
					wideOnly: true,
				},
				group,
				{ key: 'ctrl+f', long: 'find', short: 'find', wideOnly: true },
			]),
		])
	}
	const task = target.node.kind === 'task'
	return join([
		{ key: 'enter', long: 'view', short: 'view' },
		...more([
			...(task ? [] : [{ key: 'space', long: 'reply', short: 'reply' }]),
			{ key: 'ctrl+x', long: 'stop', short: 'stop' },
		]),
		...(task ? [] : [{ key: 'ctrl+e', long: 'fold', short: 'fold', wideOnly: true }]),
		{ key: '←', long: 'session', short: 'session' },
	])
}

/** What the shortcuts grid lists: only keys that do something on this screen, three columns by three rows. */
const HELP_ITEMS: readonly (readonly [string, string])[] = [
	['↑/↓', 'to move'],
	['enter', 'to open'],
	['→', 'to open'],
	['←', 'to go to the parent'],
	['space', 'to reply'],
	['1-9', 'to answer a question'],
	['ctrl+x', 'to stop'],
	['ctrl+t', 'to pin or unpin'],
	['ctrl+s', 'to change grouping'],
	['ctrl+f', 'to find'],
	['ctrl+e', 'to fold agents'],
	['type', 'to filter'],
	['esc', 'to go back'],
	['ctrl+b p', 'for panes'],
	['ctrl+c', 'twice to exit all'],
]

/** Rows of the grid; the hint row is replaced by this many. */
export const HELP_ROWS = 5

function helpGrid(columns: number): Line[] {
	const cell = Math.max(18, Math.floor((columns - MARGIN) / 3))
	const rows: Line[] = []
	for (let r = 0; r < HELP_ROWS; r++) {
		const spans: Span[] = [span(' '.repeat(MARGIN), 'text')]
		for (let c = 0; c < 3; c++) {
			const item = HELP_ITEMS[c * HELP_ROWS + r]
			if (!item) continue
			const text = clip(`${item[0]} ${item[1]}`, cell - 1)
			spans.push(span(item[0], 'text'))
			spans.push(span(text.slice(item[0].length), 'muted'))
			spans.push(span(' '.repeat(Math.max(1, cell - width(text))), 'text'))
		}
		rows.push(fitLine(spans, columns))
	}
	return rows
}

/** The reply panel as rows: a rounded box with what the row says, the numbered answers, and the line being typed. */
function replyPanel(
	panel: ReplyPanel,
	columns: number,
	maxBody: number,
): { readonly lines: Line[]; readonly replyAt: number; readonly cursorX: number } {
	const outer = Math.max(8, columns - MARGIN * 2)
	const inner = outer - 4
	const pad = (spans: Span[], used: number): Span[] => [
		...spans,
		span(' '.repeat(Math.max(0, inner - used)), 'text'),
	]
	const frame = (content: Span[], used: number): Line => ({
		spans: [
			span(' '.repeat(MARGIN), 'text'),
			span('│ ', 'muted'),
			...pad(content, used),
			span(' │', 'muted'),
		],
	})
	const word = STATE_WORD[panel.state]
	const title = clip(panel.title, Math.max(4, inner - (word ? width(word.word) + 3 : 0)))
	const head: Span[] = [span('╭─ ', 'muted'), span(title, 'text', true)]
	if (word) {
		head.push(span(SEP, 'muted'), span(word.word, word.role))
	}
	const used = spansWidth(head)
	head.push(span(` ${'─'.repeat(Math.max(0, outer - used - 2))}╮`, 'muted'))
	const lines: Line[] = [{ spans: [span(' '.repeat(MARGIN), 'text'), ...head] }]

	const options = panel.options.slice(0, 9)
	const room = Math.max(0, maxBody)
	const keep = options.slice(0, room)
	const text = panel.lines.slice(0, Math.max(0, room - keep.length))
	for (const line of text) {
		const clipped = clip(line, inner)
		lines.push(frame([span(clipped, 'muted')], width(clipped)))
	}
	keep.forEach((option, index) => {
		const clipped = clip(option, Math.max(1, inner - 3))
		lines.push(
			frame(
				[span(`${index + 1}`, 'warning', true), span(`  ${clipped}`, 'text')],
				width(clipped) + 3,
			),
		)
	})
	const shown = clipStart(panel.text, Math.max(1, inner - 3))
	const placeholder = panel.agent ? `reply to ${panel.agent}` : 'reply'
	const typed: Span[] =
		panel.text === ''
			? [span('❯ ', 'suggestion'), span(clip(placeholder, inner - 3), 'muted')]
			: [span('❯ ', 'suggestion'), span(shown, 'text')]
	lines.push(
		frame(typed, 2 + (panel.text === '' ? Math.min(width(placeholder), inner - 3) : width(shown))),
	)
	const replyAt = lines.length - 1
	lines.push({
		spans: [span(' '.repeat(MARGIN), 'text'), span(`╰${'─'.repeat(outer - 2)}╯`, 'muted')],
	})
	return { lines, replyAt, cursorX: MARGIN + 4 + width(shown) }
}

function findTarget(
	model: AgentsModel,
	key: string | undefined,
	collapsed?: ReadonlySet<string>,
): FocusTarget | undefined {
	if (key === undefined || key === 'box') return undefined
	return focusOrder(model, collapsed).find((t) => rowKey(t) === key)
}

/** The screen as lines, and what a press at each row lands on. */
export interface ScreenLayout {
	readonly lines: Line[]
	/** Per screen row: the key of the list row or `box`, or undefined for a row that is neither. */
	readonly hits: readonly (string | undefined)[]
	/** First list row drawn, how many list rows there are and how many fit: the wheel clamps against these. */
	readonly start: number
	readonly total: number
	readonly room: number
	/** Where the typing cursor goes while the reply panel is open. */
	readonly cursor?: { readonly x: number; readonly y: number }
}

/** The whole screen: exactly `height` lines, none wider than `width`, and what each row answers to. */
export function layoutAgentsScreen(input: ScreenInput): ScreenLayout {
	const { width: columns, height, model, now } = input
	const frame = input.frame ?? 0
	const head = header(input)
	const top: Line[] = [...head, { spans: [] }]
	if (input.banner) {
		const text =
			columns < NARROW
				? 'enter opens it · esc returns to it · ctrl+c twice exits all'
				: 'Your conversation is in the list · enter opens it · esc returns to it · ctrl+c twice exits all'
		top.push(fitLine([span(`${' '.repeat(MARGIN)}${text}`, 'muted')], columns), { spans: [] })
	}

	// The list, row by row, remembering which row has focus and what each row is.
	// Rows are kept as makers and only the ones in the window are drawn.
	const list: (() => Line)[] = []
	const keys: (string | undefined)[] = []
	let focusAt = -1
	const push = (line: Line | (() => Line), key?: string) => {
		if (key !== undefined && key === input.focus) focusAt = list.length
		list.push(typeof line === 'function' ? line : () => line)
		keys.push(key)
	}
	if (model.workspaces.length === 0) {
		const query = input.boxText ?? ''
		push({
			spans: [
				span(
					`${' '.repeat(MARGIN)}${
						query === ''
							? 'No sessions yet · describe a task below to start one'
							: `No sessions match "${clip(query, 40)}" · enter starts one with it`
					}`,
					'muted',
				),
			],
		})
	}
	model.workspaces.forEach((group, index) => {
		if (index > 0) push({ spans: [] })
		const folded = input.collapsed?.has(group.id) === true
		push(
			() => workspaceRow(group, columns, input.focus === `w:${group.id}`, folded),
			`w:${group.id}`,
		)
		if (folded) return
		for (const session of group.sessions) {
			push(
				() =>
					sessionRow(
						session,
						columns,
						now,
						input.focus === `s:${session.key}`,
						frame,
						(group.kind ?? 'workspace') !== 'workspace',
					),
				`s:${session.key}`,
			)
			if (session.folded) continue
			const rows = treeRows(session, columns, now, input.focus, frame)
			const ids: string[] = []
			const collect = (nodes: readonly AgentNode[]) => {
				for (const node of nodes) {
					ids.push(`n:${session.key}:${node.id}`)
					collect(node.children)
				}
			}
			collect(session.nodes)
			rows.forEach((line, at) => push(line, ids[at]))
		}
	})

	// The reply panel takes the place of the box at the bottom, as it does in the screen it follows, and
	// the list keeps at least three rows.
	const built = input.panel
		? replyPanel(input.panel, columns, Math.min(6, Math.max(1, height - top.length - 1 - 3 - 3)))
		: undefined
	const bottom = built ? 1 : input.help ? 3 + HELP_ROWS : 4
	const room = Math.max(0, height - top.length - bottom - (built?.lines.length ?? 0))
	let start = 0
	if (input.scroll !== undefined)
		start = Math.min(Math.max(0, list.length - room), Math.max(0, input.scroll))
	else if (list.length > room && focusAt >= 0)
		start = Math.min(list.length - room, Math.max(0, focusAt - room + 1))
	const shown = list.slice(start, start + room).map((make) => make())
	const shownKeys = keys.slice(start, start + room)
	while (shown.length < room) {
		shown.push({ spans: [] })
		shownKeys.push(undefined)
	}

	const rule: Line = { spans: [span('─'.repeat(columns), 'muted')] }
	const prompt = input.boxText ?? ''
	const placeholder = `describe a task for a new session in ${input.newSessions.workspace}`
	const boxSpans: Span[] = [span('❯ ', 'muted')]
	boxSpans.push(prompt === '' ? span(placeholder, 'muted') : span(prompt, 'text'))
	const target = input.focus === 'box' ? 'box' : findTarget(model, input.focus, input.collapsed)
	const hint = input.help
		? helpGrid(columns)
		: [
				input.notice
					? fitLine([span(`${' '.repeat(MARGIN)}${input.notice}`, 'warning')], columns)
					: built
						? fitLine(
								[
									span(
										`${' '.repeat(MARGIN)}enter send${SEP}space close${SEP}ctrl+x stop`,
										'muted',
									),
								],
								columns,
							)
						: footer(target, prompt, columns, input.basicKeys === true),
			]
	const out = built
		? [...top, ...shown, ...built.lines, ...hint]
		: [...top, ...shown, rule, fitLine(boxSpans, columns), rule, ...hint]
	const hits: (string | undefined)[] = built
		? [...top.map(() => undefined), ...shownKeys, ...built.lines.map(() => undefined), undefined]
		: [
				...top.map(() => undefined),
				...shownKeys,
				undefined,
				'box',
				undefined,
				...hint.map(() => undefined),
			]
	// Whatever the width, no row passes the last column.
	const lines = out
		.slice(0, height)
		.map((line) => ({ ...fitLine(line.spans, columns), ...(line.focus ? { focus: true } : {}) }))
	const cursor = built
		? { x: Math.min(columns - 1, built.cursorX), y: top.length + shown.length + built.replyAt }
		: undefined
	return {
		lines,
		hits: hits.slice(0, height),
		start,
		total: list.length,
		room,
		...(cursor && cursor.y < height ? { cursor } : {}),
	}
}

/** The whole screen: exactly `height` lines, none wider than `width`. */
export function renderAgentsScreen(input: ScreenInput): Line[] {
	return layoutAgentsScreen(input).lines
}

/** Plain text of a line, as the terminal would show it (trailing blanks trimmed). */
export function lineText(line: Line): string {
	return line.spans
		.map((s) => s.text)
		.join('')
		.trimEnd()
}
