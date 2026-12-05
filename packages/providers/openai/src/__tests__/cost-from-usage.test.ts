import type { ChatCompletionParams, TokenUsage } from '@namzu/sdk'
import { calculateCost, resolveModelPricing } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'

import { OpenAIProvider } from '../client.js'

async function usageOf(model: string, usage: Record<string, unknown>): Promise<TokenUsage> {
	const provider = new OpenAIProvider({ apiKey: 'test-key' })
	;(provider as unknown as { client: unknown }).client = {
		chat: {
			completions: {
				create: async () =>
					(async function* () {
						yield { id: 'c', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage }
					})(),
			},
		},
	}
	let last: TokenUsage | undefined
	for await (const chunk of provider.chatStream({
		model,
		messages: [{ role: 'user', content: 'hi' }],
	} as ChatCompletionParams)) {
		if (chunk.usage) last = chunk.usage
	}
	return last as TokenUsage
}

describe('OpenAI usage in, categories and cost out', () => {
	it.each([
		[
			'gpt-5.4 under the threshold, with a cached read',
			'gpt-5.4',
			{
				prompt_tokens: 100_000,
				completion_tokens: 1_000,
				total_tokens: 101_000,
				prompt_tokens_details: { cached_tokens: 40_000 },
			},
			(60_000 * 2.5 + 40_000 * 0.25 + 1_000 * 15) / 1e6,
		],
		[
			'gpt-5.4 above 272,000 input tokens',
			'gpt-5.4',
			{ prompt_tokens: 300_000, completion_tokens: 2_000, total_tokens: 302_000 },
			(300_000 * 5 + 2_000 * 22.5) / 1e6,
		],
		[
			'gpt-5.5 above 272,000 input tokens, with a cached read',
			'gpt-5.5',
			{
				prompt_tokens: 300_000,
				completion_tokens: 1_000,
				total_tokens: 301_000,
				prompt_tokens_details: { cached_tokens: 100_000 },
			},
			(200_000 * 10 + 100_000 * 1 + 1_000 * 45) / 1e6,
		],
	])('%s', async (_name, model, raw, expected) => {
		const usage = await usageOf(model, raw)
		expect(usage.billingRoute).toBe('api')
		const pricing = resolveModelPricing('openai', model)
		if (!pricing) throw new Error('no row')
		expect(calculateCost(usage, pricing).totalCost).toBeCloseTo(expected, 9)
	})
})
