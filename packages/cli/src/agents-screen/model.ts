/**
 * The data behind the agents screen, as plain values: workspace, session, then the nodes a
 * session's own process reports (workflows with their agents, agents, teammates, background
 * shell tasks). Pure: no I/O, no clock (the caller passes `now`), nothing drawn here.
 *
 * `buildAgentsModel` joins what the host knows (workspaces, one row per session with its own
 * state) with what each session published about itself (`PeerAgentNode[]` in its live record),
 * bubbles the worst state of a subtree up to its parents, orders the lists by urgency and
 * counts what the header says.
 */

import type { PeerAgentNode } from '@namzu/sdk'
import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'

export type AgentState = PeerAgentNode['state']
export type NodeKind = PeerAgentNode['kind']

/**
 * How bad a state looks on a parent's mark: an error over a question over work in progress over
 * a result nobody has seen over idle over stopped. The worst child sets the colour of its parents.
 */
const SEVERITY: Readonly<Record<AgentState, number>> = {
	failed: 6,
	'needs-you': 5,
	working: 4,
	finished: 3,
	idle: 2,
	stopped: 1,
}

/** The order a list is read in: what wants you first, what failed last. */
const LIST_ORDER: Readonly<Record<AgentState, number>> = {
	'needs-you': 0,
	working: 1,
	finished: 2,
	idle: 3,
	failed: 4,
	stopped: 5,
}

export function worseState(a: AgentState, b: AgentState): AgentState {
	return SEVERITY[b] > SEVERITY[a] ? b : a
}

export interface AgentNode {
	readonly id: string
	readonly kind: NodeKind
	readonly name: string
	readonly detail: string | undefined
	/** What the node itself reported. */
	readonly state: AgentState
	/** The state its mark shows: the worst of its own and its children's. */
	readonly shown: AgentState
	readonly since: number
	readonly children: readonly AgentNode[]
}

export interface SessionRow {
	readonly key: string
	/** The workspace the session belongs to, whichever group draws it. */
	readonly workspaceId: string
	readonly workspaceName: string
	/** Kept at the top in the Pinned group. */
	readonly pinned: boolean
	readonly name: string
	/** What the session reported about itself. */
	readonly state: AgentState
	/** The state its mark shows: the worst of its own and every node under it. */
	readonly shown: AgentState
	/** The session's own words (the question, the last line, the result). */
	readonly detail: string | undefined
	readonly since: number
	readonly nodes: readonly AgentNode[]
	/** Agents and teammates under it that are not finished. */
	readonly agents: number
	/** Whether the tree is folded away; only a session with nodes can be. */
	readonly folded: boolean
}

/** What a group is: a workspace, the Pinned group, or one of the state bands (Needs input, Working, Completed). */
export type GroupKind = 'workspace' | 'pinned' | 'band'

/** How the list is grouped: by workspace, or by what wants the person (state bands). */
export type Grouping = 'workspace' | 'state'

export const PINNED_GROUP = 'group:pinned'

export interface WorkspaceGroup {
	readonly id: string
	/** Absent means a workspace. */
	readonly kind?: GroupKind
	readonly name: string
	readonly path: string
	readonly branch: string | undefined
	readonly ahead: number
	readonly behind: number
	readonly sessions: readonly SessionRow[]
	readonly agents: number
}

export interface StatusCounts {
	readonly needsYou: number
	readonly working: number
	readonly finished: number
	readonly failed: number
}

export interface AgentsModel {
	/** Every group the list draws, in order (Pinned first when there is one). */
	readonly workspaces: readonly WorkspaceGroup[]
	/** How many workspaces there are, whichever way the list is grouped. */
	readonly workspaceCount: number
	readonly counts: StatusCounts
	readonly sessions: number
	/** Agents and teammates that are not finished, over every session. */
	readonly agents: number
}

export interface WorkspaceInput {
	readonly id: string
	readonly name: string
	readonly path: string
	readonly branch?: string
	readonly ahead?: number
	readonly behind?: number
}

export interface SessionInput {
	readonly key: string
	readonly workspaceId: string
	readonly name: string
	readonly state: AgentState
	/** The person stopped its current turn: the row shows it as stopped while its agents stay listed. */
	readonly interrupted?: boolean
	readonly pinned?: boolean
	readonly detail?: string
	readonly since: number
	/** What the session published about its own agents, as read from its record. */
	readonly nodes?: readonly PeerAgentNode[]
}

