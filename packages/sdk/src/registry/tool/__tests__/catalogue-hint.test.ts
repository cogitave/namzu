import { describe, expect, it } from 'vitest'

import { createBrowserTools } from '../../../tools/builtins/browser.js'
import { createMonitorTool } from '../../../tools/builtins/monitor.js'
import { buildSaveMemoryTool } from '../../../tools/memory/save.js'
import { buildSessionLoopTools } from '../../../tools/schedules/loop-tool.js'
import { buildSessionTimerTools } from '../../../tools/schedules/timer-tools.js'
import type { ToolDefinition } from '../../../types/tool/index.js'
import { toolCatalogueHint } from '../execute.js'

const noop = () => undefined

describe('the catalogue line of a deferred tool', () => {
	it('is the explicit hint when the tool has one, and never cut', () => {
		const tools: ToolDefinition[] = [
			buildSaveMemoryTool({} as never),
			createMonitorTool(),
			...createBrowserTools({
				capabilities: { engine: 'fake', headless: true, screenshot: true, upload: true },
			} as never),
			...buildSessionLoopTools({ create: noop, list: noop, delete: noop } as never),
			...buildSessionTimerTools({ create: noop, list: noop, cancel: noop } as never),
		]
		const names = tools.map((tool) => tool.name)
		for (const name of [
			'save_memory',
			'monitor',
			'browser',
			'browser_act',
			'session_loop',
			'timer_set',
		]) {
			expect(names).toContain(name)
		}
		for (const tool of tools) {
			if (tool.name === 'timer_list' || tool.name === 'timer_cancel') continue
			expect(tool.discoveryHint, tool.name).toBeDefined()
			const line = toolCatalogueHint(tool)
			expect(line, tool.name).toBe(tool.discoveryHint)
			expect(line.length, tool.name).toBeLessThanOrEqual(100)
			expect(line.endsWith('…'), tool.name).toBe(false)
		}
	})

	it('falls back to the first sentence of the description', () => {
		expect(toolCatalogueHint({ description: 'Does one thing. Then another.' })).toBe(
			'Does one thing.',
		)
	})

	it('cuts a hint that is too long, with an ellipsis', () => {
		const line = toolCatalogueHint({ description: 'd', discoveryHint: 'a'.repeat(150) })
		expect(line).toHaveLength(100)
		expect(line.endsWith('…')).toBe(true)
	})
})
