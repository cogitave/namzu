import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { recordTurn } from '../../../__fixtures__/session-log.js'
import { loadEarlierPrompts } from '../../../tui/cross-session-history.js'
import { closeSessions, openSessions, startConversation } from '../store.js'

/**
 * The first start in a project seeds the box's prompt history from the project's
 * earlier conversations. That seed reads the project's own newest logs; it must not
 * be what catches the session index up with every log in the home.
 */

const said = (role: 'user' | 'assistant', content: string) => ({ role, content }) as never

describe('the first start in a project', () => {
	it('seeds earlier prompts and leaves the session list unread', async () => {
		const cwd = mkdtempSync(join(tmpdir(), 'namzu-seed-'))
		const stateRoot = mkdtempSync(join(tmpdir(), 'namzu-seed-home-'))
		const earlier = await openSessions(cwd, { stateRoot })
		const old = await startConversation(earlier)
		await recordTurn(earlier, old, [said('user', 'an earlier question'), said('assistant', 'ok')])
		closeSessions(earlier)

		const sessions = await openSessions(cwd, { stateRoot })
		try {
			expect(sessions.index.syncPending).toBe(true)
			const now = await startConversation(sessions)
			const lines = await loadEarlierPrompts({
				sessions,
				sessionId: now,
				startedAt: Date.now() + 1000,
			})
			expect(lines).toContain('an earlier question')
			expect(sessions.index.syncPending).toBe(true)
		} finally {
			closeSessions(sessions)
		}
	})
})
