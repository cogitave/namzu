import { type ThreadState, applyEvent } from '../shared/projection.js'
import type { DesktopEvent } from '../shared/protocol.js'

/**
 * What a conversation whose tab is closed keeps of the events it still gets:
 * whether it is running, how full it is, and which approvals wait on the person (the sidebar
 * says "waiting on you" from them, so a card that came or went while the tab was closed must
 * count). The ring is then right when the
 * conversation is opened again. A turn that ends takes a compaction note with
 * it, so a closed tab never reopens on a stale "Shortening the conversation".
 */
export function applyClosedTabEvent(thread: ThreadState, event: DesktopEvent): ThreadState {
	// What is kept here is not the whole row, so the thread's place in it stays where it was and
	// opening the tab reads main again.
	if (event.kind === 'usage' || event.kind === 'permission' || event.kind === 'permission-cleared')
		return applyEvent(thread, { ...event, revision: undefined })
	if (event.kind === 'state')
		return {
			...thread,
			running: event.running,
			// A reply that is over has nothing left waiting on an answer.
			...(event.running ? {} : { compaction: undefined, permissions: [] }),
		}
	return thread
}
