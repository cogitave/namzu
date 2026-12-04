import { type ThreadState, applyEvent } from './projection.js'
import type { DesktopEvent } from './protocol.js'

/**
 * Main stamps every event of a conversation with the next number in a row (see `Operator.emit`).
 * A window that applies them in that order shows what main shows. One that sees a number ahead of
 * the next has missed something, or been handed it out of turn: the event waits in `thread.held`
 * and the window re-reads main's snapshot, which carries the number it follows.
 */
export const MAX_HELD = 2000

/**
 * Events about a conversation that the transcript never draws: a window handles them (the list of
 * conversations, a removal) and does not apply them to the thread, so they take no place in its row.
 */
export function isInRow(event: DesktopEvent): boolean {
	return (
		event.kind !== 'conversation-updated' &&
		event.kind !== 'conversation-removed' &&
		event.kind !== 'background-work-status'
	)
}

/** A versioned event is the next one, one already counted, or one ahead of the next. */
export function applyOrdered(thread: ThreadState, event: DesktopEvent): ThreadState {
	const revision = event.revision
	// Events outside a conversation's row (no number) stand on their own.
	if (revision === undefined) return applyEvent(thread, event)
	if (revision <= thread.revision) return thread
	if (revision === thread.revision + 1) return settle(drainHeld(applyEvent(thread, event)))
	const held = thread.held ?? []
	if (held.some((item) => item.revision === revision)) return thread
	if (held.length >= MAX_HELD) {
		// The lowest waiting events are the ones the next apply needs first, so they stay. One above the
		// cap is not kept: the thread is marked, and the snapshot read it asks for carries that event.
		const highest = held[held.length - 1]?.revision ?? 0
		if (revision > highest)
			return { ...thread, overflowUpTo: Math.max(thread.overflowUpTo ?? 0, revision) }
		const next = [...held, event].sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
		// The displaced highest event is the one not kept.
		const dropped = next[MAX_HELD]?.revision ?? highest
		return {
			...thread,
			held: next.slice(0, MAX_HELD),
			overflowUpTo: Math.max(thread.overflowUpTo ?? 0, dropped),
		}
	}
	const next = [...held, event].sort((a, b) => (a.revision ?? 0) - (b.revision ?? 0))
	return { ...thread, held: next }
}

function drainHeld(thread: ThreadState): ThreadState {
	let current = thread
	while (current.held?.length) {
		const [first, ...rest] = current.held
		const revision = first?.revision ?? 0
		if (revision > current.revision + 1) break
		const { held: _held, ...open } = current
		current = { ...open, ...(rest.length ? { held: rest } : {}) }
		if (first && revision > current.revision) current = applyEvent(current, first)
	}
	return current
}

/** The mark of a dropped event goes once the thread has reached it. */
function settle(thread: ThreadState): ThreadState {
	if (thread.overflowUpTo !== undefined && thread.revision >= thread.overflowUpTo) {
		const { overflowUpTo: _overflow, ...open } = thread
		return open
	}
	return thread
}

/** Whether this thread is waiting on an event it has not got, so its snapshot should be re-read. */
export function hasGap(thread: ThreadState | undefined): boolean {
	if (!thread) return false
	if ((thread.held?.length ?? 0) > 0) return true
	return thread.overflowUpTo !== undefined && thread.overflowUpTo > thread.revision
}

/**
 * A snapshot of main's thread replaces what the window had (a mark for a dropped event stays on it
 * until the snapshot or an event reaches that number); the events it kept waiting (and any
 * that were buffered while the snapshot was read) go through the same order on top of it.
 */
export function rebase(
	snapshot: ThreadState,
	waiting: readonly DesktopEvent[] | undefined,
	replay: readonly DesktopEvent[] = [],
): ThreadState {
	const { held: _held, ...base } = snapshot
	let current: ThreadState = base
	for (const event of [...(waiting ?? []), ...replay]) current = applyOrdered(current, event)
	return settle(current)
}
