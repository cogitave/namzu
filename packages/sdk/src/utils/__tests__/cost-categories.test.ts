import { describe, expect, it } from 'vitest'

import { resolveModelPricing } from '../../pricing/index.js'
import type { TokenUsage } from '../../types/common/index.js'
import { type ModelPricing, calculateCost, formatCost } from '../cost.js'

const usage = (over: Partial<TokenUsage>): TokenUsage => ({
	promptTokens: 0,
	completionTokens: 0,
	totalTokens: 0,
	cachedTokens: 0,
	cacheWriteTokens: 0,
	...over,
})

const card = (provider: string, model: string): ModelPricing => {
	const pricing = resolveModelPricing(provider, model)
	if (!pricing) throw new Error(`${provider}/${model} has no row`)
	return pricing
}

describe('Anthropic cache writes by lifetime', () => {
	const sonnet = card('anthropic', 'claude-sonnet-4-6')

	// usage in -> expected dollars, from the vendor's pricing page
	it.each([
		[
			'5-minute split',
			{ cacheWriteTokens: 20_000, cacheWriteTtlTokens: { fiveMin: 20_000 } },
			0.075,
		],
		['1-hour split', { cacheWriteTokens: 20_000, cacheWriteTtlTokens: { oneHour: 20_000 } }, 0.12],
		[
			'mixed split',
			{ cacheWriteTokens: 20_000, cacheWriteTtlTokens: { fiveMin: 10_000, oneHour: 10_000 } },
			0.0375 + 0.06,
		],
		['no split, one-hour lifetime', { cacheWriteTokens: 20_000, cacheTtlMs: 3_600_000 }, 0.12],
		['no split, five-minute lifetime', { cacheWriteTokens: 20_000, cacheTtlMs: 300_000 }, 0.075],
		['no split, no lifetime', { cacheWriteTokens: 20_000 }, 0.075],
		[
			'split larger than the write count is clamped',
			{ cacheWriteTokens: 1_000, cacheWriteTtlTokens: { oneHour: 5_000 } },
			0.006,
		],
	] as const)('%s', (_name, over, expected) => {
		expect(calculateCost(usage(over), sonnet).totalCost).toBeCloseTo(expected, 9)
	})

	it('carries a one-hour write rate of twice the input on every Anthropic row', () => {
		for (const id of ['claude-opus-5-5', 'claude-sonnet-5', 'claude-haiku-4-5', 'claude-opus-4']) {
			const pricing = card('anthropic', id)
			expect(pricing.cache?.writeCostPer1MOneHour, id).toBeCloseTo(pricing.inputCostPer1M * 2, 9)
		}
	})

	it('prices a full turn: input, reads, one-hour writes and output together', () => {
		const cost = calculateCost(
			usage({
				promptTokens: 4,
				cachedTokens: 100_000,
				cacheWriteTokens: 20_000,
				cacheWriteTtlTokens: { oneHour: 20_000 },
				completionTokens: 1_000,
			}),
			sonnet,
		)
		// 4*3 + 100k*0.30 + 20k*6 + 1k*15, per million
		expect(cost.totalCost).toBeCloseTo((4 * 3 + 100_000 * 0.3 + 20_000 * 6 + 1_000 * 15) / 1e6, 9)
	})
})

describe('gpt-5.4 and gpt-5.5 above 272,000 input tokens', () => {
	const g54 = card('openai', 'gpt-5.4')
	const g55 = card('openai', 'gpt-5.5')

	it.each([
		[
			'gpt-5.4 at the threshold',
			g54,
			{ promptTokens: 272_000, completionTokens: 2_000 },
			(272_000 * 2.5 + 2_000 * 15) / 1e6,
		],
		[
			'gpt-5.4 above it',
			g54,
			{ promptTokens: 300_000, completionTokens: 2_000 },
			(300_000 * 5 + 2_000 * 22.5) / 1e6,
		],
		[
			'gpt-5.4 cached reads above it',
			g54,
			{ promptTokens: 300_000, cachedTokens: 200_000, completionTokens: 0 },
			(100_000 * 5 + 200_000 * 0.5) / 1e6,
		],
		[
			'gpt-5.5 above it',
			g55,
			{ promptTokens: 300_000, completionTokens: 2_000 },
			(300_000 * 10 + 2_000 * 45) / 1e6,
		],
		[
			'gpt-5.5 below it',
			g55,
			{ promptTokens: 100_000, completionTokens: 2_000 },
			(100_000 * 5 + 2_000 * 30) / 1e6,
		],
	] as const)('%s', (_name, pricing, over, expected) => {
		expect(calculateCost(usage(over), pricing).totalCost).toBeCloseTo(expected, 9)
	})
})

