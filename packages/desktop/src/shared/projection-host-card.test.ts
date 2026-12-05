import { expect, it } from 'vitest'
import { applyEvent, emptyThread } from './projection.js'
import type { PermissionView } from './protocol.js'

function card(id: string, questionId?: string): PermissionView {
	return {
		id,
		sessionId: 's',
		projectId: 'p',
		calls: [{ id, name: questionId ? 'question' : 'bash', input: {}, isDestructive: false }],
		...(questionId
			? {
					question: {
						questions: [
							{
								id: questionId,
								header: 'h',
								question: 'q',
								options: [{ id: 'a', label: 'A' }],
								multiSelect: false,
								allowFreeText: false,
							},
						],
					},
				}
			: {}),
	} as PermissionView
}

it('shows the turn’s own permission before a project server approval card, whichever came first', () => {
	let thread = applyEvent(emptyThread(), {
		kind: 'permission',
		request: card('host', 'project-mcp-approval'),
	})
	thread = applyEvent(thread, { kind: 'permission', request: card('turn') })
	thread = applyEvent(thread, { kind: 'permission', request: card('ask', 'other-question') })
	expect(thread.permissions.map(({ id }) => id)).toEqual(['turn', 'ask', 'host'])
	// Answering the turn's permissions leaves the approval card to be answered by the person.
	thread = applyEvent(thread, { kind: 'permission-cleared', sessionId: 's', requestId: 'turn' })
	thread = applyEvent(thread, { kind: 'permission-cleared', sessionId: 's', requestId: 'ask' })
	expect(thread.permissions.map(({ id }) => id)).toEqual(['host'])
})
