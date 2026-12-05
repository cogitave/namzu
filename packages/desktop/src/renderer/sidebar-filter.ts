import {
	type ConversationGlyphKind,
	conversationThreadGlyph,
} from '../shared/conversation-status.js'
import type { ThreadState } from '../shared/projection.js'
import type { ConversationView } from '../shared/protocol.js'
import type { SidebarFilter } from '../shared/sidebar-sections.js'

const priority: Record<ConversationGlyphKind, number> = {
	permission: 0,
	question: 1,
	running: 2,
	error: 3,
	unread: 4,
	idle: 5,
}

export const filterLabels: Record<SidebarFilter, string> = {
	all: 'All',
	'needs-you': 'Needs you',
	running: 'Running',
}

export const nextSidebarFilter: Record<SidebarFilter, SidebarFilter> = {
	all: 'needs-you',
	'needs-you': 'running',
	running: 'all',
}

export function filterSidebarRows(
	rows: readonly ConversationView[],
	filter: Exclude<SidebarFilter, 'all'>,
	threads: Readonly<Record<string, ThreadState>>,
	unread?: ReadonlySet<string>,
): ConversationView[] {
	return rows
		.map((row) => {
			const { kind } = conversationThreadGlyph(threads[row.id], unread?.has(row.id) ?? false)
			return { row, kind }
		})
		.filter(({ kind }) => (filter === 'running' ? kind === 'running' : kind !== 'idle'))
		.sort((a, b) => priority[a.kind] - priority[b.kind])
		.map(({ row }) => row)
}

export interface SidebarSelection {
	ids: ReadonlySet<string>
	anchor?: string
}

export function selectSidebarRow(
	state: SidebarSelection,
	id: string,
	range?: readonly string[],
): SidebarSelection {
	const ids = new Set(state.ids)
	const start = state.anchor ? (range?.indexOf(state.anchor) ?? -1) : -1
	const end = range?.indexOf(id) ?? -1
	if (range && start >= 0 && end >= 0 && start !== end) {
		for (const row of range.slice(Math.min(start, end), Math.max(start, end) + 1)) ids.add(row)
	} else if (ids.has(id)) ids.delete(id)
	else ids.add(id)
	return { ids, anchor: id }
}
