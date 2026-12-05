import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { type HistoryTurn, restoreHistoryWork } from '../shared/history-work.js'
import { applyEvent, emptyThread } from '../shared/projection.js'
import { Transcript } from './transcript.js'

const signIn = 'The subscription refresh token is no longer usable. Sign in again with /login.'

it.each([
	{ reason: 'error', error: signIn, text: signIn, retry: true },
	{ reason: 'error', text: 'This reply could not finish.', retry: true },
	{ reason: 'abandoned', text: 'This reply could not finish.', retry: false },
])('restores a failed reply with $reason and error $error', ({ reason, error, text, retry }) => {
	const first: HistoryTurn = {
		turnId: 't1',
		userMessageId: 'u1',
		order: 1,
		status: 'failed',
		reason,
		error,
		endedAt: 2000,
		...(reason === 'abandoned' ? { durationMs: 0 } : {}),
	}
	const thread = restoreHistoryWork(
		emptyThread(),
		[
			{ role: 'user', text: 'selamlar' },
			{ role: 'user', text: 'test' },
			{ role: 'assistant', text: 'Test başarılı, mesajınızı aldım.' },
		],
		{
			v: 1,
			partial: false,
			messages: [
				{ index: 0, messageId: 'u1', turnId: 't1', order: 2 },
				{ index: 1, messageId: 'u2', turnId: 't2', order: 5 },
				{ index: 2, messageId: 'a2', turnId: 't2', order: 6 },
			],
			turns: [
				first,
				{ turnId: 't2', userMessageId: 'u2', order: 4, status: 'completed', reason: 'end_turn' },
			],
			tools: [],
		},
	)
	expect(thread.turns[1]).toMatchObject({ reason, error: text })
	const html = renderToStaticMarkup(createElement(Transcript, { thread }))
	const card = html.indexOf('class="turn-recovery"')
	expect(card).toBeGreaterThan(html.indexOf('selamlar'))
	expect(card).toBeLessThan(html.indexOf('Test başarılı'))
	expect(html).toContain(text)
	expect(html).toContain('<time')
	expect(html).not.toContain('turn-clock')
	expect(html.includes('>Try again</button>')).toBe(retry)
})

it('retains the live error when starting a later reply', () => {
	let thread = applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'selamlar' })
	thread = applyEvent(thread, {
		kind: 'update',
		projectId: 'p',
		sessionId: 's',
		update: { kind: 'turn_ended', stopReason: 'error', error: signIn },
	})
	thread = applyEvent(thread, { kind: 'prompt', sessionId: 's', prompt: 'test' })
	expect(thread.error).toBeUndefined()
	expect(thread.turns[1]?.error).toBe(signIn)
	expect(renderToStaticMarkup(createElement(Transcript, { thread }))).toContain(signIn)
})

it('omits a settlement clock when the turn has only a user message', () => {
	const thread = applyEvent(
		applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'selamlar' }),
		{
			kind: 'update',
			projectId: 'p',
			sessionId: 's',
			at: 2000,
			update: { kind: 'turn_ended', stopReason: 'end_turn' },
		},
	)
	const html = renderToStaticMarkup(createElement(Transcript, { thread }))
	expect(html).toContain('selamlar')
	expect(html).not.toContain('<time')
})
