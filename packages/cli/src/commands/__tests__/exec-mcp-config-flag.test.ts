import { describe, expect, it } from 'vitest'

import { launchMcpServers, parseExecFlags } from '../exec-flags.js'

describe('--mcp-config', () => {
	it('is repeatable and keeps each path', () => {
		const flags = parseExecFlags(['--mcp-config', 'a.json', '--mcp-config=b.json', 'do it'])
		expect(flags.mcpConfigs).toEqual(['a.json', 'b.json'])
		expect(flags.rest).toEqual(['do it'])
		expect(flags.unknown).toEqual([])
	})

	it('is empty by default', () => {
		expect(parseExecFlags(['hello']).mcpConfigs).toEqual([])
	})
})

describe('--mcp-config under plugins.disableLaunchSources', () => {
	const configured = { kept: { command: 'node', args: ['kept.js'] } }

	it('is refused when the switch is set and a file is named', () => {
		expect(launchMcpServers(configured, ['a.json'], false, true)).toEqual({
			error: '--mcp-config is turned off by your organization settings.',
		})
		expect(launchMcpServers(configured, ['a.json'], true, true)).toHaveProperty('error')
	})

	it('still lets the configured servers start, and --strict-mcp-config alone narrow them', () => {
		expect(launchMcpServers(configured, [], false, true)).toEqual({ servers: configured })
		expect(launchMcpServers(configured, [], true, true)).toEqual({ servers: {} })
	})

	it('changes nothing when the switch is off', () => {
		expect(launchMcpServers(configured, [], false, false)).toEqual({ servers: configured })
	})
})
