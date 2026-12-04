import type { AcpSessionUpdate } from '@namzu/sdk'
import { expect, it } from 'vitest'
import { MAX_HELD, applyOrdered, hasGap, isInRow, rebase } from './event-order.js'
import { type ThreadState, applyEvent, emptyThread } from './projection.js'
import type { DesktopEvent, PermissionView } from './protocol.js'

const request: PermissionView = {
	id: 'ask-1',
	sessionId: 's',
	projectId: 'p',
	calls: [{ id: 'c1', name: 'shell', input: {}, isDestructive: false }],
}
const chunk = (text: string): AcpSessionUpdate => ({
	kind: 'agent_thought_chunk',
	text,
})
const update = (n: number, value: AcpSessionUpdate): DesktopEvent => ({
	kind: 'update',
	projectId: 'p',
	sessionId: 's',
	update: value,
	revision: n,
})

/** The row main would send for one turn that asks, is answered, and ends. */
const row: DesktopEvent[] = [
	{ kind: 'prompt', sessionId: 's', prompt: 'Do it', revision: 1 },
	update(2, chunk('thinking')),
	{ kind: 'permission', request, revision: 3 },
	{
		kind: 'permission-cleared',
		sessionId: 's',
		requestId: 'ask-1',
		revision: 4,
	},
	update(5, { kind: 'turn_ended', turnId: 't1', stopReason: 'end_turn' }),
	{
		kind: 'state',
		sessionId: 's',
		running: false,
		queued: [],
		revision: 6,
	},
]
const inOrder = (): ThreadState => row.reduce(applyOrdered, emptyThread())

it('ends with no card when the answer arrives ahead of the request it settles', () => {
	// Delivery put the settlement (4) before the card (3).
	let thread = emptyThread()
	for (const event of [row[0], row[1], row[3], row[2], row[4], row[5]] as DesktopEvent[])
		thread = applyOrdered(thread, event)
	expect(thread.permissions).toEqual([])
	expect(hasGap(thread)).toBe(false)
	expect(thread.revision).toBe(6)
})

it('converges on the same screen whatever order the row is handed over in', () => {
	const expected = inOrder()
	const shuffled = [row[4], row[2], row[5], row[0], row[3], row[1]] as DesktopEvent[]
	let thread = emptyThread()
	for (const event of shuffled) thread = applyOrdered(thread, event)
	expect(thread).toEqual(expected)
	expect(thread.running).toBe(false)
	expect(thread.permissions).toEqual([])
})

it('drops an event it already counted, so a replay does not apply it twice', () => {
	const once = inOrder()
	expect(applyOrdered(once, row[2] as DesktopEvent)).toBe(once)
	expect(applyOrdered(once, row[5] as DesktopEvent)).toBe(once)
})

it('keeps what is ahead of a missing event aside and says it is waiting', () => {
	let thread = applyOrdered(emptyThread(), row[0] as DesktopEvent)
	thread = applyOrdered(thread, row[3] as DesktopEvent)
	expect(thread.revision).toBe(1)
	expect(hasGap(thread)).toBe(true)
	// The card for the missing event is not on screen; the settlement waits.
	expect(thread.permissions).toEqual([])
	thread = applyOrdered(thread, row[1] as DesktopEvent)
	thread = applyOrdered(thread, row[2] as DesktopEvent)
	expect(hasGap(thread)).toBe(false)
	expect(thread.revision).toBe(4)
})

it('puts a snapshot under the events buffered while it was read, and applies only the newer ones', () => {
	// The reply to the read overtook the events: it already holds 1-4, the buffer holds 3-6.
	const snapshot = row.slice(0, 4).reduce(applyOrdered, emptyThread())
	expect(snapshot.permissions).toEqual([])
	const settled = rebase(snapshot, undefined, row.slice(2))
	expect(settled).toEqual(inOrder())
	// The old card is not drawn again from the buffered copy of it.
	expect(settled.permissions).toEqual([])
})

it('shows a card that main still holds when the snapshot is read after the stream dropped its settlement', () => {
	// Window saw 1-2 and lost 3-4; main is at 6 and says the card is long gone.
	const stale = row.slice(0, 2).reduce(applyOrdered, emptyThread())
	const withCard = applyOrdered(applyOrdered(stale, row[2] as DesktopEvent), row[4] as DesktopEvent)
	expect(withCard.permissions).toHaveLength(1)
	expect(hasGap(withCard)).toBe(true)
	const rebased = rebase(inOrder(), withCard.held)
	expect(rebased.permissions).toEqual([])
	expect(hasGap(rebased)).toBe(false)
})

it('does not bring back a compaction note from a buffered usage notice the snapshot already settled', () => {
	const usage = (revision: number, compaction: 'started' | 'finished'): DesktopEvent => ({
		kind: 'usage',
		sessionId: 's',
		compaction,
		revision,
	})
	let main = applyOrdered(emptyThread(), usage(1, 'started'))
	main = applyOrdered(main, {
		kind: 'prompt',
		sessionId: 's',
		prompt: 'x',
		revision: 2,
	})
	// Main's snapshot is at 2 and shows no note; the buffer carries the old started notice.
	expect(main.compaction).toBeUndefined()
	const replayed = rebase(main, undefined, [usage(1, 'started')])
	expect(replayed.compaction).toBeUndefined()
	expect(replayed.revision).toBe(2)
})

