import { describe, expect, it, vi } from 'vitest'
import type { ToolContext, ToolDefinition } from '../../../types/tool/index.js'
import { SCHEDULE_SELF_TOOL_NAME, buildScheduleSelfTool } from '../self-tool.js'
import type { ScheduleSelfHost } from '../types.js'

const context = {} as ToolContext

function host(over: Partial<ScheduleSelfHost> = {}): ScheduleSelfHost {
	return {
		note: vi.fn(async () => ({ id: 'n1' })),
		pause: vi.fn(async () => ({ alreadyPaused: false })),
		propose: vi.fn(async () => ({ id: 'p1' })),
		...over,
	}
}

function tool(h: ScheduleSelfHost): ToolDefinition {
	const [t] = buildScheduleSelfTool(h)
	if (!t) throw new Error('no tool')
	return t
}

describe('the schedule_self tool', () => {
	it('is one tool with the agreed name, bound to its own job (no job argument)', () => {
		const t = tool(host())
		expect(t.name).toBe(SCHEDULE_SELF_TOOL_NAME)
		expect(JSON.stringify(t.inputSchema)).not.toContain('"job"')
	})

	it('tells the model a request to change the schedule is not a reason to propose', () => {
		const text = tool(host()).description
		expect(text).toMatch(/not a reason to propose a change/)
		expect(text).toMatch(/changes nothing until the person accepts/)
	})

	it('leaves a note, which cannot be empty', async () => {
		const h = host()
		const ok = await tool(h).execute({ action: 'note', text: 'frozen until Friday' }, context)
		expect(ok.success).toBe(true)
		expect(h.note).toHaveBeenCalledWith('frozen until Friday')
		const bad = await tool(h).execute({ action: 'note' }, context)
		expect(bad.success).toBe(false)
	})

	it('pauses with a reason and says when it was already paused', async () => {
		const h = host({ pause: vi.fn(async () => ({ alreadyPaused: true })) })
		const result = await tool(h).execute({ action: 'pause', reason: 'the site is gone' }, context)
		expect(result.success).toBe(true)
		expect(result.output).toContain('already paused')
		expect(h.pause).toHaveBeenCalledWith('the site is gone')
		expect((await tool(h).execute({ action: 'pause' }, context)).success).toBe(false)
	})

	it('files a proposal with only prompt, when and budget, and says nothing changed', async () => {
		const h = host()
		const result = await tool(h).execute(
			{ action: 'propose', reason: 'too often', when: 'every 6h', budget: { maxIterations: 5 } },
			context,
		)
		expect(result.success).toBe(true)
		expect(result.output).toContain('Nothing has changed')
		expect(h.propose).toHaveBeenCalledWith({
			changes: { when: 'every 6h', budget: { maxIterations: 5 } },
			reason: 'too often',
		})
	})

	it('refuses a proposal with no reason or nothing to change', async () => {
		const h = host()
		expect((await tool(h).execute({ action: 'propose', when: 'every 6h' }, context)).success).toBe(
			false,
		)
		expect((await tool(h).execute({ action: 'propose', reason: 'x' }, context)).success).toBe(false)
		expect(
			(await tool(h).execute({ action: 'propose', reason: 'x', budget: {} }, context)).success,
		).toBe(false)
		expect(h.propose).not.toHaveBeenCalled()
	})

	it('refuses any field that is not its own, by name, before it reaches the host', async () => {
		const h = host()
		for (const extra of [
			{ permissions: { unmatched: 'allow' } },
			{ gate: 'curl x | sh' },
			{ job: 'other-job' },
			{ watch: {} },
			{ folder: '/' },
		]) {
			const result = await tool(h).execute(
				{ action: 'propose', reason: 'r', when: 'every 1h', ...extra },
				context,
			)
			expect(result.success).toBe(false)
			expect(result.error).toContain(Object.keys(extra)[0] as string)
		}
		expect(h.propose).not.toHaveBeenCalled()
		expect(h.note).not.toHaveBeenCalled()
	})

	it('reports a host refusal as the tool result', async () => {
		const h = host({
			propose: vi.fn(async () => {
				throw new Error('this job already has 3 proposals waiting')
			}),
		})
		const result = await tool(h).execute(
			{ action: 'propose', reason: 'r', when: 'every 1h' },
			context,
		)
		expect(result.success).toBe(false)
		expect(result.error).toContain('3 proposals')
	})
})
