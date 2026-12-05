import type { StreamChunk } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { OpenRouterProvider } from '../client.js'

const content = { id: 'gen-test', choices: [{ delta: { content: 'Done' } }] }
const finish = { id: 'gen-test', choices: [{ delta: {}, finish_reason: 'stop' }] }
const usage = { prompt_tokens: 25_000, completion_tokens: 456, total_tokens: 25_456 }

afterEach(() => {
	vi.unstubAllGlobals()
})

async function streamChunks(...frames: object[]): Promise<StreamChunk[]> {
	const body = frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')
	vi.stubGlobal(
		'fetch',
		vi.fn().mockResolvedValue(
			new Response(`${body}data: [DONE]\n\n`, {
				headers: { 'Content-Type': 'text/event-stream' },
			}),
		),
	)
	const provider = new OpenRouterProvider({
		apiKey: 'test-key',
		baseUrl: 'https://example.test/api/v1',
	})
	const chunks: StreamChunk[] = []
	for await (const chunk of provider.chatStream({
		model: 'm',
		messages: [{ role: 'user', content: 'hi' }],
	})) {
		chunks.push(chunk)
	}
	return chunks
}

it.each([
	{ label: 'empty', frame: { id: 'gen-test', choices: [], usage }, id: 'gen-test' },
	{ label: 'omitted', frame: { usage }, id: '' },
])('emits trailing token usage with $label choices', async ({ frame, id }) => {
	const chunks = await streamChunks(content, finish, frame)

	expect(chunks).toHaveLength(3)
	expect(chunks[0]?.delta.content).toBe('Done')
	expect(chunks[1]?.finishReason).toBe('stop')
	expect(chunks[1]?.usage).toBeUndefined()
	expect(chunks[2]).toEqual({
		id,
		delta: {},
		usage: {
			promptTokens: 25_000,
			completionTokens: 456,
			totalTokens: 25_456,
			cachedTokens: 0,
			cacheWriteTokens: 0,
		},
	})
})

it('emits usage on a choice chunk once', async () => {
	const chunks = await streamChunks(content, { ...finish, usage })

	expect(chunks).toHaveLength(2)
	expect(chunks[0]?.usage).toBeUndefined()
	expect(chunks[1]).toMatchObject({
		finishReason: 'stop',
		usage: { totalTokens: 25_456 },
	})
})

it('ignores an empty choices frame without usage', async () => {
	const chunks = await streamChunks(content, { choices: [] }, finish)

	expect(chunks).toHaveLength(2)
	expect(chunks[1]?.finishReason).toBe('stop')
	expect(chunks[1]?.usage).toBeUndefined()
})
