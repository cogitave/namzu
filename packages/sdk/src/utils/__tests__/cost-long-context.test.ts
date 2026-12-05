import { describe, expect, it } from 'vitest'

import { resolveModelPricing } from '../../pricing/index.js'
import type { TokenUsage } from '../../types/common/index.js'
import { calculateCost } from '../cost.js'

const usage = (over: Partial<TokenUsage>): TokenUsage => ({
	promptTokens: 0,
	completionTokens: 0,
	totalTokens: 0,
	cachedTokens: 0,
	cacheWriteTokens: 0,
	...over,
})

describe('a length-tiered rate card', () => {
	const sol = resolveModelPricing('openai', 'gpt-6-sol')
	if (!sol) throw new Error('gpt-6-sol has no row')

	it('prices a prompt at the threshold at the standard rates', () => {
		const cost = calculateCost(
			usage({ promptTokens: 272_000, cachedTokens: 72_000, completionTokens: 1_000_000 }),
			sol,
		)
		// 200k fresh at $2, 72k cached at $0.20, 1M output at $10.
		expect(cost.totalCost).toBeCloseTo(0.4 + 0.0144 + 10, 6)
	})

	it('prices the whole of a longer request at the long-context rates', () => {
		const cost = calculateCost(
			usage({ promptTokens: 300_000, cachedTokens: 100_000, completionTokens: 1_000_000 }),
			sol,
		)
		// 200k fresh at $4, 100k cached at $0.40, 1M output at $15.
		expect(cost.totalCost).toBeCloseTo(0.8 + 0.04 + 15, 6)
	})

	it('doubles the tiered price in fast mode and leaves ultrafast unpriced', () => {
		const long = usage({ promptTokens: 300_000, completionTokens: 1_000_000 })
		expect(calculateCost({ ...long, speed: 'fast' }, sol).totalCost).toBeCloseTo(2 * (1.2 + 15), 6)
		expect(
			calculateCost({ ...long, totalTokens: 1_300_000, speed: 'ultrafast' }, sol).unpricedTokens,
		).toBeGreaterThan(0)
	})

	it('has a row for every gpt-6 id the API lists', () => {
		for (const id of [
			'gpt-6-astra',
			'gpt-6-luna',
			'gpt-6-sol',
			'gpt-6.1-sol',
			'gpt-6.1-terra',
			'gpt-6.2-astra',
			'gpt-6.2-sol',
		]) {
			expect(resolveModelPricing('openai', id)?.longContext?.aboveInputTokens, id).toBe(272_000)
		}
	})
})

describe('the gpt-5.6 length tier and the Haiku 5.5 US-only surcharge', () => {
	it.each([
		['gpt-5.6-sol', 10, 45, 1],
		['gpt-5.6-terra', 4, 18, 0.4],
		['gpt-5.6-luna', 0.4, 1.8, 0.04],
	])(
		'%s prices a long prompt at the vendor tier, and fast at twice that',
		(id, inp, out, cached) => {
			const card = resolveModelPricing('openai', id)
			if (!card) throw new Error(`${id} has no row`)
			const long = usage({
				promptTokens: 300_000,
				cachedTokens: 100_000,
				completionTokens: 1_000_000,
			})
			const standard = (200_000 * inp + 100_000 * cached + 1_000_000 * out) / 1_000_000
			expect(calculateCost(long, card).totalCost).toBeCloseTo(standard, 6)
			expect(calculateCost({ ...long, speed: 'fast' }, card).totalCost).toBeCloseTo(2 * standard, 6)
		},
	)

	it('claude-haiku-5-5 carries 1.1x US-only at the base and the long tier', () => {
		const card = resolveModelPricing('anthropic', 'claude-haiku-5-5')
		if (!card) throw new Error('claude-haiku-5-5 has no row')
		expect(card.usMultiplier).toBe(1.1)
		for (const promptTokens of [1_000_000 / 10, 200_000]) {
			const u = usage({ promptTokens, completionTokens: 100_000 })
			const base = calculateCost(u, card).totalCost
			expect(calculateCost({ ...u, inferenceGeo: 'us' }, card).totalCost).toBeCloseTo(base * 1.1, 9)
		}
	})
})
