import type { AcpSessionUpdate } from '@namzu/sdk'
import { expect, it } from 'vitest'
import { turnNotice } from '../renderer/transcript-layout.js'
import { restoreHistoryWork } from './history-work.js'
import { type ThreadState, applyEvent, emptyThread } from './projection.js'
import type { ChatMessage } from './protocol.js'

const prompt = 'Tell me a story'
const partial = 'Bir gün 🌙、物語が始まった。'

function update(thread: ThreadState, value: AcpSessionUpdate): ThreadState {
	return applyEvent(thread, { kind: 'update', projectId: 'p', sessionId: 's', update: value })
}

it.each([undefined, 'final_answer', 'empty'] as const)(
	'keeps the stopped transcript consistent with history for %s',
	(phase) => {
		let live = applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt })
		const text = phase === 'empty' ? '' : partial
		if (text) live = update(live, { kind: 'agent_message_chunk', messageId: 'a1', text })
		live = update(live, {
			kind: 'agent_message',
			status: 'completed',
			messageId: 'a1',
			content: text,
			stopReason: 'cancelled',
			...(phase === 'final_answer' ? { textParts: [{ id: 'p1', phase, text }] } : {}),
		})
		live = update(live, {
			kind: 'turn_ended',
			turnId: 't1',
			result: '',
			stopReason: 'cancelled',
		})
		const rows: ChatMessage[] = [{ role: 'user', text: prompt }]
		if (text) rows.push({ role: 'assistant', text, stopReason: 'cancelled' })
		const restored = restoreHistoryWork(emptyThread(), rows, {
			v: 1,
			partial: false,
			messages: rows.map((_, index) => ({
				index,
				messageId: index === 0 ? 'u1' : 'a1',
				turnId: 't1',
				order: index + 1,
			})),
			turns: [{ turnId: 't1', userMessageId: 'u1', order: 0, status: 'cancelled' }],
			tools: [],
		})
		const visibleRows = (thread: ThreadState) =>
			thread.messages.map(({ role, text, status, stopReason }) => ({
				role,
				text,
				status,
				stopReason,
			}))
		expect(visibleRows(live)).toEqual(visibleRows(restored))
		expect(live.timeline).toEqual(restored.timeline)
		expect(turnNotice(live)).toBe('Stopped.')
		expect(turnNotice(restored)).toBe('Stopped.')
	},
)
