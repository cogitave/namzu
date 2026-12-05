import { describe, expect, it, vi } from 'vitest'

import { DeepSeekProvider } from '../client.js'

/** A stream that closes without a finish reason was cut by the connection. */
function providerOver(chunks: unknown[]): DeepSeekProvider {
	const provider = new DeepSeekProvider({ apiKey: 'sk-test' })
	;(provider as unknown as { client: unknown }).client = {
		chat: {
			completions: {
				create: async () => ({
					async *[Symbol.asyncIterator]() {
						for (const c of chunks) yield c
					},
				}),
			},
		},
	}
	return provider
}

const drain = async (provider: DeepSeekProvider) => {
	const out: unknown[] = []
	for await (const c of provider.chatStream({
		model: 'deepseek-chat',
		messages: [{ role: 'user', content: 'q' }],
	})) {
		out.push(c)
	}
	return out
}

describe('a stream that closes before it says it is over', () => {
	it('is a retryable network failure, not a finished answer', async () => {
		const provider = providerOver([
			{
				id: 'c1',
				choices: [{ index: 0, delta: { content: 'The first hal' }, finish_reason: null }],
			},
		])
		await expect(drain(provider)).rejects.toMatchObject({ kind: 'network', providerId: 'deepseek' })
	})

	it('is not an error once a finish reason arrived', async () => {
		const provider = providerOver([
			{ id: 'c1', choices: [{ index: 0, delta: { content: 'done' }, finish_reason: 'stop' }] },
		])
		await expect(drain(provider)).resolves.toHaveLength(1)
	})
})

it.each([
	['text/event-stream; charset=utf-8', 'data: {"error":{"code":"429"}}\n\n', 'throttle'],
	['text/event-stream', 'event: thread.run.delta\ndata: {"secret": private-frame\n\n', 'server'],
	['application/json', '{"choices":[]}', 'bad_request'],
])('classifies the response with media type %s and body %s', async (contentType, body, kind) => {
	vi.stubGlobal(
		'fetch',
		vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValue(new Response(body, { headers: { 'Content-Type': contentType } })),
	)
	const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
	try {
		const error = await drain(new DeepSeekProvider({ apiKey: 'fixture' })).catch(
			(error: unknown) => error,
		)
		expect(error).toMatchObject({ kind, providerId: 'deepseek' })
		expect(String(error)).not.toContain('private-frame')
		expect(consoleError).not.toHaveBeenCalled()
	} finally {
		consoleError.mockRestore()
		vi.unstubAllGlobals()
	}
})

it('preserves the caller reason when the response goes silent', async () => {
	const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => {
		const signal = options?.signal
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				stream.enqueue(
					new TextEncoder().encode(
						'data: {"id":"c1","choices":[{"delta":{"content":"partial"}}]}\n\n',
					),
				)
				signal?.addEventListener(
					'abort',
					() => stream.error(new DOMException('Aborted', 'AbortError')),
					{ once: true },
				)
			},
		})
		return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
	})
	vi.stubGlobal('fetch', fetch)
	try {
		const provider = new DeepSeekProvider({ apiKey: 'fixture', maxRetries: 2 })
		const controller = new AbortController()
		const reason = new Error('stop the stream')
		const stream = provider
			.chatStream({
				model: 'deepseek-chat',
				messages: [{ role: 'user', content: 'go' }],
				signal: controller.signal,
			})
			[Symbol.asyncIterator]()

		expect((await stream.next()).value).toMatchObject({ delta: { content: 'partial' } })
		const next = stream.next()
		controller.abort(reason)
		await expect(next).rejects.toBe(reason)
		expect(fetch).toHaveBeenCalledTimes(1)
	} finally {
		vi.unstubAllGlobals()
	}
})
