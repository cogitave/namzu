import { afterEach, describe, expect, it, vi } from 'vitest'

import { DeepSeekProvider } from '../client.js'

const frame = (delta: Record<string, unknown>) =>
	`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`

/** A body that sends one delta and then stays open without a byte. */
function stalledResponse(): { response: Response; controller: AbortController } {
	const body = new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(new TextEncoder().encode(frame({ role: 'assistant', content: 'The first hal' })))
		},
	})
	return {
		response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }),
		controller: new AbortController(),
	}
}

afterEach(() => vi.useRealTimers())

describe('a stream that goes silent after the response started', () => {
	it('fails as a network error once the request timeout passes without an event', async () => {
		vi.useFakeTimers()
		const provider = new DeepSeekProvider({ apiKey: 'sk-test', timeout: 5_000 })
		const { response, controller } = stalledResponse()
		const pending = Object.assign(Promise.resolve({}), {
			withResponse: async () => ({ data: { controller }, response }),
		})
		;(provider as unknown as { client: unknown }).client = {
			timeout: 5_000,
			chat: { completions: { create: () => pending } },
		}
		const seen: unknown[] = []
		const run = (async () => {
			for await (const c of provider.chatStream({
				model: 'deepseek-chat',
				messages: [{ role: 'user', content: 'q' }],
			})) {
				seen.push(c)
			}
		})()
		const outcome = expect(run).rejects.toMatchObject({ kind: 'network', providerId: 'deepseek' })
		await vi.advanceTimersByTimeAsync(5_000)
		await outcome
		expect(controller.signal.aborted).toBe(true)
	})
})
