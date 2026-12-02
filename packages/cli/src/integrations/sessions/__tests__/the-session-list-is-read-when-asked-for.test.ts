import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { recordTurn } from '../../../__fixtures__/session-log.js'
import { closeSessions, listRecent, openSessions, startConversation } from '../store.js'

/**
 * The terminal opens the index without reading any session log; the list is read
 * the first time something asks for it, and a conversation started before that
 * is neither lost nor listed twice.
 */

const said = (role: 'user' | 'assistant', content: string) => ({ role, content }) as never

describe('opening sessions on demand', () => {
	it('does no catch-up at open, and the first list reads every earlier conversation', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-ondemand-'))
		const stateRoot = mkdtempSync(join(tmpdir(), 'namzu-ondemand-home-'))
		const first = await openSessions(cwd, { stateRoot })
		const earlier = await startConversation(first)
		await recordTurn(first, earlier, [said('user', 'hello'), said('assistant', 'Hi there.')])
		closeSessions(first)

		const second = await openSessions(cwd, { stateRoot, syncOnDemand: true })
		try {
			expect(second.index.syncPending).toBe(true)
			const rows = await listRecent(second)
			expect(rows.map((row) => row.id)).toEqual([earlier])
			expect(second.index.syncPending).toBe(false)
		} finally {
			closeSessions(second)
		}
	})

	it('a conversation started before the first list is listed once', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-ondemand-'))
		const stateRoot = mkdtempSync(join(tmpdir(), 'namzu-ondemand-home-'))
		const s = await openSessions(cwd, { stateRoot, syncOnDemand: true })
		try {
			const id = await startConversation(s)
			await recordTurn(s, id, [said('user', 'hello'), said('assistant', 'Hi there.')])
			expect(s.index.syncPending).toBe(true)
			const rows = await listRecent(s)
			expect(rows.map((row) => row.id)).toEqual([id])
		} finally {
			closeSessions(s)
		}
	})
})
