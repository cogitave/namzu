import { expect, it } from 'vitest'
import { emptyThread } from '../shared/projection.js'
import type { PermissionView } from '../shared/protocol.js'
import { applyClosedTabEvent } from './closed-tab.js'

const request: PermissionView = {
	id: 'ask-1',
	sessionId: 's',
	projectId: 'p',
	calls: [{ id: 'c1', name: 'shell', input: {}, isDestructive: false }],
}

it('keeps an approval that came while the tab was closed, so the sidebar says it waits', () => {
	const thread = applyClosedTabEvent(emptyThread(), { kind: 'permission', request, revision: 9 })
	expect(thread.permissions).toHaveLength(1)
	// Not the whole row: the tab reads main again when it opens.
	expect(thread.revision).toBe(0)
})

it('drops an approval that was answered or withdrawn while the tab was closed', () => {
	let thread = applyClosedTabEvent(emptyThread(), { kind: 'permission', request })
	thread = applyClosedTabEvent(thread, {
		kind: 'permission-cleared',
		sessionId: 's',
		requestId: 'ask-1',
	})
	expect(thread.permissions).toEqual([])
})

it('leaves no approval behind when the reply ends', () => {
	let thread = applyClosedTabEvent(emptyThread(), { kind: 'permission', request })
	thread = applyClosedTabEvent(thread, {
		kind: 'state',
		sessionId: 's',
		running: false,
		queued: [],
	})
	expect(thread.permissions).toEqual([])
})
