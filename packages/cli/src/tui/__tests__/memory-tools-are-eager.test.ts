import { ToolManager, toolset } from '@namzu/sdk'
import type { ToolDefinition } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { composeMemoryGuidance } from '../../memory/typed.js'
import {
	EAGER_TOOLS_WHEN_DEFERRED,
	MEMORY_EAGER_TOOLS,
	deferExceptToolset,
	eagerToolsFor,
} from '../agent.js'

function fakeTool(name: string): ToolDefinition {
	return {
		name,
		description: `Do ${name}.`,
		inputSchema: { parse: (value: unknown) => value } as unknown as ToolDefinition['inputSchema'],
		execute: async () => ({ success: true, output: 'ok' }),
	}
}

describe('the memory tools of a deferring session', () => {
	it('load save, update and search from the first request, and leave delete behind a search', () => {
		const names = ['save_memory', 'update_memory', 'search_memory', 'read_memory', 'delete_memory']
		const m = new ToolManager({
			toolsets: deferExceptToolset(toolset('memory', names.map(fakeTool)), eagerToolsFor({})),
			messages: () => [],
		})
		for (const name of MEMORY_EAGER_TOOLS) expect(m.availability(name)).toBe('active')
		expect(m.availability('delete_memory')).toBe('deferred')
		expect(m.availability('read_memory')).toBe('deferred')
	})

	it('are in the eager list once, and delete_memory is not', () => {
		const eager = EAGER_TOOLS_WHEN_DEFERRED as readonly string[]
		for (const name of MEMORY_EAGER_TOOLS) expect(eager.filter((n) => n === name)).toHaveLength(1)
		expect(eager).not.toContain('delete_memory')
	})
})

describe('the memory guidance', () => {
	it('says to act in the same turn on a request to remember or to forget, updating a matching note rather than adding one', () => {
		for (const taskList of [true, false]) {
			const text = composeMemoryGuidance({ taskList })
			expect(text).toContain(
				'Asked to remember, update the note that covers it or save one, that turn.',
			)
			expect(text).toContain(
				'Asked to forget, remove (archive or delete) the notes that say it, that turn, and name them, or say none did.',
			)
		}
	})
})
