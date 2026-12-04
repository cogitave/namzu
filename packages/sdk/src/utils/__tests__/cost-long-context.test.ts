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
