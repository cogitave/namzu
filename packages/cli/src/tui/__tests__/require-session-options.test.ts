import { describe, expect, it } from 'vitest'

import { requireSessionOptions } from '../require-session-options.js'
import type { TuiContext } from '../types.js'

const base: TuiContext = { cwd: '/w', version: '0', rules: [] }

describe('requireSessionOptions', () => {
	it('refuses a hand-built context that carries saved settings but no sessionOptions', () => {
		expect(() => requireSessionOptions({ ...base, mcpServers: {} })).toThrow(/mcpServers/)
		expect(() => requireSessionOptions({ ...base, hooks: {} })).toThrow(/no sessionOptions/)
	})

	it('accepts a context with sessionOptions, a bare one, and a Pal conversation', () => {
		expect(() => requireSessionOptions({ ...base, hooks: {}, sessionOptions: {} })).not.toThrow()
		expect(() => requireSessionOptions(base)).not.toThrow()
		expect(() => requireSessionOptions({ ...base, palId: 'p', memory: {} })).not.toThrow()
	})
})