export interface ModelOptions {
	/** Sessions whose folded state the person chose: true folds, false opens. The rest follow the default. */
	readonly folds?: ReadonlyMap<string, boolean>
	/** Workspaces (the default) or state bands; pinned sessions lead in both. */
	readonly grouping?: Grouping
}

/** An agent or teammate that is still part of the work. */
function isLiveAgent(node: Pick<AgentNode, 'kind' | 'state'>): boolean {
	if (node.kind !== 'agent' && node.kind !== 'teammate') return false
	return node.state === 'working' || node.state === 'needs-you' || node.state === 'idle'
}

/** Rows under one parent: a node whose parent is missing hangs under the session. */
function buildNodes(flat: readonly PeerAgentNode[]): AgentNode[] {
	const ids = new Set(flat.map((n) => n.id))
	const byParent = new Map<string | undefined, PeerAgentNode[]>()
	for (const node of flat) {
		const parent = node.parent !== undefined && ids.has(node.parent) ? node.parent : undefined
		const list = byParent.get(parent) ?? []
		list.push(node)
		byParent.set(parent, list)
	}
	// Every node is built once. A record names its own parents; a cycle (or a node that is its own
	// parent) in a bad one is cut where it is first reached, and its members hang under the session.
	const built = new Set<string>()
	const build = (node: PeerAgentNode): AgentNode => {
		built.add(node.id)
		const children = (byParent.get(node.id) ?? [])
			.filter((child) => !built.has(child.id))
			.map(build)
		let shown = node.state
		for (const child of children) shown = worseState(shown, child.shown)
		return {
			id: node.id,
			kind: node.kind,
			// A record is written by another process: what it says is made one safe line again here.
			name: sanitizeLine(node.name, 80),
			detail: node.detail === undefined ? undefined : sanitizeLine(node.detail, 160),
			state: node.state,
			shown,
			since: node.since,
			children,
		}
	}
	const out: AgentNode[] = []
	for (const node of byParent.get(undefined) ?? []) if (!built.has(node.id)) out.push(build(node))
	for (const node of flat) if (!built.has(node.id)) out.push(build(node))
	return out
}

/** Agents and teammates still part of the work, counted over the rows that were built. */
function countLive(nodes: readonly AgentNode[]): number {
	let n = 0
	for (const node of nodes) {
		if (isLiveAgent(node)) n += 1
		n += countLive(node.children)
	}
	return n
}

function newestFirst<T extends { readonly since: number }>(list: T[]): T[] {
	return list.sort((a, b) => b.since - a.since)
}

