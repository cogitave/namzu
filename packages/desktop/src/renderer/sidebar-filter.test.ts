import { describe, expect, it } from 'vitest'
import { QUESTION_TOOL } from '../shared/conversation-status.js'
import { emptyThread } from '../shared/projection.js'
import type { ConversationView } from '../shared/protocol.js'
import { sidebarFilterFrom } from '../shared/sidebar-sections.js'
import { conversationBatchMessage } from './conversation-actions.js'
import { filterSidebarRows, selectSidebarRow } from './sidebar-filter.js'

const row = (id: string, projectId = 'one'): ConversationView => ({
	id,
	projectId,
	title: id,
	updatedAt: '2026-12-05T00:00:00Z',
})

describe('Recents filters', () => {
	it('uses conversation status and unread across projects, with stable order within each status', () => {
		const rows = [
			row('unread', 'two'),
			row('idle'),
			row('running', 'three'),
			row('error'),
			row('question'),
			row('approval'),
			row('unread second', 'three'),
			row('stopped'),
		]
		const waiting = (name: string) => ({
			...emptyThread(),
			running: true,
			permissions: [{ calls: [{ name }] }] as ReturnType<typeof emptyThread>['permissions'],
		})
		const threads = {
			running: { ...emptyThread(), running: true },
			stopped: { ...emptyThread(), running: true, stopReason: 'cancelled' },
			error: { ...emptyThread(), error: 'An error' },
			question: waiting(QUESTION_TOOL),
			approval: waiting('write'),
		}
		const unread = new Set(['unread', 'unread second', 'running'])
		expect(filterSidebarRows(rows, 'needs-you', threads, unread).map(({ id }) => id)).toEqual([
			'approval',
			'question',
			'running',
			'error',
			'unread',
			'unread second',
		])
		expect(filterSidebarRows(rows, 'running', threads, unread)).toEqual([rows[2]])
	})

	it('reads old, missing and unknown saved values as All', () => {
		expect(sidebarFilterFrom(undefined)).toBe('all')
		expect(sidebarFilterFrom('unknown')).toBe('all')
		expect(sidebarFilterFrom({})).toBe('all')
		expect(sidebarFilterFrom('needs-you')).toBe('needs-you')
		expect(sidebarFilterFrom('running')).toBe('running')
	})
})

describe('sidebar selection', () => {
	it('toggles rows and adds the visible range from the anchor', () => {
		const initial = { ids: new Set<string>() }
		const first = selectSidebarRow(initial, 'd')
		const range = selectSidebarRow(first, 'a', ['a', 'b', 'c', 'd'])
		expect(range.ids).toEqual(new Set(['a', 'b', 'c', 'd']))
		expect(selectSidebarRow(range, 'c').ids).toEqual(new Set(['a', 'b', 'd']))
		expect(selectSidebarRow(first, 'd').ids.size).toBe(0)
		expect(selectSidebarRow(first, 'a', ['a', 'b']).ids).toEqual(new Set(['d', 'a']))
		expect(initial.ids.size).toBe(0)
	})

	it('reports partial results once and inflects the running count', () => {
		expect(conversationBatchMessage('archive', 4, 1, 0)).toBe('Archived 4, 1 is still running.')
		expect(conversationBatchMessage('archive', 0, 2, 1)).toBe(
			'Archived 0, 2 are still running, 1 could not be updated.',
		)
		expect(conversationBatchMessage('restore', 3, 0, 0)).toBe('Restored 3.')
	})
})
