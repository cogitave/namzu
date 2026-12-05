import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { combineStopped, describeBlockedRetry, describeFailure } from './friendly-errors.js'
import { TurnRecovery, recoveryActions, recoveryKey } from './turn-recovery.js'

const retry = { turnId: 'turn', checkpointId: 'checkpoint' }
const render = (props: Parameters<typeof TurnRecovery>[0]) =>
	renderToStaticMarkup(createElement(TurnRecovery, props))

const sentenceOf = (html: string) => html.slice(0, html.indexOf('<div class="message-actions'))

it('offers Retry only for a host-supplied target and callable capability', () => {
	expect(render({})).toBe('')
	expect(render({ retry })).toBe('')
	expect(render({ onRetry: () => {} })).toBe('')
	const html = render({ retry, onRetry: () => {} })
	expect(html).toContain('aria-label="Retry"')
	expect(html).not.toContain('Try again')
	expect(render({ retry, disabled: true, onRetry: () => {} })).toContain('disabled=""')
	expect(render({ retry, model: 'GPT-5', onRetry: () => {} })).toContain(
		'aria-label="Retry with GPT-5"',
	)
})

it.each([
	'openai — could not reach the provider: fetch failed',
	'openai (HTTP 408) — could not reach the provider: Request timed out.',
])('shows a visible and accessible retry action for %s', (raw) => {
	const html = render({ failures: [describeFailure(raw)], retry, onRetry: () => {} })
	expect(html).toContain('aria-label="Try again"')
	expect(html).toContain('>Try again</button>')
})

it('explains what to do when a network failure has no retry target', () => {
	const html = render({
		failures: [describeFailure('openai — could not reach the provider: fetch failed')],
	})
	expect(html).not.toContain('>Try again</button>')
	expect(html).toContain('The engine has no saved retry point for this reply.')
	expect(html).toMatch(/send your message\s+again/)
})

it('shows the engine’s reason and a way forward when a network retry is refused', () => {
	const cause = describeFailure('openai — could not reach the provider: fetch failed')
	const blocked = describeBlockedRetry('This provider request has unresolved token usage.')
	const html = render({ failures: combineStopped(cause, blocked) })
	expect(html).not.toContain('aria-label="Try again"')
	expect(html).toContain('this conversation has a limit')
	expect(html).toContain('>Continue without this reply</button>')
})

it('says a failure in plain words with the original behind Details', () => {
	const failure = describeFailure(
		'openai (HTTP 502) — the provider failed to complete the request: 502 <html><body>502 Bad Gateway</body></html>',
	)
	const html = render({ failures: [failure], retry, onRetry: () => {} })
	expect(html).toContain('OpenAI had a problem on its side')
	expect(html).toContain('aria-label="Retry"')
	expect(html).toContain('aria-label="Copy"')
	// Details is a text toggle, not a native disclosure, and starts collapsed.
	expect(html).not.toMatch(/<details|<summary/)
	expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">Details<\/button>/)
	expect(html).toMatch(/class="turn-recovery-details-text" hidden=""/)
	// The main text carries no code, markup or internal word.
	const main = sentenceOf(html)
	expect(main).not.toMatch(/502|html|HTTP|receipt|retained|token/i)
})

it('does not offer Retry when nothing can be repeated, but offers a way on in the same conversation', () => {
	const blocked = describeBlockedRetry(
		'This provider request has unresolved token usage. Retry requires its actual provider usage receipt; the original turn is retained.',
	)
	const html = render({ failures: [blocked] })
	expect(html).not.toContain('aria-label="Retry"')
	expect(html).toContain('Continue without this reply')
	expect(html).not.toContain('Start a new conversation')
	expect(html).toContain('put your message back in the message box')
	expect(sentenceOf(html)).not.toMatch(/receipt|unresolved|retained/i)
})

it('lists each action once, as quiet text after the icons', () => {
	const rejected = describeFailure(
		'anthropic (HTTP 401) — the provider rejected the request credentials',
	)
	expect(recoveryActions([rejected, rejected], true)).toEqual(['settings'])
	const html = render({ failures: [rejected], onAction: () => {} })
	expect(html).toContain('Open model settings')
})

it('names the model Retry will run on when it is not the one that stopped', () => {
	const html = render({
		retry: { ...retry, original: { provider: 'anthropic', model: 'claude-sonnet-5-5' } },
		model: 'gpt-6-luna',
		onRetry: () => {},
	})
	expect(html).toContain('aria-label="Retry with gpt-6-luna"')
	expect(render({ retry, onRetry: () => {} })).not.toContain('Retry with')
})

