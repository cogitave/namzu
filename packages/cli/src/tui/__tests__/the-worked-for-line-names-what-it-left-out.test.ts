import { describe, expect, it } from 'vitest'

import { settleLine } from '../agent-transcript-rows.js'

const DONE = new Date(2026, 10, 28, 16, 23)

describe('the closing line of a turn that waited on the person', () => {
	it('says how long the wait was, because the time worked leaves it out', () => {
		const line = settleLine(402_000, [], DONE, undefined, true, 240_000)
		expect(line).toMatch(/^Worked for 6m 42s · waited 4m 0s for you · done /)
	})

	it('keeps a short wait out of the line, and says nothing of one that did not happen', () => {
		expect(settleLine(60_000, [], DONE, undefined, true, 4_000)).not.toContain('waited')
		expect(settleLine(60_000, [], DONE, undefined, true)).not.toContain('waited')
	})

	it('puts the wait beside the time worked when the turn delegated too', () => {
		const line = settleLine(
			90_000,
			[{ status: 'completed' } as never],
			DONE,
			undefined,
			true,
			30_000,
		)
		expect(line).toMatch(/^Worked for 1m 30s · waited 30s for you · done .* · 1 agent/)
	})

	it('names no wait when the duration is hidden', () => {
		expect(settleLine(60_000, [], DONE, undefined, false, 60_000)).toBeUndefined()
	})
})
