import { EventType, type Message } from '@ag-ui/core'
import { MessageSchema } from '@ag-ui/core/schemas'
import {
	InMemorySessionLog,
	type SessionRecordDraft,
	generateMessageId,
	generateProjectId,
	generateSessionId,
	generateTurnId,
} from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import { AGUIRequestError } from '../errors.js'
import { fromNamzuMessages, toNamzuMessages } from '../messages.js'
import { AGUITurnUI } from '../ui.js'

const parse = (input: unknown): Message => MessageSchema.parse(input)
const call = (id = 'call:1', args = '{ "city": "Paris" }') => ({
	id,
	type: 'function' as const,
	function: { name: 'weather', arguments: args },
})
const assistant = (calls = [call()]) =>
	parse({ id: 'assistant', role: 'assistant', content: 'Checking.', toolCalls: calls })
const tool = (id = 'result', toolCallId = 'call:1') =>
	parse({ id, role: 'tool', toolCallId, content: 'Sunny' })

describe('toNamzuMessages', () => {
	it.each([
		{ history: [{ id: 'secret-id', role: 'system', content: 'secret policy' }] },
		{
			history: [
				{ id: 'secret-id', role: 'tool', toolCallId: 'secret-call', content: 'secret output' },
			],
		},
		{ history: [{ id: 'secret-id', role: 'secret-invalid-role', content: 'secret content' }] },
		{
			history: [
				{
					id: 'secret-id',
					role: 'user',
					content: [{ type: 'binary', mimeType: 'secret-type', data: 'YQ==' }],
				},
			],
		},
	])(
		'classifies invalid history as a public 422 without exposing its values: %j',
		({ history }) => {
			const convert = () => toNamzuMessages(history as Message[])
			expect(convert).toThrow(AGUIRequestError)
			expect(convert).toThrow(
				expect.objectContaining({ status: 422, code: 'INVALID_MESSAGE_HISTORY' }),
			)
			try {
				convert()
			} catch (error) {
				expect((error as Error).message).not.toContain('secret')
			}
		},
	)

	it('preserves conversation and complete parallel tool rounds without carrying client metadata', () => {
		const history = [
			parse({ id: 'user', role: 'user', content: 'Weather?', metadata: { tenantId: 'untrusted' } }),
			assistant([call(), call('call:2')]),
			tool('second-result', 'call:2'),
			tool(),
			parse({ id: 'answer', role: 'assistant', content: 'It is sunny.' }),
		]
		expect(toNamzuMessages(history)).toEqual([
			{ role: 'user', content: 'Weather?' },
			{ role: 'assistant', content: 'Checking.', toolCalls: [call(), call('call:2')] },
			{ role: 'tool', toolCallId: 'call:2', content: 'Sunny' },
			{ role: 'tool', toolCallId: 'call:1', content: 'Sunny' },
			{ role: 'assistant', content: 'It is sunny.' },
		])
	})

	it.each(['system', 'developer'])('requires explicit trust for %s messages', (role) => {
		const history = [parse({ id: 'policy', role, content: 'Trusted policy' })]
		expect(() => toNamzuMessages(history)).toThrow('allowSystemMessages: true')
		expect(toNamzuMessages(history, { allowSystemMessages: true })).toEqual([
			{ role: 'system', content: 'Trusted policy' },
		])
	})

	it('omits display-only messages even inside tool rounds, without leaking reasoning', () => {
		expect(
			toNamzuMessages([
				assistant(),
				parse({ id: 'thought', role: 'reasoning', content: 'Private', encryptedValue: 'opaque' }),
				parse({ id: 'card', role: 'activity', activityType: 'card', content: { text: 'A card' } }),
				tool(),
			]),
		).toEqual([
			{ role: 'assistant', content: 'Checking.', toolCalls: [call()] },
			{ role: 'tool', toolCallId: 'call:1', content: 'Sunny' },
		])
	})

	it('shows a stored command result as plain text, and any other result as it is', () => {
		const shown = fromNamzuMessages([
			{
				role: 'assistant',
				content: null,
				toolCalls: [
					{ id: 'call:1', type: 'function', function: { name: 'bash', arguments: '{}' } },
					{ id: 'call:2', type: 'function', function: { name: 'read_file', arguments: '{}' } },
				],
			},
			{ role: 'tool', toolCallId: 'call:1', content: '\u001b[31mfail\u001b[0m\n 50%\r100%' },
			{ role: 'tool', toolCallId: 'call:2', content: 'a,b\rc,d' },
		])
		expect(shown).toEqual([
			expect.objectContaining({ role: 'assistant' }),
			expect.objectContaining({ role: 'tool', toolCallId: 'call:1', content: 'fail\n100%' }),
			expect.objectContaining({ role: 'tool', toolCallId: 'call:2', content: 'a,b\rc,d' }),
		])
	})

	it('preserves tool error verdicts and absent assistant text', () => {
		expect(
			toNamzuMessages([
				parse({ id: 'assistant', role: 'assistant', toolCalls: [call()] }),
				parse({
					id: 'result',
					role: 'tool',
					toolCallId: 'call:1',
					content: 'Failed',
					error: 'Failed',
				}),
			]),
		).toEqual([
			{ role: 'assistant', content: null, toolCalls: [call()] },
			{ role: 'tool', toolCallId: 'call:1', content: 'Failed', isError: true },
		])
	})

	it.each([
		{ metadata: { namzu: { isError: true } }, isError: true },
		{ metadata: { namzu: { isError: false } }, isError: undefined },
		{ metadata: { namzu: { isError: 'true' } }, isError: undefined },
		{ metadata: { namzu: { isError: 1 } }, isError: undefined },
		{ metadata: { namzu: { isError: null } }, isError: undefined },
		{ metadata: { namzu: null }, isError: undefined },
		{ metadata: { namzu: [] }, isError: undefined },
		{ metadata: { namzu: 'true' }, isError: undefined },
		{ metadata: { namzu: true }, isError: undefined },
		{ metadata: { isError: true }, isError: undefined },
		{ metadata: { namzu: { approved: true } }, isError: undefined },
	])('projects only a literal tool failure verdict from metadata: %j', ({ metadata, isError }) => {
		const result = toNamzuMessages([
			assistant(),
			parse({ id: 'result', role: 'tool', toolCallId: 'call:1', content: 'Tool output', metadata }),
		])
		expect(result[1]).toEqual({
			role: 'tool',
			toolCallId: 'call:1',
			content: 'Tool output',
			...(isError ? { isError } : {}),
		})
	})

	it('keeps an official error verdict when metadata claims success', () => {
		const result = toNamzuMessages([
			assistant(),
			parse({
				id: 'result',
				role: 'tool',
				toolCallId: 'call:1',
				content: 'Failed',
				error: 'Failed',
				metadata: { namzu: { isError: false } },
			}),
		])
		expect(result[1]).toMatchObject({ isError: true })
	})

	it.each([
		{ name: 'unmatched result', history: [tool()], error: 'unmatched tool result' },
		{
			name: 'duplicate result',
			history: [assistant(), tool(), tool('another-result')],
			error: 'duplicate tool result',
		},
		{ name: 'pending call', history: [assistant()], error: 'unresolved tool calls' },
		{
			name: 'interrupted tool batch',
			history: [assistant(), parse({ id: 'next', role: 'user', content: 'Go on' }), tool()],
			error: 'unresolved tool calls',
		},
		{
			name: 'duplicate call IDs',
			history: [assistant([call(), call()]), tool()],
			error: 'duplicate tool call ID',
		},
		{
			name: 'invalid arguments',
			history: [assistant([call('call:1', '{')]), tool()],
			error: 'invalid JSON arguments',
		},
		{
			name: 'duplicate message IDs',
			history: [
				parse({ id: 'same', role: 'user', content: 'Hi' }),
				parse({ id: 'same', role: 'reasoning', content: 'Thought' }),
			],
			error: 'duplicate message ID',
		},
	])('rejects $name before history can reach query repair', ({ history, error }) => {
		expect(() => toNamzuMessages(history)).toThrow(error)
	})

	it('copies supported inline image/document data and preserves text and attachment order', () => {
		const message = parse({
			id: 'multimodal',
			role: 'user',
			content: [
				{ type: 'text', text: 'First' },
				{ type: 'image', source: { type: 'data', value: 'aW1hZ2U=', mimeType: 'image/png' } },
				{ type: 'text', text: 'Second' },
				{ type: 'document', source: { type: 'data', value: 'cGRm', mimeType: 'application/pdf' } },
				{ type: 'document', source: { type: 'data', value: 'dGV4dA==', mimeType: 'text/plain' } },
			],
		})
		expect(toNamzuMessages([message])).toEqual([
			{
				role: 'user',
				content: 'First\nSecond',
				attachments: [
					{ type: 'image', data: 'aW1hZ2U=', mediaType: 'image/png' },
					{ type: 'document', data: 'cGRm', mediaType: 'application/pdf' },
					{ type: 'document', data: 'dGV4dA==', mediaType: 'text/plain' },
				],
			},
		])
	})

	it.each([
		{ type: 'image', source: { type: 'url', value: 'https://example.com/image.png' } },
		{ type: 'document', source: { type: 'url', value: 'file:///private.pdf' } },
		{ type: 'image', source: { type: 'file', value: 'file-abc123', provider: 'openai' } },
		{ type: 'audio', source: { type: 'data', value: 'YXVkaW8=', mimeType: 'audio/wav' } },
		{ type: 'video', source: { type: 'data', value: 'dmlkZW8=', mimeType: 'video/mp4' } },
		{ type: 'image', source: { type: 'data', value: '!!!', mimeType: 'image/png' } },
		{ type: 'image', source: { type: 'data', value: 'YQ==', mimeType: 'text/plain' } },
	])('refuses unsupported rich content instead of dropping it: %j', (part) => {
		const message = parse({ id: 'rich', role: 'user', content: [part] })
		expect(() => toNamzuMessages([message])).toThrow('Cannot convert AG-UI history')
	})

	it('keeps a text-only tool result a string and maps media parts to result blocks in order', () => {
		const withParts = (content: unknown) =>
			toNamzuMessages([
				assistant(),
				parse({ id: 'result', role: 'tool', toolCallId: 'call:1', content }),
			])[1]
		expect(
			withParts([
				{ type: 'text', text: 'Sun' },
				{ type: 'text', text: 'ny' },
			]),
		).toEqual({ role: 'tool', toolCallId: 'call:1', content: 'Sunny' })
		expect(
			withParts([
				{ type: 'text', text: 'Chart:' },
				{ type: 'image', source: { type: 'data', value: 'aW1hZ2U=', mimeType: 'image/png' } },
				{ type: 'document', source: { type: 'data', value: 'cGRm', mimeType: 'application/pdf' } },
			]),
		).toEqual({
			role: 'tool',
			toolCallId: 'call:1',
			content: [
				{ type: 'text', text: 'Chart:' },
				{ type: 'image', data: 'aW1hZ2U=', mediaType: 'image/png' },
				{ type: 'document', data: 'cGRm', mediaType: 'application/pdf' },
			],
		})
	})

	it.each([
		{ type: 'image', source: { type: 'url', value: 'https://example.com/a.png' } },
		{ type: 'image', source: { type: 'file', value: 'file-abc' } },
		{ type: 'audio', source: { type: 'data', value: 'YXVkaW8=', mimeType: 'audio/wav' } },
		{ type: 'video', source: { type: 'data', value: 'dmlkZW8=', mimeType: 'video/mp4' } },
		{ type: 'image', source: { type: 'data', value: '!!!', mimeType: 'image/png' } },
	])('refuses a tool result part it cannot carry: %j', (part) => {
		const message = parse({ id: 'result', role: 'tool', toolCallId: 'call:1', content: [part] })
		expect(() => toNamzuMessages([assistant(), message])).toThrow(
			expect.objectContaining({ status: 422, code: 'INVALID_MESSAGE_HISTORY' }),
		)
	})

	it.each([
		{ type: 'binary', mimeType: 'image/png', data: 'aW1hZ2U=' },
		{ type: 'binary', mimeType: 'application/pdf', id: 'remote-attachment' },
	])('answers a 0.x binary part with a 422 that names the replacement: %j', (part) => {
		const old = { id: 'old', role: 'user', content: [part] }
		const convert = () => toNamzuMessages([old as unknown as Message])
		expect(convert).toThrow(
			expect.objectContaining({ status: 422, code: 'INVALID_MESSAGE_HISTORY' }),
		)
		expect(convert).toThrow('binary content at message index 0 is not part of AG-UI 1.0')
		expect(() => MessageSchema.parse(old)).toThrow()
	})

	it('validates JavaScript callers against the official message schema', () => {
		const malformed = { id: 'bad', role: 'user', content: [{ type: 'unknown' }] }
		expect(() => toNamzuMessages([malformed as Message])).toThrow('invalid message at index 0')
	})

	it('refuses unsupported encrypted conversational content', () => {
		const message = parse({ id: 'encrypted', role: 'assistant', encryptedValue: 'opaque' })
		expect(() => toNamzuMessages([message])).toThrow('encrypted assistant content is unsupported')
	})

	it('does not retain mutable aliases to input tool calls', () => {
		const message = assistant()
		const result = toNamzuMessages([message, tool()])
		if (message.role === 'assistant' && message.toolCalls?.[0]) {
			message.toolCalls[0].function.arguments = '{ "changed": true }'
		}
		expect(result[0]).toMatchObject({ toolCalls: [call()] })
	})
})