it('places an outcome that passed its turn’s own updates', () => {
	let thread = applyEvent(emptyThread(), {
		kind: 'prompt',
		sessionId: 's',
		prompt: 'x',
	})
	thread = applyEvent(thread, {
		kind: 'outcome',
		sessionId: 's',
		turnId: 't1',
		verdict: 'checked',
		changed: 2,
	})
	expect(thread.turns[1]?.outcome).toBeUndefined()
	thread = applyEvent(thread, {
		kind: 'update',
		projectId: 'p',
		sessionId: 's',
		update: { kind: 'turn_ended', turnId: 't1', stopReason: 'end_turn' },
	})
	expect(thread.turns[1]?.outcome).toMatchObject({
		verdict: 'checked',
		changed: 2,
	})
	expect(thread.unplacedOutcomes).toEqual({})
})

it('counts only what the transcript applies', () => {
	expect(isInRow({ kind: 'state', sessionId: 's', running: false, queued: [] })).toBe(true)
	expect(isInRow({ kind: 'usage', sessionId: 's' })).toBe(true)
	expect(isInRow({ kind: 'conversation-removed', sessionId: 's' } as DesktopEvent)).toBe(false)
})

it('keeps an event above the snapshot’s number waiting instead of dropping it', () => {
	const main = row.reduce((thread, event) => applyOrdered(thread, event), emptyThread())
	// The window got events 1-2, missed 3, and holds 4-5; a snapshot that only reaches 2 changes nothing.
	let window = applyOrdered(
		applyOrdered(emptyThread(), row[0] as DesktopEvent),
		row[1] as DesktopEvent,
	)
	window = applyOrdered(applyOrdered(window, row[3] as DesktopEvent), row[4] as DesktopEvent)
	expect(window.held?.map((event) => event.revision)).toEqual([4, 5])
	const stale = rebase(window, window.held)
	expect(stale.revision).toBe(2)
	expect(stale.held?.map((event) => event.revision)).toEqual([4, 5])
	// Once the snapshot reaches the missing number, the waiting events apply on top of it.
	const upToDate = rebase({ ...window, revision: 3, held: undefined }, window.held)
	expect(upToDate.revision).toBe(main.revision >= 5 ? 5 : upToDate.revision)
	expect(hasGap(upToDate)).toBe(false)
})

it('at the cap keeps the lowest waiting events, drops none silently, and marks the thread for a read', () => {
	const ev = (n: number): DesktopEvent => update(n, chunk(`c${n}`))
	let thread = emptyThread()
	// Revision 1 never arrives: everything from 2 waits.
	for (let n = 2; n <= MAX_HELD + 1; n++) thread = applyOrdered(thread, ev(n))
	expect(thread.held).toHaveLength(MAX_HELD)
	expect(thread.overflowUpTo).toBeUndefined()
	// One more above the cap: the lowest stay, the thread is marked.
	thread = applyOrdered(thread, ev(MAX_HELD + 2))
	expect(thread.held).toHaveLength(MAX_HELD)
	expect(thread.held?.[0]?.revision).toBe(2)
	expect(thread.overflowUpTo).toBe(MAX_HELD + 2)
	expect(hasGap(thread)).toBe(true)
	// A lower one displaces the highest, never the lowest: 1 and 2 are both missing, 3 is next-but-one.
	let low = emptyThread()
	for (let n = 3; n <= MAX_HELD + 2; n++) low = applyOrdered(low, ev(n))
	low = applyOrdered(low, ev(2))
	expect(low.held).toHaveLength(MAX_HELD)
	expect(low.held?.[0]?.revision).toBe(2)
	expect(low.held?.at(-1)?.revision).toBe(MAX_HELD + 1)
	expect(low.overflowUpTo).toBe(MAX_HELD + 2)
	// The missing number arrives: everything drains and the mark goes.
	low = applyOrdered(low, ev(1))
	expect(low.revision).toBe(MAX_HELD + 1)
	// The one that did not fit is still missing, so the thread still asks for a read.
	expect(hasGap(low)).toBe(true)
	expect(low.overflowUpTo).toBe(MAX_HELD + 2)
	low = applyOrdered(low, ev(MAX_HELD + 2))
	expect(hasGap(low)).toBe(false)
	expect(low.overflowUpTo).toBeUndefined()
	// The snapshot supersedes: the mark goes with it.
	const fresh = rebase(
		{ ...emptyThread(), revision: MAX_HELD + 2, overflowUpTo: MAX_HELD + 2 },
		thread.held,
	)
	expect(fresh.overflowUpTo).toBeUndefined()
	expect(hasGap(fresh)).toBe(false)
})

it('a dropped event keeps the thread gapped until a snapshot or an event reaches it', () => {
	const ev = (n: number): DesktopEvent => update(n, chunk(`c${n}`))
	// Held 10..2009 (the cap), 2010 dropped.
	let thread: ThreadState = { ...emptyThread(), revision: 8 }
	for (let n = 10; n <= 2010; n++) thread = applyOrdered(thread, ev(n))
	expect(thread.held).toHaveLength(MAX_HELD)
	expect(thread.overflowUpTo).toBe(2010)
	// A snapshot at 2005 drains the held events 2006..2009 but does not reach 2010.
	const snapshot: ThreadState = {
		...emptyThread(),
		revision: 2005,
		overflowUpTo: thread.overflowUpTo,
	}
	const rebased = rebase(snapshot, thread.held)
	expect(rebased.revision).toBe(2009)
	expect(rebased.held).toBeUndefined()
	expect(hasGap(rebased)).toBe(true)
	// A snapshot or the event itself closes it.
	expect(hasGap(applyOrdered(rebased, ev(2010)))).toBe(false)
	expect(hasGap(rebase({ ...emptyThread(), revision: 2010 }, undefined))).toBe(false)
})
