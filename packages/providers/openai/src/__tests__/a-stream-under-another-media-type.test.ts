import type { ProviderRoute, StreamChunk } from '@namzu/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CodexProvider, OpenAIProvider } from '../index.js'

/**
 * A backend that sends a working event stream under a media type other than
 * `text/event-stream`, or with none at all, is still read as a stream. Refusing
 * it on the header alone broke every message on the ChatGPT subscription route.
 * A body that is plainly not a stream (a sign-in page, a JSON error) is still
 * refused before anything is parsed.
 */

const ROUTE: ProviderRoute = { providerId: 'codex', model: 'gpt-5.6-sol', chainIndex: 0 }

const encoder = new TextEncoder()
const frame = (event: Record<string, unknown>) =>
	`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`

const RESPONSES_STREAM = [
	frame({ type: 'response.created', response: { id: 'resp_1' } }),
	frame({ type: 'response.output_text.delta', delta: 'hello' }),
	frame({
		type: 'response.completed',
		response: {
			id: 'resp_1',
			output: [],
			usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
		},
	}),
].join('')

const CHAT_STREAM = `data: ${JSON.stringify({
	id: 'chatcmpl-1',
	object: 'chat.completion.chunk',
	choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: 'stop' }],
})}\n\ndata: [DONE]\n\n`

function body(chunks: readonly string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
			controller.close()
		},
	})
}

/** Answer the streaming request with `chunks` under `contentType`; anything else is a 404. */
function serve(chunks: readonly string[], contentType: string | undefined) {
	const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
		const path = new URL(String(url instanceof Request ? url.url : url)).pathname
		if (!path.endsWith('/responses') && !path.endsWith('/chat/completions')) {
			return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
		}
		const headers = new Headers()
		if (contentType) headers.set('content-type', contentType)
		return new Response(body(chunks), { status: 200, headers })
	})
	vi.stubGlobal('fetch', fetch)
	return fetch
}

function subscription() {
	return new CodexProvider({
		accessToken: 'fixture',
		accountId: 'fixture-account',
		model: ROUTE.model,
		maxRetries: 0,
	})
}

async function collect(stream: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
	const chunks: StreamChunk[] = []
	for await (const chunk of stream) chunks.push(chunk)
	return chunks
}

const PARAMS = {
	model: ROUTE.model,
	providerRoute: ROUTE,
	messages: [{ role: 'user' as const, content: 'hi' }],
}

afterEach(() => {
	vi.unstubAllGlobals()
})

describe('the ChatGPT subscription route', () => {
	it.each([
		['no media type', undefined],
		['application/octet-stream', 'application/octet-stream'],
		['text/plain', 'text/plain; charset=utf-8'],
		['text/event-stream', 'text/event-stream; charset=utf-8'],
	])('reads a working stream sent with %s', async (_name, contentType) => {
		serve([RESPONSES_STREAM], contentType)
		const chunks = await collect(subscription().chatStream(PARAMS))
		expect(chunks.some((chunk) => chunk.delta.content === 'hello')).toBe(true)
		expect(chunks.at(-1)).toMatchObject({ usage: { promptTokens: 3, completionTokens: 1 } })
	})

	it('reads a stream whose first chunks are only a byte-order mark and blank lines', async () => {
		serve(['﻿', '\n\n', ': keep-alive\n\n', RESPONSES_STREAM], undefined)
		const chunks = await collect(subscription().chatStream(PARAMS))
		expect(chunks.some((chunk) => chunk.delta.content === 'hello')).toBe(true)
	})

	it.each([
		['a sign-in page', ['  \n', '<html>sign in</html>'], 'text/html', 'text/html'],
		['a JSON body', ['{"detail":"PRIVATE_DETAIL"}'], 'application/json', 'application/json'],
		['an unlabelled page', ['<!doctype html>'], undefined, undefined],
	])('refuses %s before parsing it', async (_name, chunks, contentType, named) => {
		serve(chunks, contentType)
		const error = await collect(subscription().chatStream(PARAMS)).then(
			() => undefined,
			(caught: unknown) => caught,
		)
		expect(error).toMatchObject({ kind: 'bad_request', shouldRetry: false })
		expect(String(error)).toContain('endpoint did not return an event stream')
		if (named) expect(String(error)).toContain(`(it sent ${named})`)
		expect(String(error)).not.toContain('PRIVATE_DETAIL')
	})
})

describe('the Chat Completions route', () => {
	it('reads a working stream sent with no media type', async () => {
		serve([CHAT_STREAM], undefined)
		const provider = new OpenAIProvider({ apiKey: 'fixture', maxRetries: 0 })
		const chunks = await collect(
			provider.chatStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
		)
		expect(chunks.some((chunk) => chunk.delta.content === 'hello')).toBe(true)
	})
})
