import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { resolveNamzuHome } from '@namzu/sdk'

export const WORKSPACES_FILE = 'workspaces.json'
/** The file this feature kept its layout in before it was renamed; read once, never written or removed. */
export const LEGACY_SPACES_FILE = 'spaces.json'

/** One session as it is kept between runs. */
export interface SavedSession {
	readonly label: string
	/** The conversation, once it has one; the session resumes it when opened. */
	readonly conversationId?: string
	/** The label of the non-usual account the session was on. */
	readonly account?: string
	/** The account id picked when it started, for a session with no conversation yet. */
	readonly pickedAccount?: string
	/** Kept at the top of the agents screen. */
	readonly pinned?: true
}

/** A pane tree as kept: a split with its direction, ratio and two children, or one session. */
export type SavedNode =
	| { readonly session: SavedSession }
	| {
			readonly split: 'side' | 'stack'
			readonly ratio: number
			readonly a: SavedNode
			readonly b: SavedNode
	  }

export interface SavedTab {
	/** The name the user gave the tab; without one it shows its number. */
	readonly name?: string
	readonly tree: SavedNode
	/** Which pane has focus, counted left to right and top to bottom. */
	readonly focus?: number
	readonly zoomed?: boolean
}

export interface SavedWorkspace {
	readonly name: string
	readonly cwd: string
	readonly lastAccount?: string
	readonly tabs: readonly SavedTab[]
	/** The tab shown when the workspace is opened. */
	readonly activeTab?: number
}

/** The sidebar choices kept with the layout. */
export interface SavedSidebar {
	readonly collapsed?: boolean
	/** The full sidebar's width, rule included. */
	readonly width?: number
	/** The share of its height the workspaces section takes. */
	readonly split?: number
	/** How the agents section is ordered. */
	readonly order?: 'grouped' | 'priority'
}

/** The layout `namzu workspaces` restores: workspaces with their tabs and pane trees, and where focus was. */
export interface SavedLayout {
	readonly version: 3
	readonly workspaces: readonly SavedWorkspace[]
	/** The workspace that was shown. */
	readonly focus?: { readonly workspace: number }
	readonly sidebar?: SavedSidebar
	/** The agents screen's own choices. */
	readonly agents?: { readonly grouping?: 'workspace' | 'state' }
}

/** The largest tree read back, so a damaged file cannot ask for an absurd layout. */
const MAX_PANES_PER_TAB = 64
const MAX_DEPTH = 32

export interface WorkspacesStore {
	load(): SavedLayout | undefined
	save(layout: SavedLayout): void
}

export function workspacesFilePath(env: NodeJS.ProcessEnv): string {
	return join(resolveNamzuHome({ env }), WORKSPACES_FILE)
}

/** Where an install from before the rename kept its layout. */
export function legacySpacesFilePath(env: NodeJS.ProcessEnv): string {
	return join(resolveNamzuHome({ env }), LEGACY_SPACES_FILE)
}

function text(value: unknown, max = 512): string | undefined {
	return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined
}

