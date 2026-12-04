import type { ChatCompletionParams, StreamChunk, TokenUsage } from '@namzu/sdk'
import { calculateCost, resolveModelPricing } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import { AnthropicProvider } from '../client.js'

type Frame = Record<string, unknown>

async function lastUsage(
	frames: Frame[],
	request: Partial<ChatCompletionParams> = {},
	subscription = false,
) {
	const provider = new AnthropicProvider(
		subscription ? { authToken: 'fixture' } : { apiKey: 'fixture' },
	)
	;(provider as unknown as { client: unknown }).client = {
		messages: {
			create: async () =>
				(async function* () {
					for (const frame of frames) yield frame
					yield { type: 'message_stop' }
				})(),
		},
	}
	const chunks: StreamChunk[] = []
	for await (const chunk of provider.chatStream({
		model: 'claude-sonnet-4-6',
		messages: [{ role: 'user', content: 'hi' }],
		...request,
	})) {
		chunks.push(chunk)
	}
	return chunks.flatMap((c) => (c.usage ? [c.usage] : [])).at(-1) as TokenUsage
}

const frames = (usage: Record<string, unknown>): Frame[] => [
	{ type: 'message_start', message: { id: 'm', usage: { ...usage, output_tokens: 1 } } },
	{ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 200 } },
]

describe('Anthropic usage in, categories and cost out', () => {
	const pricing = resolveModelPricing('anthropic', 'claude-sonnet-4-6')
	if (!pricing) throw new Error('no row')

	it.each([
		[
			'five-minute write',
			{
				input_tokens: 10,
				cache_creation_input_tokens: 20_000,
				cache_read_input_tokens: 0,
				cache_creation: { ephemeral_5m_input_tokens: 20_000, ephemeral_1h_input_tokens: 0 },
			},
			(10 * 3 + 20_000 * 3.75 + 200 * 15) / 1e6,
		],
		[
			'one-hour write',
			{
				input_tokens: 10,
				cache_creation_input_tokens: 20_000,
				cache_read_input_tokens: 0,
				cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 20_000 },
			},
			(10 * 3 + 20_000 * 6 + 200 * 15) / 1e6,
		],
		[
			'warm read',
			{ input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 50_000 },
			(10 * 3 + 50_000 * 0.3 + 200 * 15) / 1e6,
		],
		[
			'US-only inference',
			{
				input_tokens: 10,
				cache_creation_input_tokens: 0,
				cache_read_input_tokens: 0,
				inference_geo: 'us',
			},
			1.1 * ((10 * 3 + 200 * 15) / 1e6),
		],
	])('%s', async (_name, raw, expected) => {
		const usage = await lastUsage(frames(raw))
		expect(usage.billingRoute).toBe('api')
		expect(calculateCost(usage, pricing).totalCost).toBeCloseTo(expected, 9)
	})
})

it('records authenticated subscription usage as included in the plan', async () => {
	const input = await lastUsage(frames({ input_tokens: 10, cache_read_input_tokens: 90 }), {}, true)
	const pricing = resolveModelPricing('anthropic', 'claude-sonnet-4-6')
	if (!pricing) throw new Error('no row')
	expect(input.billingRoute).toBe('subscription')
	expect(calculateCost(input, pricing)).toMatchObject({
		totalCost: 0,
		unpricedTokens: 0,
		includedTokens: 300,
	})
})
