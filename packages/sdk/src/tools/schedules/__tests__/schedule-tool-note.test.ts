import { describe, expect, it, vi } from 'vitest'
import type { ToolContext, ToolDefinition } from '../../../types/tool/index.js'
import { buildScheduleTools } from '../schedule-tool.js'
import type { ScheduleNoteSummary, ScheduleToolHost } from '../types.js'

const context = {} as ToolContext

const NOTE: ScheduleNoteSummary = {
	id: 'ab12cd34',
	job: 'nightly',
	text: 'The release branch is frozen.',
	at: '2026-12-03T10:00:00.000Z',
	sticky: false,
}

function host(over: Partial<ScheduleToolHost> = {}): ScheduleToolHost {
	return {
		preview: vi.fn(),
		confirm: vi.fn(),
		create: vi.fn(),
		list: vi.fn(async () => []),
		find: vi.fn(),
		confirmAction: vi.fn(),
		pause: vi.fn(),
		resume: vi.fn(),
		delete: vi.fn(),
		addNote: vi.fn(async (job, text, options) => ({ ...NOTE, job, text, sticky: options.sticky })),
		listNotes: vi.fn(async () => [NOTE]),
		removeNote: vi.fn(async (_job, id) => (id.startsWith('ab') ? NOTE : undefined)),
		...over,
	}
}

function tool(h: ScheduleToolHost): ToolDefinition {
	const [t] = buildScheduleTools(h)
	if (!t) throw new Error('no tool')
	return t
}

describe('the schedule tool: note', () => {
	it('leaves a note without asking the operator, and says a run in progress does not see it', async () => {
		const h = host()
		const result = await tool(h).execute(
			{ action: 'note', job: 'nightly', text: 'The release branch is frozen.' },
			context,
		)
		expect(result.success).toBe(true)
		expect(h.addNote).toHaveBeenCalledWith('nightly', 'The release branch is frozen.', {
			sticky: false,
		})
		expect(h.confirm).not.toHaveBeenCalled()
		expect(h.confirmUpdate).toBeUndefined()
		expect(result.output).toContain('A run in progress does not see it')
		expect(result.output).toContain('changes nothing about what the job may do')
	})

	it('passes sticky, lists the waiting notes quoted, and removes one by id', async () => {
		const h = host()
		const t = tool(h)
		await t.execute({ action: 'note', job: 'nightly', text: 'x', sticky: true }, context)
		expect(h.addNote).toHaveBeenCalledWith('nightly', 'x', { sticky: true })
		const listed = await t.execute({ action: 'note', job: 'nightly', noteAction: 'list' }, context)
		expect(listed.output).toContain(JSON.stringify(NOTE.text))
		expect(listed.output).toContain('ab12cd34')
		const removed = await t.execute(
			{ action: 'note', job: 'nightly', noteAction: 'remove', noteId: 'ab12' },
			context,
		)
		expect(removed.success).toBe(true)
		const missing = await t.execute(
			{ action: 'note', job: 'nightly', noteAction: 'remove', noteId: 'zz' },
			context,
		)
		expect(missing.success).toBe(false)
	})

	it('reports the host’s refusal (a full list, an oversized text) as the result', async () => {
		const h = host({
			addNote: vi.fn(async () => {
				throw new Error('this job already has 8 notes waiting; remove one first')
			}),
		})
		const result = await tool(h).execute({ action: 'note', job: 'nightly', text: 'x' }, context)
		expect(result.success).toBe(false)
		expect(result.error).toContain('remove one first')
	})

	it('needs a job and a text, and is refused by a host that keeps no notes', async () => {
		const t = tool(host())
		expect((await t.execute({ action: 'note', text: 'x' }, context)).success).toBe(false)
		expect((await t.execute({ action: 'note', job: 'nightly' }, context)).success).toBe(false)
		const bare = host({ addNote: undefined, listNotes: undefined, removeNote: undefined })
		const result = await tool(bare).execute({ action: 'note', job: 'nightly', text: 'x' }, context)
		expect(result.success).toBe(false)
		expect(result.error).toContain('cannot leave notes')
	})

	it('listing notes is read-only, leaving one is not', () => {
		const t = tool(host())
		const readOnly = (input: unknown) => t.isReadOnly?.(input as never) ?? false
		expect(readOnly({ action: 'note', noteAction: 'list' })).toBe(true)
		expect(readOnly({ action: 'note', text: 'x' })).toBe(false)
		expect(readOnly({ action: 'list' })).toBe(true)
	})
})
