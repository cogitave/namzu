import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { epoch1Reads } from './epoch-1-session-reader.js'

/**
 * The compatibility tests hold this engine's log to a copy of the older
 * engine's real reader. The copy is only worth that if it is the older engine's
 * code, so it is checked against the commit it names, and against its own
 * recorded digests where the commit is not in the checkout (a shallow clone).
 */
describe('the older engine reader copy', () => {
	it('is what its commit holds and has not been edited since it was generated', () => {
		const script = fileURLToPath(
			new URL('../../../../scripts/generate-epoch-1-reader.mjs', import.meta.url),
		)
		const out = execFileSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
		expect(out).toContain('The reader copy matches')
	})

	it('refuses an unknown record type unless it says it may be skipped', async () => {
		const base = {
			v: 1,
			id: '0192f3a1-7c4e-7b2d-8a53-1e9c4d6b7f08',
			sessionId: '3b6e9a2d-8c47-4a4e-9c88-3fbe5d5a9b01',
			seq: 3,
			ts: '2026-12-03T00:00:00.000Z',
			prev: { seq: 2, offset: 120, length: 80, sha256: 'a'.repeat(64) },
			gen: 1,
			type: 'turn_started',
		}
		expect((await epoch1Reads({ ...base, type: 'not_known' })).ok).toBe(false)
		expect((await epoch1Reads({ ...base, type: 'not_known', ignorable: true })).ok).toBe(true)
	})
})