describe('display history from a namzu session', () => {
	it('shows the answer as the turn settled it, never the text the model first wrote', async () => {
		// A guardrail rewrote the answer. The raw text stays in the log for
		// audit; every fold applies `message_replaced`, so the snapshot a
		// client renders has the rewritten answer.
		const sessionId = generateSessionId()
		const log = new InMemorySessionLog({ sessionId })
		const lease = await log.claim({ holder: 'ag-ui-test', ttlMs: 60_000 })
		if (lease === null) throw new Error('a fresh log refused its lease')
		const turnId = generateTurnId()
		const prompt = generateMessageId()
		const answer = generateMessageId()
		const append = (draft: SessionRecordDraft) => log.append(lease, draft)
		await append({
			type: 'session_started',
			projectId: generateProjectId(),
			cwd: '/workspace',
			agent: { id: 'agent', name: 'Agent' },
		})
		await log.beginTurn(lease, {
			turnId,
			userMessageId: prompt,
			config: { model: 'model', tokenBudget: 1_000, timeoutMs: 60_000 },
		})
		await append({
			type: 'message',
			turnId,
			messageId: prompt,
			role: 'user',
			kind: 'prompt',
			content: { role: 'user', content: 'Show me the key' },
		})
		await append({
			type: 'message',
			turnId,
			messageId: answer,
			role: 'assistant',
			content: { role: 'assistant', content: 'The key is sk-live-secret' },
		})
		await append({
			type: 'message_replaced',
			turnId,
			targetMessageId: answer,
			content: { role: 'assistant', content: 'The key is [redacted]' },
			reason: 'guardrail_rewritten',
		})

		const ui = new AGUITurnUI(null)
		ui.setInitialMessages(fromNamzuMessages(await log.messages()))
		const [snapshot] = ui.drain()

		// Each message carries the durable id its own record was given —
		// `fromNamzuMessages` now emits the namzu id directly, not a
		// positional placeholder, so a client that round-trips it back
		// unmodified (`toNamzuMessages({ trustMessageIds: true })`) lets
		// `query()` reconcile it by id.
		expect(snapshot).toEqual({
			type: EventType.MESSAGES_SNAPSHOT,
			messages: [
				{ id: prompt, role: 'user', content: 'Show me the key' },
				{ id: answer, role: 'assistant', content: 'The key is [redacted]' },
			],
		})
		expect(JSON.stringify(snapshot)).not.toContain('sk-live-secret')
	})

	it('carries tool calls and results, marks a failed result, and leaves system text out', () => {
		const messages = fromNamzuMessages(
			[
				{ role: 'system', content: 'private instructions' },
				{ role: 'user', content: 'Weather?' },
				{
					role: 'assistant',
					content: null,
					toolCalls: [
						{ id: 'call:1', type: 'function', function: { name: 'weather', arguments: '{}' } },
					],
				},
				{ role: 'tool', toolCallId: 'call:1', content: 'unavailable', isError: true },
			],
			{ idPrefix: 'h-' },
		)

		expect(messages).toEqual([
			{ id: 'h-1', role: 'user', content: 'Weather?' },
			{
				id: 'h-2',
				role: 'assistant',
				toolCalls: [
					{ id: 'call:1', type: 'function', function: { name: 'weather', arguments: '{}' } },
				],
			},
			{
				id: 'h-3',
				role: 'tool',
				toolCallId: 'call:1',
				content: 'unavailable',
				metadata: { namzu: { isError: true } },
			},
		])
		for (const message of messages) expect(MessageSchema.safeParse(message).success).toBe(true)
		expect(JSON.stringify(messages)).not.toContain('private instructions')
		// The round trip back is admissible history, the failure verdict included.
		expect(toNamzuMessages(messages).at(-1)).toMatchObject({ role: 'tool', isError: true })
	})
})
