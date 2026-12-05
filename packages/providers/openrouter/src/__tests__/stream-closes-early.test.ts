import { afterEach, describe, expect, it, vi } from 'vitest'

import { OpenRouterProvider } from '../client.js'

/** A stream that closes without a finish reason was cut by the connection. */

afterEach(() => {
	vi.unstubAllGlobals()
})

const frame = (finishReason: string | null, content = 'x') =>
	`data: ${JSON.stringify({
		id: 'gen-test',
		choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
	})}\n\n`

async function drain(
	body: string | ReadableStream<Uint8Array>,
	contentType = 'text/event-stream',
): Promise<unknown[]> {
	vi.stubGlobal(
		'fetch',
		vi
			.fn()
			.mockResolvedValue(
				new Response(body, { status: 200, headers: { 'Content-Type': contentType } }),
			),
	)
	const provider = new OpenRouterProvider({
		apiKey: 'test-key',
		baseUrl: 'https://example.test/api/v1',
	})
	const out: unknown[] = []
	for await (const chunk of provider.chatStream({
		model: 'm',
		messages: [{ role: 'user', content: 'hi' }],
	})) {
		out.push(chunk)
	}
	return out
}

describe('a stream that closes before it says it is over', () => {
	it('cancels the response body when the consumer exits early', async () => {
		const bytes = new TextEncoder().encode(frame(null).repeat(3))
		const cancel = vi.fn()
		const body = new ReadableStream({
			start(controller) {
				controller.enqueue(bytes)
			},
			cancel,
		})
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(
					new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
				),
		)
		const provider = new OpenRouterProvider({
			apiKey: 'test-key',
			baseUrl: 'https://example.test/api/v1',
		})

		let content = ''
		for await (const chunk of provider.chatStream({
			model: 'm',
			messages: [{ role: 'user', content: 'hi' }],
		})) {
			content += chunk.delta.content
			if (content === 'xxx') break
		}

		expect(cancel).toHaveBeenCalledTimes(1)
		expect(body.locked).toBe(false)
	})

	it('is a retryable network failure when it just ends', async () => {
		await expect(drain(frame(null, 'The first hal'))).rejects.toMatchObject({
			kind: 'network',
			providerId: 'openrouter',
		})
	})

	it('is a retryable network failure when only [DONE] closes it', async () => {
		await expect(drain(`${frame(null, 'The first hal')}data: [DONE]\n\n`)).rejects.toMatchObject({
			kind: 'network',
			providerId: 'openrouter',
		})
	})

	it('is not an error once a finish reason arrived', async () => {
		await expect(
			drain(`${frame(null, 'Done')}${frame('stop', '')}data: [DONE]\n\n`),
		).resolves.toHaveLength(2)
		await expect(drain(frame('stop'))).resolves.toHaveLength(1)
	})
})

it.each(['\n', '\r\n', '\r'])('reads complete SSE events with %j line endings', async (ending) => {
	const wire = [
		': keep-alive',
		'event:chunk\nid:0',
		'data:{"id":"gen-test",\ndata: "choices":[{"delta":{"content":"Çağrı 🐈 界"},"finish_reason":"stop"}]}',
		'data:[DONE]',
		'data:{"id":"ignored","choices":[{"delta":{"content":"ignored"}}]}',
		'',
	].join('\n\n')
	const bytes = new TextEncoder().encode(wire.replaceAll('\n', ending))
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
			controller.close()
		},
	})
	await expect(drain(body)).resolves.toEqual([
		expect.objectContaining({
			delta: expect.objectContaining({ content: 'Çağrı 🐈 界' }),
			finishReason: 'stop',
		}),
	])
})

it('reports a non-retryable error for a successful HTML response', async () => {
	await expect(drain('<html>login</html>', 'text/html')).rejects.toMatchObject({
		kind: 'bad_request',
		shouldRetry: false,
		message: expect.stringContaining('endpoint did not return an event stream'),
	})
})