export function buildAgentsModel(
	workspaces: readonly WorkspaceInput[],
	sessions: readonly SessionInput[],
	options: ModelOptions = {},
): AgentsModel {
	const rows = new Map<string, SessionRow[]>()
	const workspaceNames = new Map(workspaces.map((ws) => [ws.id, ws.name]))
	for (const input of sessions) {
		// A session that has ended has no agents: what its record last said is not shown.
		const nodes = input.state === 'stopped' ? [] : buildNodes(input.nodes ?? [])
		const own: AgentState =
			input.interrupted === true && input.state !== 'stopped' ? 'stopped' : input.state
		let shown = own
		for (const node of nodes) shown = worseState(shown, node.shown)
		const defaultFolded = !(shown === 'needs-you' || shown === 'working')
		const chosen = options.folds?.get(input.key)
		const row: SessionRow = {
			key: input.key,
			workspaceId: input.workspaceId,
			workspaceName: workspaceNames.get(input.workspaceId) ?? '',
			pinned: input.pinned === true,
			name: sanitizeLine(input.name, 80),
			state: own,
			shown,
			detail: input.detail === undefined ? undefined : sanitizeLine(input.detail, 160),
			since: input.since,
			nodes,
			agents: countLive(nodes),
			folded: nodes.length > 0 && (chosen ?? defaultFolded),
		}
		const list = rows.get(input.workspaceId) ?? []
		list.push(row)
		rows.set(input.workspaceId, list)
	}

	const sorted = (list: SessionRow[]): SessionRow[] =>
		newestFirst([...list]).sort((a, b) => LIST_ORDER[a.shown] - LIST_ORDER[b.shown])
	const pinned = sorted([...rows.values()].flat().filter((row) => row.pinned))
	const unpinned = (list: readonly SessionRow[]): SessionRow[] => list.filter((row) => !row.pinned)

	const groups: WorkspaceGroup[] = workspaces.map((ws) => {
		const own = sorted(unpinned(rows.get(ws.id) ?? []))
		return {
			id: ws.id,
			name: ws.name,
			path: ws.path,
			branch: ws.branch,
			ahead: ws.ahead ?? 0,
			behind: ws.behind ?? 0,
			sessions: own,
			agents: own.reduce((sum, s) => sum + s.agents, 0),
		}
	})
	// A workspace is as urgent as its most urgent session; one with no sessions goes last.
	const urgency = (g: WorkspaceGroup): number =>
		g.sessions.length === 0 ? 99 : Math.min(...g.sessions.map((s) => LIST_ORDER[s.shown]))
	const byWorkspace = groups
		.map((g, index) => ({ g, index }))
		.sort((a, b) => urgency(a.g) - urgency(b.g) || a.index - b.index)
		.map((x) => x.g)

	const synthetic = (
		id: string,
		kind: GroupKind,
		name: string,
		list: SessionRow[],
	): WorkspaceGroup => ({
		id,
		kind,
		name,
		path: '',
		branch: undefined,
		ahead: 0,
		behind: 0,
		sessions: list,
		agents: list.reduce((sum, s) => sum + s.agents, 0),
	})
	const bands: WorkspaceGroup[] = []
	if (options.grouping === 'state') {
		const rest = sorted(unpinned([...rows.values()].flat()))
		const band = (id: string, name: string, keep: (row: SessionRow) => boolean) => {
			const list = rest.filter(keep)
			if (list.length > 0) bands.push(synthetic(`group:${id}`, 'band', name, list))
		}
		band('needs', 'Needs input', (r) => r.shown === 'needs-you')
		band('working', 'Working', (r) => r.shown === 'working')
		band('completed', 'Completed', (r) => r.shown !== 'needs-you' && r.shown !== 'working')
	}
	const ordered: WorkspaceGroup[] = [
		...(pinned.length > 0 ? [synthetic(PINNED_GROUP, 'pinned', 'Pinned', pinned)] : []),
		...(options.grouping === 'state' ? bands : byWorkspace),
	]

	const all = ordered.flatMap((g) => g.sessions)
	const count = (state: AgentState) => all.filter((s) => s.shown === state).length
	return {
		workspaces: ordered,
		workspaceCount: workspaces.length,
		counts: {
			needsYou: count('needs-you'),
			working: count('working'),
			finished: count('finished'),
			failed: count('failed'),
		},
		sessions: all.length,
		agents: ordered.reduce((sum, g) => sum + g.agents, 0),
	}
}

/** `40s`, `4m`, `2h`, `3d`: one unit, the largest that fits. */
export function ageWord(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000))
	if (s < 60) return `${s}s`
	const m = Math.floor(s / 60)
	if (m < 60) return `${m}m`
	const h = Math.floor(m / 60)
	if (h < 24) return `${h}h`
	return `${Math.floor(h / 24)}d`
}

/** A row of the screen's list in reading order, for focus and the footer: what the cursor can stand on. */
export type FocusTarget =
	| { readonly kind: 'workspace'; readonly workspace: WorkspaceGroup }
	| { readonly kind: 'session'; readonly workspace: WorkspaceGroup; readonly session: SessionRow }
	| {
			readonly kind: 'node'
			readonly workspace: WorkspaceGroup
			readonly session: SessionRow
			readonly node: AgentNode
	  }

/** Every row the cursor can stand on, top to bottom; a folded session hides its nodes. */
export function focusOrder(model: AgentsModel, collapsed?: ReadonlySet<string>): FocusTarget[] {
	const out: FocusTarget[] = []
	for (const workspace of model.workspaces) {
		out.push({ kind: 'workspace', workspace })
		if (collapsed?.has(workspace.id)) continue
		for (const session of workspace.sessions) {
			out.push({ kind: 'session', workspace, session })
			if (session.folded) continue
			const walk = (nodes: readonly AgentNode[]) => {
				for (const node of nodes) {
					out.push({ kind: 'node', workspace, session, node })
					walk(node.children)
				}
			}
			walk(session.nodes)
		}
	}
	return out
}
