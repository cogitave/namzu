import { afterEach, describe, expect, it, vi } from 'vitest'

import { openAIEventStream } from '../event-stream.js'

const frame = (delta: Record<string, unknown>) =>
	`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`

afterEach(() => vi.useRealTimers())

describe('a stream that goes silent after the response started', () => {
	it('fails as a network error and aborts the request once the idle limit passes', async () => {
		vi.useFakeTimers()
		const body = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(new TextEncoder().encode(frame({ role: 'assistant', content: 'The first hal' })))
			},
		})
		const controller = new AbortController()
		const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } })
		const pending = Object.assign(Promise.resolve({} as AsyncIterable<unknown>), {
			withResponse: async () => ({ data: { controller }, response }),
		})
		const stream = await openAIEventStream(pending, 'openai', 5_000)
		const seen: unknown[] = []
		const run = (async () => {
			for await (const c of stream) seen.push(c)
		})()
		const outcome = expect(run).rejects.toMatchObject({ kind: 'network', providerId: 'openai' })
		await vi.advanceTimersByTimeAsync(5_000)
		await outcome
		expect(seen).toHaveLength(1)
		expect(controller.signal.aborted).toBe(true)
	})
})
