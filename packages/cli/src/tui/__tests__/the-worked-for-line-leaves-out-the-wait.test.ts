import { describe, expect, it } from 'vitest'

import { settleLine } from '../agent-transcript-rows.js'

const DONE = new Date(2026, 10, 28, 16, 23)

describe('the closing line of a turn that waited on the person', () => {
	it('shows the time worked, which the caller measured without the wait, and does not name the wait', () => {
		const line = settleLine(402_000, [], DONE, undefined, true)
		expect(line).toMatch(/^Worked for 6m 42s · done /)
		expect(line).not.toContain('waited')
	})

	it('says nothing when the duration is hidden', () => {
		expect(settleLine(60_000, [], DONE, undefined, false)).toBeUndefined()
	})
})
