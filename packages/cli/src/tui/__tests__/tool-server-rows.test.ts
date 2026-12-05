import { expect, it } from 'vitest'

import { toolServerRows } from '../tool-server-rows.js'

it('follows a settled tool server row with its tool name warnings', () => {
	const warning = 'MCP server "s" exposes tool "a.b" as "a_b".'
	const rows = toolServerRows('s', {
		connected: [{ name: 's', toolCount: 1, tools: ['mcp__s__a_b'], nameWarnings: [warning] }],
		failed: [],
	})
	expect(rows).toHaveLength(2)
	expect(rows[1]).toEqual({ level: 'warning', text: warning })
	expect(toolServerRows('other', { connected: [], failed: [] })).toEqual([])
})
