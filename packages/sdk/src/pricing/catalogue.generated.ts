// GENERATED FILE — DO NOT EDIT.
//
// Produced by `node scripts/generate-model-prices.mjs` from
// `packages/sdk/src/pricing/rates.source.json`, which is the file to edit.
// CI re-runs the generator and fails on any difference, so a hand edit here is
// reverted by the next run at best and reported as drift at worst.
//
// 4 vendors, 52 priced models.

import type { ModelPricing } from '../utils/cost.js'

export interface VendorRates {
	/** Matched against `LLMProvider.id`. */
	readonly providerId: string
	/**
	 * This driver bills nothing for a token, whatever the model — local
	 * inference. Its runs are priced at zero, which is KNOWN-free and so
	 * distinct from a model nobody has a rate for.
	 */
	readonly unmetered: boolean
	/** Keyed by normalised model id. Empty when `unmetered`. */
	readonly models: ReadonlyMap<string, ModelPricing>
}

export const VENDOR_RATES: readonly VendorRates[] = [
	{
		providerId: 'anthropic',
		unmetered: false,
		models: new Map([
			[
				'claude-fable-5',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 1,
						writeCostPer1M: 12.5,
						writeCostPer1MOneHour: 20,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-fable-5-1',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.25,
						writeCostPer1M: 12.5,
						writeCostPer1MOneHour: 20,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-fable-5-2',
				{
					inputCostPer1M: 8,
					outputCostPer1M: 40,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.2,
						writeCostPer1M: 10,
						writeCostPer1MOneHour: 16,
					},
					fastMultiplier: 2,
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-haiku-4-5',
				{
					inputCostPer1M: 1,
					outputCostPer1M: 5,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.1,
						writeCostPer1M: 1.25,
						writeCostPer1MOneHour: 2,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-haiku-5-5',
				{
					inputCostPer1M: 0.1,
					outputCostPer1M: 0.5,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.01,
						writeCostPer1M: 0.125,
						writeCostPer1MOneHour: 0.2,
					},
					usMultiplier: 1.1,
					longContext: {
						aboveInputTokens: 100000,
						inputCostPer1M: 0.5,
						outputCostPer1M: 2.5,
						cacheReadCostPer1M: 0.05,
						cacheWriteCostPer1M: 0.625,
						cacheWriteCostPer1MOneHour: 1,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-mythos-5',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 1,
						writeCostPer1M: 12.5,
						writeCostPer1MOneHour: 20,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-mythos-5-1',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.25,
						writeCostPer1M: 12.5,
						writeCostPer1MOneHour: 20,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-mythos-5-2',
				{
					inputCostPer1M: 8,
					outputCostPer1M: 40,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.2,
						writeCostPer1M: 10,
						writeCostPer1MOneHour: 16,
					},
					fastMultiplier: 2,
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-4',
				{
					inputCostPer1M: 15,
					outputCostPer1M: 75,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 1.5,
						writeCostPer1M: 18.75,
						writeCostPer1MOneHour: 30,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-4-1',
				{
					inputCostPer1M: 15,
					outputCostPer1M: 75,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 1.5,
						writeCostPer1M: 18.75,
						writeCostPer1MOneHour: 30,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-4-6',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 25,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.5,
						writeCostPer1M: 6.25,
						writeCostPer1MOneHour: 10,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-4-7',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 25,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.5,
						writeCostPer1M: 6.25,
						writeCostPer1MOneHour: 10,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-4-8',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 25,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.5,
						writeCostPer1M: 6.25,
						writeCostPer1MOneHour: 10,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-5',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 25,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.5,
						writeCostPer1M: 6.25,
						writeCostPer1MOneHour: 10,
					},
					fastMultiplier: 2,
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-opus-5-5',
				{
					inputCostPer1M: 4,
					outputCostPer1M: 20,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.2,
						writeCostPer1M: 5,
						writeCostPer1MOneHour: 8,
					},
					fastMultiplier: 2,
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-sonnet-4',
				{
					inputCostPer1M: 3,
					outputCostPer1M: 15,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.3,
						writeCostPer1M: 3.75,
						writeCostPer1MOneHour: 6,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-sonnet-4-5',
				{
					inputCostPer1M: 3,
					outputCostPer1M: 15,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.3,
						writeCostPer1M: 3.75,
						writeCostPer1MOneHour: 6,
					},
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-sonnet-4-6',
				{
					inputCostPer1M: 3,
					outputCostPer1M: 15,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.3,
						writeCostPer1M: 3.75,
						writeCostPer1MOneHour: 6,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-sonnet-5',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.2,
						writeCostPer1M: 2.5,
						writeCostPer1MOneHour: 4,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
			[
				'claude-sonnet-5-5',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: {
						promptIncludesCacheReads: false,
						readCostPer1M: 0.1,
						writeCostPer1M: 2.5,
						writeCostPer1MOneHour: 4,
					},
					usMultiplier: 1.1,
					webSearchCostPer1000: 10,
				},
			],
		]),
	},
	{
		providerId: 'lmstudio',
		unmetered: true,
		models: new Map([
			// none — see `unmetered`.
		]),
	},
	{
		providerId: 'ollama',
		unmetered: true,
		models: new Map([
			// none — see `unmetered`.
		]),
	},
	{
		providerId: 'openai',
		unmetered: false,
		models: new Map([
			[
				'gpt-4.1',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 8,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.5 },
				},
			],
			[
				'gpt-4.1-mini',
				{
					inputCostPer1M: 0.4,
					outputCostPer1M: 1.6,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.1 },
				},
			],
			[
				'gpt-4.1-nano',
				{
					inputCostPer1M: 0.1,
					outputCostPer1M: 0.4,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.025 },
				},
			],
			[
				'gpt-4o',
				{
					inputCostPer1M: 2.5,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 1.25 },
				},
			],
			[
				'gpt-4o-mini',
				{
					inputCostPer1M: 0.15,
					outputCostPer1M: 0.6,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.075 },
				},
			],
			[
				'gpt-5',
				{
					inputCostPer1M: 1.25,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.125 },
				},
			],
			[
				'gpt-5-mini',
				{
					inputCostPer1M: 0.25,
					outputCostPer1M: 2,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.025 },
				},
			],
			[
				'gpt-5-nano',
				{
					inputCostPer1M: 0.05,
					outputCostPer1M: 0.4,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.005 },
				},
			],
			[
				'gpt-5.1',
				{
					inputCostPer1M: 1.25,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.125 },
				},
			],
			[
				'gpt-5.2',
				{
					inputCostPer1M: 1.75,
					outputCostPer1M: 14,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.175 },
				},
			],
			[
				'gpt-5.4',
				{
					inputCostPer1M: 2.5,
					outputCostPer1M: 15,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.25 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 5,
						outputCostPer1M: 22.5,
						cacheReadCostPer1M: 0.5,
					},
				},
			],
			[
				'gpt-5.4-mini',
				{
					inputCostPer1M: 0.75,
					outputCostPer1M: 4.5,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.075 },
					fastMultiplier: 2,
				},
			],
			[
				'gpt-5.4-nano',
				{
					inputCostPer1M: 0.2,
					outputCostPer1M: 1.25,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.02 },
				},
			],
			[
				'gpt-5.5',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 30,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.5 },
					fastMultiplier: 2.5,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 10,
						outputCostPer1M: 45,
						cacheReadCostPer1M: 1,
					},
				},
			],
			[
				'gpt-5.6-luna',
				{
					inputCostPer1M: 0.2,
					outputCostPer1M: 1.2,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.02 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 0.4,
						outputCostPer1M: 1.8,
						cacheReadCostPer1M: 0.04,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-5.6-sol',
				{
					inputCostPer1M: 5,
					outputCostPer1M: 30,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.5 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 10,
						outputCostPer1M: 45,
						cacheReadCostPer1M: 1,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-5.6-terra',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 12,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.2 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 18,
						cacheReadCostPer1M: 0.4,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6-astra',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 1 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 20,
						outputCostPer1M: 75,
						cacheReadCostPer1M: 2,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6-astra-healthcare',
				{
					inputCostPer1M: 10,
					outputCostPer1M: 50,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 1 },
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 20,
						outputCostPer1M: 75,
						cacheReadCostPer1M: 2,
					},
				},
			],
			[
				'gpt-6-luna',
				{
					inputCostPer1M: 0.1,
					outputCostPer1M: 0.5,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.01 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 0.2,
						outputCostPer1M: 0.75,
						cacheReadCostPer1M: 0.02,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6-sol',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.2 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 15,
						cacheReadCostPer1M: 0.4,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6.1-sol',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.1 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 15,
						cacheReadCostPer1M: 0.2,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6.1-sol-healthcare',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.1 },
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 15,
						cacheReadCostPer1M: 0.2,
					},
				},
			],
			[
				'gpt-6.1-terra',
				{
					inputCostPer1M: 1,
					outputCostPer1M: 5,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.05 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 2,
						outputCostPer1M: 7.5,
						cacheReadCostPer1M: 0.1,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6.2-astra',
				{
					inputCostPer1M: 8,
					outputCostPer1M: 40,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.4 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 16,
						outputCostPer1M: 60,
						cacheReadCostPer1M: 0.8,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6.2-astra-healthcare',
				{
					inputCostPer1M: 8,
					outputCostPer1M: 40,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.4 },
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 16,
						outputCostPer1M: 60,
						cacheReadCostPer1M: 0.8,
					},
				},
			],
			[
				'gpt-6.2-sol',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.1 },
					fastMultiplier: 2,
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 15,
						cacheReadCostPer1M: 0.2,
						fastMultiplier: 2,
					},
				},
			],
			[
				'gpt-6.2-sol-healthcare',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 10,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.1 },
					longContext: {
						aboveInputTokens: 272000,
						inputCostPer1M: 4,
						outputCostPer1M: 15,
						cacheReadCostPer1M: 0.2,
					},
				},
			],
			[
				'o1',
				{
					inputCostPer1M: 15,
					outputCostPer1M: 60,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 7.5 },
				},
			],
			[
				'o3',
				{
					inputCostPer1M: 2,
					outputCostPer1M: 8,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.5 },
				},
			],
			[
				'o3-mini',
				{
					inputCostPer1M: 1.1,
					outputCostPer1M: 4.4,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.55 },
				},
			],
			[
				'o4-mini',
				{
					inputCostPer1M: 1.1,
					outputCostPer1M: 4.4,
					cache: { promptIncludesCacheReads: true, readCostPer1M: 0.275 },
				},
			],
		]),
	},
]