function index(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function readSession(raw: unknown): SavedSession | undefined {
	if (typeof raw !== 'object' || raw === null) return undefined
	const session = raw as Record<string, unknown>
	const label = text(session.label, 256)
	if (!label) return undefined
	const conversationId = text(session.conversationId, 128)
	const account = text(session.account, 128)
	const pickedAccount = text(session.pickedAccount, 128)
	return {
		label,
		...(session.pinned === true ? { pinned: true as const } : {}),
		...(conversationId ? { conversationId } : {}),
		...(account ? { account } : {}),
		...(pickedAccount ? { pickedAccount } : {}),
	}
}

function readNode(raw: unknown, budget: { left: number }, depth: number): SavedNode | undefined {
	if (typeof raw !== 'object' || raw === null || depth > MAX_DEPTH) return undefined
	const node = raw as Record<string, unknown>
	if (node.split === undefined) {
		if (budget.left <= 0) return undefined
		const session = readSession(node.session)
		if (!session) return undefined
		budget.left--
		return { session }
	}
	if (node.split !== 'side' && node.split !== 'stack') return undefined
	const a = readNode(node.a, budget, depth + 1)
	const b = readNode(node.b, budget, depth + 1)
	// A half that cannot be read leaves the other to fill the room.
	if (!a || !b) return a ?? b
	const ratio =
		typeof node.ratio === 'number' && Number.isFinite(node.ratio)
			? Math.max(0.1, Math.min(0.9, node.ratio))
			: 0.5
	return { split: node.split, ratio, a, b }
}

function countPanes(node: SavedNode): number {
	return 'session' in node ? 1 : countPanes(node.a) + countPanes(node.b)
}

/** Version 1 kept a flat list of sessions per space (a workspace today); each becomes a tab of its own, in the same order. */
function migrateV1(body: Record<string, unknown>): SavedLayout | undefined {
	if (!Array.isArray(body.spaces)) return undefined
	const focus =
		typeof body.focus === 'object' && body.focus !== null
			? (body.focus as Record<string, unknown>)
			: undefined
	const oldWorkspace = index(focus?.space)
	const oldSession = index(focus?.session)
	const workspaces: SavedWorkspace[] = []
	let focused: number | undefined
	body.spaces.forEach((item, workspaceIndex) => {
		if (typeof item !== 'object' || item === null) return
		const workspace = item as Record<string, unknown>
		const cwd = text(workspace.cwd, 4096)
		const name = text(workspace.name, 256)
		if (!cwd || !name || !Array.isArray(workspace.sessions)) return
		const tabs: SavedTab[] = []
		let active: number | undefined
		workspace.sessions.forEach((entry, at) => {
			const session = readSession(entry)
			if (!session) return
			if (workspaceIndex === oldWorkspace && at === oldSession) active = tabs.length
			tabs.push({ tree: { session } })
		})
		if (tabs.length === 0) return
		if (active !== undefined) focused = workspaces.length
		const lastAccount = text(workspace.lastAccount, 128)
		workspaces.push({
			name,
			cwd,
			...(lastAccount ? { lastAccount } : {}),
			tabs,
			...(active !== undefined ? { activeTab: active } : {}),
		})
	})
	if (workspaces.length === 0) return undefined
	return {
		version: 3,
		workspaces,
		...(focused !== undefined ? { focus: { workspace: focused } } : {}),
	}
}

function readSidebar(raw: unknown): SavedSidebar | undefined {
	if (typeof raw !== 'object' || raw === null) return undefined
	const body = raw as Record<string, unknown>
	const width =
		typeof body.width === 'number' && Number.isFinite(body.width)
			? Math.max(18, Math.min(36, Math.round(body.width)))
			: undefined
	const split =
		typeof body.split === 'number' && Number.isFinite(body.split)
			? Math.max(0.1, Math.min(0.9, body.split))
			: undefined
	const saved: SavedSidebar = {
		...(body.collapsed === true ? { collapsed: true } : {}),
		...(width !== undefined ? { width } : {}),
		...(split !== undefined ? { split } : {}),
		...(body.order === 'grouped' || body.order === 'priority' ? { order: body.order } : {}),
	}
	return Object.keys(saved).length > 0 ? saved : undefined
}

/**
 * A layout read from disk, keeping what is well formed and dropping the rest.
 * Version 1 files (a flat list of sessions per space) and version 2 files (the layout before the
 * rename, kept under `spaces`) are migrated.
 */
export function parseLayout(raw: unknown): SavedLayout | undefined {
	if (typeof raw !== 'object' || raw === null) return undefined
	const body = raw as Record<string, unknown>
	if (body.version === 1) return migrateV1(body)
	// Version 2 is the file from before the rename: the same shape under `spaces` and `focus.space`.
	const legacy = body.version === 2
	const list = legacy ? body.spaces : body.workspaces
	if ((body.version !== 3 && !legacy) || !Array.isArray(list)) return undefined
	const workspaces: SavedWorkspace[] = []
	for (const item of list) {
		if (typeof item !== 'object' || item === null) continue
		const workspace = item as Record<string, unknown>
		const cwd = text(workspace.cwd, 4096)
		const name = text(workspace.name, 256)
		if (!cwd || !name || !Array.isArray(workspace.tabs)) continue
		const tabs: SavedTab[] = []
		for (const entry of workspace.tabs) {
			if (typeof entry !== 'object' || entry === null) continue
			const tab = entry as Record<string, unknown>
			const tree = readNode(tab.tree, { left: MAX_PANES_PER_TAB }, 0)
			if (!tree) continue
			const tabName = text(tab.name, 256)
			const focus = index(tab.focus)
			tabs.push({
				...(tabName ? { name: tabName } : {}),
				tree,
				...(focus !== undefined && focus < countPanes(tree) ? { focus } : {}),
				...(tab.zoomed === true && countPanes(tree) > 1 ? { zoomed: true } : {}),
			})
		}
		if (tabs.length === 0) continue
		const lastAccount = text(workspace.lastAccount, 128)
		const active = index(workspace.activeTab)
		workspaces.push({
			name,
			cwd,
			...(lastAccount ? { lastAccount } : {}),
			tabs,
			...(active !== undefined && active < tabs.length ? { activeTab: active } : {}),
		})
	}
	if (workspaces.length === 0) return undefined
	const focus =
		typeof body.focus === 'object' && body.focus !== null
			? (body.focus as Record<string, unknown>)
			: undefined
	const fs = index(legacy ? focus?.space : focus?.workspace)
	const sidebar = readSidebar(body.sidebar)
	const agentsBody =
		typeof body.agents === 'object' && body.agents !== null
			? (body.agents as Record<string, unknown>)
			: undefined
	const grouping =
		agentsBody?.grouping === 'workspace' || agentsBody?.grouping === 'state'
			? agentsBody.grouping
			: undefined
	return {
		version: 3,
		workspaces,
		...(grouping ? { agents: { grouping } } : {}),
		...(fs !== undefined && workspaces[fs] !== undefined ? { focus: { workspace: fs } } : {}),
		...(sidebar ? { sidebar } : {}),
	}
}

/**
 * The layout file under the Namzu home: private to the user, replaced whole so a crash never leaves half of it.
 *
 * When `path` does not exist yet and `legacyPath` does, the older file is read, converted and
 * written to `path`. The older file is left exactly as it was, so a build from before the rename
 * keeps working against it.
 */
export function fileStore(
	path: string,
	say?: (message: string) => void,
	legacyPath?: string,
): WorkspacesStore {
	// A file written by a newer Namzu is never overwritten by this one.
	let foreign = false
	const read = (
		from: string,
		known: readonly number[],
		primary: boolean,
	): SavedLayout | undefined => {
		const raw: unknown = JSON.parse(readFileSync(from, 'utf8'))
		const version =
			typeof raw === 'object' && raw !== null ? (raw as { version?: unknown }).version : undefined
		if (typeof version === 'number' && !known.includes(version)) {
			if (primary) {
				if (!foreign) {
					foreign = true
					say?.(
						`The saved workspaces layout at ${from} was written by a newer version of Namzu. It is left as it is, and this run starts with an empty layout that will not be saved.`,
					)
				}
			} else {
				// The older file cannot be read, but it does not stop the new file from being written.
				say?.(
					`The saved workspaces layout at ${from} was written by a newer version of Namzu. It is left as it is, and this run starts with an empty layout.`,
				)
			}
			return undefined
		}
		return parseLayout(raw)
	}
	const store: WorkspacesStore = {
		load() {
			let missing = false
			try {
				return read(path, [3], true)
			} catch (error) {
				missing = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
			}
			if (!missing || legacyPath === undefined) return undefined
			try {
				const converted = read(legacyPath, [1, 2], false)
				if (converted) store.save(converted)
				return converted
			} catch {
				return undefined
			}
		},
		save(layout) {
			if (foreign) return
			const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
			try {
				mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
				writeFileSync(temp, `${JSON.stringify(layout, null, '\t')}\n`, {
					mode: 0o600,
				})
				chmodSync(temp, 0o600)
				renameSync(temp, path)
			} catch {
				// Not being able to remember the layout must never stop a session.
				try {
					rmSync(temp, { force: true })
				} catch {
					// Nothing left to remove.
				}
			}
		},
	}
	return store
}
