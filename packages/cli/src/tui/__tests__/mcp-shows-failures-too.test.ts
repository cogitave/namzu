import { describe, expect, it } from 'vitest'

import { widthOf } from '../fullscreen/cells.js'
import { renderMcp } from '../slashCommands.js'

/**
 * A tool server that failed is indistinguishable, from the inside, from one
 * nobody configured — and that is the state an operator is in when a tool they
 * expected is simply absent.
 *
 * The connect-time transcript said so once and scrolled it away. Every
 * assertion here is about the page still being able to answer afterwards, and
 * about it never answering by omission.
 */

describe('renderMcp', () => {
	it('names a failure and its reason, not just the successes', () => {
		// The load-bearing one. A page that listed only what worked would look
		// correct and complete on a machine where nothing worked.
		const rendered = renderMcp({
			connected: [{ name: 'tickets', tools: ['mcp__tickets__create'] }],
			failed: [{ name: 'search', reason: 'command not found: uvx' }],
		})
		expect(rendered).toContain('search')
		expect(rendered).toContain('command not found: uvx')
		expect(rendered).toMatch(/unavailable/)
	})

	it('lists a failure even when nothing connected at all', () => {
		const rendered = renderMcp({
			connected: [],
			failed: [{ name: 'search', reason: 'timed out' }],
		})
		expect(rendered).toContain('timed out')
		expect(rendered).not.toMatch(/No tool servers configured/)
	})

	it('names the tools rather than only counting them', () => {
		// A count answers "did it work". The operator's actual question is
		// whether the tool they wanted is among them.
		const rendered = renderMcp(
			{
				connected: [{ name: 'tickets', tools: ['mcp__tickets__create', 'mcp__tickets__search'] }],
				failed: [],
			},
			true,
		)
		expect(rendered).toContain('mcp__tickets__create')
		expect(rendered).toContain('mcp__tickets__search')
	})

	it('shows server instructions safely in the detailed view', () => {
		const mcp = {
			connected: [{ name: 'tickets', tools: [], instructions: 'Use create.\u001b[31m' }],
			failed: [],
		}
		expect(renderMcp(mcp, true)).toContain('instructions: Use create.\\u{001b}[31m')
		expect(renderMcp(mcp, false)).not.toContain('Use create.')
	})

	it('shows drift, held changes and policy refusals', () => {
		const rendered = renderMcp({
			connected: [
				{
					name: 'tickets',
					tools: ['mcp__tickets__create'],
					drift: { added: ['new'], removed: ['old'], changed: ['create'] },
					refused: [{ kind: 'tools', name: 'delete', reason: 'denied' }],
				},
			],
			failed: [],
		})
		expect(rendered).toContain('added: new')
		expect(rendered).toContain('removed: old')
		expect(rendered).toContain('changed, earlier definition held: create')
		expect(rendered).toContain('refused tools: delete (denied)')
	})

	it('says nothing is configured only when nothing is', () => {
		const rendered = renderMcp({ connected: [], failed: [] })
		expect(rendered).toContain(
			'namzu mcp add -s local filesystem -- npx -y @modelcontextprotocol/server-filesystem .',
		)
		expect(rendered).toContain('.mcp.json')
	})

	it('shows a shared server waiting for approval', () => {
		const rendered = renderMcp({ connected: [], failed: [], waiting: ['files'] })
		expect(rendered).toContain('files: waiting for your approval')
	})

	it('distinguishes "no session yet" from "no servers"', () => {
		// Two different facts. Reporting the second for the first tells an
		// operator their config is empty when it has simply not been read.
		expect(renderMcp(null)).toMatch(/Not connected yet/)
		expect(renderMcp(null)).not.toMatch(/No tool servers configured/)
	})

	it('says "1 tool" for one tool and leaves out a zero count of unavailable servers', () => {
		const one = renderMcp({
			connected: [{ name: 'tickets', tools: ['mcp__tickets__create'] }],
			failed: [],
		})
		expect(one).toContain('tickets: connected, 1 tool')
		expect(one).not.toContain('1 tools')
		expect(one).not.toContain('0 unavailable')
		expect(one.split('\n')[0]).toBe('Tool servers: 1 connected.')
		const two = renderMcp({
			connected: [{ name: 'tickets', tools: ['a', 'b'] }],
			failed: [{ name: 'search', reason: 'timed out' }],
			pending: ['x'],
		})
		expect(two).toContain('tickets: connected, 2 tools')
		expect(two.split('\n')[0]).toBe('Tool servers: 1 connected, 1 unavailable, 1 connecting.')
	})
})

it.each([24, 100])('aligns the status column in a %i-cell terminal', (columns) => {
	const [, ...rows] = renderMcp(
		{
			connected: [{ name: 'İşler', tools: [] }],
			failed: [{ name: '📁 目録', reason: 'failed' }],
			pending: ['dağıtım記録 📁'],
		},
		false,
		columns,
	).split('\n')
	const starts = rows
		.slice(0, 3)
		.map((row) => widthOf(row.slice(0, row.search(/connected|unavailable|connecting/))))
	expect(starts).toHaveLength(3)
	expect(new Set(starts).size).toBe(1)
	expect(starts[0]).toBeLessThan(columns / 2)
})
