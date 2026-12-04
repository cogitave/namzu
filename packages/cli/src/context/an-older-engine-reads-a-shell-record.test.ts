import { createUserMessage, isRuntimeContextMessageSource } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import { shellEscapeRecord } from '../tui/shell-escape.js'
import {
	OPERATOR_SHELL_KEY,
	OPERATOR_SHELL_SOURCE,
	isOperatorShellMessage,
	runtimeContextRowLabel,
} from './runtime-message.js'

/*
 * A frozen copy of how the engine on origin/main (commit 0e3671f0a, the engine
 * of the current data epoch) validates a stored message's source: its kind
 * list, its key rule and its checks, taken from
 * packages/sdk/src/types/message/index.ts (RUNTIME_CONTEXT_MESSAGE_KINDS,
 * isTurnContextKey, isRuntimeContextMessageSource). The session log reader
 * refuses a message whose runtime-context source fails it, so a record that
 * passes here opens in that engine. Do not update this copy to follow the
 * source: it stands for the older engine.
 */
const OLDER_KINDS = [
	'advisory',
	'answer-review',
	'auto-continuation',
	'channel-message',
	'hook-feedback',
	'host-observation',
	'job-exit',
	'limit-finalization',
	'peer-message',
	'peer-notice',
	'person-message',
	'progress-nudge',
	'reminder',
	'repeat-call',
	'refusal-retry',
	'steering',
	'step-context',
	'structured-output',
	'task-completion',
	'turn-context',
] as const

function olderAcceptsSource(value: unknown): boolean {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const c = value as Record<string, unknown>
	const keyOk =
		c.key === undefined ||
		(typeof c.key === 'string' && c.key.length <= 64 && /^[a-z][a-z0-9-]*$/.test(c.key))
	return (
		c.type === 'runtime-context' &&
		typeof c.kind === 'string' &&
		(OLDER_KINDS as readonly string[]).includes(c.kind) &&
		keyOk &&
		(c.origins === undefined || Array.isArray(c.origins))
	)
}

describe('what a ! command leaves in the log, read by an engine of the current data epoch', () => {
	const record = shellEscapeRecord('ls -la', {
		output: 'a\nb\n',
		exitCode: 0,
		timedOut: false,
		truncated: false,
		durationMs: 4,
	})
	const message = createUserMessage(record, undefined, OPERATOR_SHELL_SOURCE)

	it('passes the older engine source check, and is read back unchanged after a round trip', () => {
		expect(olderAcceptsSource(message.source)).toBe(true)
		const again = JSON.parse(JSON.stringify(message))
		expect(olderAcceptsSource(again.source)).toBe(true)
		expect(again).toEqual(message)
	})

	it('uses a kind the older engine already has and is not a recorded-context entry there', () => {
		expect(OLDER_KINDS).toContain(OPERATOR_SHELL_SOURCE.kind)
		expect(OLDER_KINDS as readonly string[]).not.toContain(OPERATOR_SHELL_KEY)
		expect(OPERATOR_SHELL_SOURCE.kind).not.toBe('turn-context')
	})

	it('is accepted by this engine too, and told apart from other host context', () => {
		expect(isRuntimeContextMessageSource(message.source)).toBe(true)
		expect(isOperatorShellMessage(message)).toBe(true)
		expect(
			isOperatorShellMessage(
				createUserMessage('x', undefined, { type: 'runtime-context', kind: 'host-observation' }),
			),
		).toBe(false)
		expect(isOperatorShellMessage({ role: 'assistant', source: OPERATOR_SHELL_SOURCE })).toBe(false)
		expect(runtimeContextRowLabel(message)).toBe('Shell command you ran')
	})

	it('shows that the older check refuses a new kind, so the mark must not be one', () => {
		expect(olderAcceptsSource({ type: 'runtime-context', kind: 'operator-shell' })).toBe(false)
	})
})
