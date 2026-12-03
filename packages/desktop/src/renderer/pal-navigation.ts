import type { ConversationView, ProjectView } from '../shared/protocol.js'
import { compareConversationRecency } from './conversation-order.js'

/** Tracks whether a Pal conversation catalogue may have changed since its read. */
export class PalCatalogueActivity {
	private readonly revisions = new Map<string, number>()
	private readonly confirmed = new Map<string, number>()

	changed(palId: string): void {
		this.revisions.set(palId, (this.revisions.get(palId) ?? 0) + 1)
	}

	ticket(palId: string): number {
		return this.revisions.get(palId) ?? 0
	}

	confirm(palId: string, ticket: number): boolean {
		if (ticket !== this.ticket(palId)) return false
		this.confirmed.set(palId, ticket)
		return true
	}

	current(palId: string): boolean {
		return this.ticket(palId) === (this.confirmed.get(palId) ?? 0)
	}

	/** Targeting a removed tab requires an actual catalogue read, not initial freshness. */
	confirmedCurrent(palId: string): boolean {
		return this.confirmed.get(palId) === this.ticket(palId)
	}
}

/** Resolves a navigation target; canonical opening still establishes pane ownership. */
export function latestPalConversation(
	palId: string,
	projects: readonly ProjectView[],
	conversations: readonly ConversationView[],
): ConversationView | undefined {
	const matching = projects.filter(
		(item) => item.palId === palId && item.trusted && item.status === 'ready',
	)
	if (matching.length !== 1) return
	const project = matching[0]
	if (!project) return
	return conversations
		.filter((item) => item.palId === palId && item.projectId === project.id)
		.sort(compareConversationRecency)[0]
}

/** Successful project reads replace their catalogue; unread projects retain their rows. */
export function mergeConversationCatalogues(
	current: readonly ConversationView[],
	refreshedRows: readonly ConversationView[],
	refreshedProjectIds: readonly string[],
): ConversationView[] {
	const refreshed = new Set(refreshedProjectIds)
	const merged = [
		...refreshedRows.filter((row) => refreshed.has(row.projectId)),
		...current.filter((row) => !refreshed.has(row.projectId)),
	]
	// Nothing read and nothing dropped: the catalogue is the same one. A new array here is a state
	// change that renders again, and the listing that follows every render reads nothing again, so
	// it would answer with another new array without end.
	return merged.length === current.length && merged.every((row, index) => row === current[index])
		? (current as ConversationView[])
		: merged
}

/** Sidebar revisits use the same admitted, pane-owned route as its open tab. */
export function warmPalConversation(
	palId: string,
	projects: readonly ProjectView[],
	conversations: readonly ConversationView[],
	tabs: readonly string[],
	isAdmitted: (view: ConversationView) => boolean,
): ConversationView | undefined {
	const latest = latestPalConversation(palId, projects, conversations)
	// Do not substitute an older open tab for the latest conversation, adopt a
	// different pane's session, or revive a retired connection/choice admission.
	return latest && tabs.includes(latest.id) && isAdmitted(latest) ? latest : undefined
}