it('puts the time, Retry, Copy, the quiet actions and Details on one row, in a settled reply’s order', () => {
	const blocked = describeBlockedRetry('The paused turn’s checkpoint is unavailable.')
	const html = render({
		retry,
		onRetry: () => {},
		onAction: () => {},
		time: { at: Date.UTC(2026, 9, 10, 12, 0), source: 'host' },
		failures: [{ ...blocked, actions: ['try-again', ...blocked.actions], details: 'Raw text' }],
	})
	const order = [
		'<time',
		'aria-label="Retry"',
		'aria-label="Copy"',
		'>Continue without this reply<',
		'>Details<',
	]
	const at = order.map((needle) => html.indexOf(needle))
	expect(at.every((index) => index >= 0)).toBe(true)
	expect([...at].sort((a, b) => a - b)).toEqual(at)
	// Nothing is drawn as a filled or outlined button.
	expect(html).not.toMatch(/bg-primary|bg-popover|border-input/)
	// The row is MessageActions' own row, not a copy of it.
	expect(html).toContain('class="message-actions message-actions-wrap"')
})

it('keys the Details toggle on the conversation and the failure, so a new failure starts closed', () => {
	const bad = describeFailure(
		'openai (HTTP 502) — the provider failed to complete the request: 502 <html><body>502 Bad Gateway</body></html>',
	)
	const other = describeFailure('openai (HTTP 429) — rate limited: 429 too many requests')
	expect(recoveryKey('a', [bad])).toBe(recoveryKey('a', [bad]))
	expect(recoveryKey('a', [bad])).not.toBe(recoveryKey('b', [bad]))
	expect(recoveryKey('a', [bad])).not.toBe(recoveryKey('a', [other]))
	expect(recoveryKey('a', [])).not.toBe(recoveryKey('a', [bad]))
})

it('shows a cause and a refusal to repeat as one message with one row and no Retry', () => {
	const cause = describeFailure(
		'openai (HTTP 500) — the provider failed to complete the request: 500 Internal Server Error',
	)
	const blocked = describeBlockedRetry(
		'This provider request has unresolved token usage. Retry requires its actual provider usage receipt; the original turn is retained.',
	)
	const failures = combineStopped(cause, blocked)
	expect(failures).toHaveLength(1)
	const html = render({
		failures,
		onAction: () => {},
		time: { at: Date.UTC(2026, 9, 10, 12, 0), source: 'host' },
	})
	const main = sentenceOf(html)
	expect(main.match(/<p /g)).toHaveLength(1)
	expect(main).toContain('OpenAI had a problem on its side.')
	expect(main).toContain('can’t repeat this reply')
	expect(main).not.toMatch(/Your message is saved|Try again|receipt|retained|token/i)
	expect(html).not.toContain('aria-label="Retry')
	expect(html).toContain('aria-label="Copy"')
	expect(html).toContain('>Continue without this reply<')
	expect(html).toContain('<time')
	expect(html).toMatch(/aria-expanded="false" aria-controls="[^"]+">Details<\/button>/)
	// Details keep the labelled fields of the cause.
	expect(html).toContain(
		'OpenAI: the provider failed to complete the request\nStatus: 500 · Provider said: “Internal Server Error”',
	)
})

it('keeps a still-finishing notice alone and a lone failure untouched', () => {
	const cause = describeFailure(
		'openai (HTTP 500) — the provider failed to complete the request: x',
	)
	const busy = describeBlockedRetry('Wait for this conversation’s active turn to settle.')
	expect(combineStopped(cause, busy)).toEqual([busy])
	expect(combineStopped(cause, undefined)).toEqual([cause])
	expect(combineStopped(undefined, undefined)).toEqual([])
})

it('never tells the person to send again when the reply cannot be repeated', () => {
	const blocked = describeBlockedRetry('Retry requires its actual provider usage receipt.')
	for (const raw of [
		'openai (HTTP 401) — the provider rejected the API key',
		'openai (HTTP 402) — insufficient credit: you exceeded your current quota',
		'openai (HTTP 413) — request too large',
		'no api key configured for openai',
	]) {
		const [one] = combineStopped(describeFailure(raw), blocked)
		expect(one?.text, raw).not.toMatch(/send again|Try again|Your message is saved/i)
		expect(one?.text, raw).toContain('can’t repeat this reply')
		expect(one?.text, raw).not.toMatch(/\.\./)
	}
})

it('gives a failed reply a visible Try again action and explains when it is unavailable', () => {
	const failures = [describeFailure('TypeError: could not decode reply')]
	const html = render({ failures, retrySavedMessage: true, onRetry: () => {} })
	expect(html).toContain('this reply could not finish')
	expect(html).toContain('>Try again</button>')
	expect(html).not.toMatch(/<button[^>]*\sdisabled=""[^>]*>Try again<\/button>/)
	for (const reason of [
		'Wait for this conversation’s active work to finish.',
		'Reopen this conversation to try again.',
	]) {
		const unavailable = render({ failures, retrySavedMessage: true, retryUnavailable: reason })
		expect(unavailable).toMatch(/<button[^>]*\sdisabled=""[^>]*>Try again<\/button>/)
		expect(unavailable).toContain(reason)
	}
})