describe('the length a long-context tier is tested on', () => {
	const tier = {
		aboveInputTokens: 100_000,
		inputCostPer1M: 5,
		outputCostPer1M: 25,
		cacheReadCostPer1M: 0.5,
	}
	// This card accepts usage whose prompt excludes cache reads and writes.
	const exclusive: ModelPricing = {
		inputCostPer1M: 1,
		outputCostPer1M: 5,
		cache: { promptIncludesCacheReads: false, readCostPer1M: 0.1, writeCostPer1M: 1.25 },
		longContext: tier,
	}

	it('counts cache reads and writes in the length when the driver reports them apart', () => {
		const cost = calculateCost(
			usage({ promptTokens: 10, cachedTokens: 90_000, cacheWriteTokens: 5_000 }),
			exclusive,
		)
		// 95,010 tokens read: still standard.
		expect(cost.totalCost).toBeCloseTo((10 * 1 + 90_000 * 0.1 + 5_000 * 1.25) / 1e6, 9)
		const long = calculateCost(
			usage({ promptTokens: 10, cachedTokens: 95_000, cacheWriteTokens: 5_000 }),
			exclusive,
		)
		// 100,010 tokens read: long-context input and read rates.
		expect(long.totalCost).toBeCloseTo((10 * 5 + 95_000 * 0.5 + 5_000 * 1.25) / 1e6, 9)
	})
})

describe('US-only inference', () => {
	const sonnet = card('anthropic', 'claude-sonnet-4-6')
	const base = usage({ promptTokens: 1_000_000, completionTokens: 1_000_000 })

	it('costs 1.1x on a 4.6-and-later model when the call ran in the US', () => {
		expect(calculateCost({ ...base, inferenceGeo: 'us' }, sonnet).totalCost).toBeCloseTo(
			1.1 * 18,
			9,
		)
	})

	it.each(['global', 'eu', undefined])('does not change a call that ran in %s', (geo) => {
		expect(calculateCost({ ...base, inferenceGeo: geo }, sonnet).totalCost).toBeCloseTo(18, 9)
	})

	it('has no multiplier on a model released before 4.6', () => {
		const older = card('anthropic', 'claude-sonnet-4-5')
		expect(older.usMultiplier).toBeUndefined()
		expect(calculateCost({ ...base, inferenceGeo: 'us' }, older).totalCost).toBeCloseTo(18, 9)
	})
})

describe('formatCost', () => {
	it.each([
		[0, '$0.00'],
		[0.995, '$1.00'],
		[1.005, '$1.01'],
		[0.00004, '<$0.0001'],
		[0.0001, '$0.0001'],
		[0.00125, '$0.0013'],
		[0.0099996, '$0.0100'],
		[12.344, '$12.34'],
	])('%s -> %s', (usd, text) => {
		expect(formatCost(usd)).toBe(text)
	})
})

it.each([
	[100_000, 0.1, 0.125, 0.2, 0.01, 0.5],
	[100_001, 0.5, 0.625, 1.0, 0.05, 2.5],
])(
	'prices both Haiku cache write lifetimes at %i prompt tokens',
	(promptTokens, input, five, hour, read, output) => {
		const cachedTokens = promptTokens - 30_000
		const cost = calculateCost(
			usage({
				promptTokens,
				cachedTokens,
				cacheWriteTokens: 20_000,
				cacheTokensInPrompt: cachedTokens + 20_000,
				completionTokens: 100,
				cacheWriteTtlTokens: { fiveMin: 10_000, oneHour: 10_000 },
			}),
			card('anthropic', 'claude-haiku-5-5'),
		)
		expect(cost.totalCost).toBeCloseTo(
			(10_000 * (input + five + hour) + cachedTokens * read + 100 * output) / 1e6,
			12,
		)
	},
)

it.each([
	['openai', 'gpt-5.4'],
	['openai', 'gpt-5.5'],
	['anthropic', 'claude-opus-4-8'],
])('does not guess a fast rate for %s %s', (provider, model) => {
	const call = usage({
		promptTokens: 272_001,
		completionTokens: 10,
		totalTokens: 272_011,
		speed: 'fast',
	})
	expect(calculateCost(call, card(provider, model))).toMatchObject({
		totalCost: 0,
		unpricedTokens: call.totalTokens,
	})
})
