import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnthropicProvider } from '../client.js'

/**
 * A backend that sends a working event stream under a media type other than
 * `text/event-stream`, or with none at all, is still read as a stream. Refusing
 * it on the header alone broke every message on such a route. A body that is
 * plainly not a stream (a sign-in page, a JSON error) is still refused before
 * anything is parsed, and its content is never echoed.
 */

const encoder = new TextEncoder()

const event = (type: string, payload: Record<string, unknown>) =>
	`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`

const STREAM = [
	event('message_start', {
		message: {
			id: 'msg_1',
			type: 'message',
			role: 'assistant',
			content: [],
			usage: { input_tokens: 3 },
		},
	}),
	event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
	event('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } }),
	event('content_block_stop', { index: 0 }),
	event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }),
	event('message_stop', {}),
].join('')

function body(chunks: readonly string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
			controller.close()
		},
	})
}

function serve(chunks: readonly string[], contentType: string | undefined) {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof globalThis.fetch>(async () => {
			const headers = new Headers()
			if (contentType) headers.set('content-type', contentType)
			return new Response(body(chunks), { status: 200, headers })
		}),
	)
}

async function drain(): Promise<unknown[]> {
	const provider = new AnthropicProvider({ apiKey: 'test-key', maxRetries: 0 })
	const out: unknown[] = []
	for await (const chunk of provider.chatStream({
		model: 'claude-sonnet-4-5',
		messages: [{ role: 'user', content: 'hi' }],
	}))
		out.push(chunk)
	return out
}

const saysHello = (chunks: unknown[]) =>
	chunks.some((chunk) => (chunk as { delta?: { content?: string } }).delta?.content === 'hello')

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('a stream sent under another media type', () => {
	it.each([
		['no media type', undefined],
		['application/octet-stream', 'application/octet-stream'],
		['text/plain', 'text/plain; charset=utf-8'],
		['text/event-stream', 'text/event-stream; charset=utf-8'],
	])('is read when sent with %s', async (_name, contentType) => {
		serve([STREAM], contentType)
		expect(saysHello(await drain())).toBe(true)
	})

	it('is read when its first chunks are only a byte-order mark and blank lines', async () => {
		serve(['\uFEFF', '\n\n', ': keep-alive\n\n', STREAM], undefined)
		expect(saysHello(await drain())).toBe(true)
	})

	it.each([
		['a sign-in page', ['  \n', '<html>sign in</html>'], 'text/html', 'text/html'],
		['a JSON body', ['{"detail":"PRIVATE_DETAIL"}'], 'application/json', 'application/json'],
		['an unlabelled page', ['<!doctype html>'], undefined, undefined],
	])('is refused for %s before parsing it', async (_name, chunks, contentType, named) => {
		serve(chunks, contentType)
		const error = await drain().then(
			() => undefined,
			(caught: unknown) => caught,
		)
		expect(error).toMatchObject({ kind: 'bad_request', shouldRetry: false })
		expect(String(error)).toContain('endpoint did not return an event stream')
		if (named) expect(String(error)).toContain(`(it sent ${named})`)
		expect(String(error)).not.toContain('PRIVATE_DETAIL')
	})
})
