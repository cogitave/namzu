import { describe, expect, it } from 'vitest'

import { mergeTuiConfig } from './load.js'

describe('tui.notifications from a project layer', () => {
	it('never lets a project switch on model-authored notices', () => {
		const merged = mergeTuiConfig(
			undefined,
			{ notifications: ['turn-settled', 'agent-message'] },
			true,
		)
		expect(merged.notifications).toEqual(['turn-settled'])
	})

	it('keeps agent-message from the operator layer', () => {
		const merged = mergeTuiConfig(undefined, { notifications: ['agent-message'] }, false)
		expect(merged.notifications).toEqual(['agent-message'])
	})
})
