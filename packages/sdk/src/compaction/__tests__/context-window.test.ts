import { describe, expect, it } from 'vitest'

import {
	DEFAULT_ASSUMED_CONTEXT_WINDOW,
	lookupContextWindow,
	providerTriggerFraction,
	resolveContextWindow,
} from '../context-window.js'

/**
 * The compaction trigger divides "how full is the context" by a window.
 * It used to divide by `turnConfig.tokenBudget` — a cumulative spend cap,
 * a different quantity entirely — which is why the whole subsystem was
 * inert in every shipped consumer.
 */

describe('lookupContextWindow', () => {
	it('resolves dated model ids through their family prefix', () => {
		expect(lookupContextWindow('claude-opus-5-20260514')).toBe(1_000_000)
		expect(lookupContextWindow('claude-sonnet-5')).toBe(1_000_000)
		expect(lookupContextWindow('claude-sonnet-5-5')).toBe(1_000_000)
		expect(lookupContextWindow('claude-haiku-5-5')).toBe(1_000_000)
		// The 4.5 Haiku stays at 200k: the 5.x Haiku prefix must not out-rank it.
		expect(lookupContextWindow('claude-haiku-4-5')).toBe(200_000)
	})

	it('resolves namespaced ids from Bedrock and OpenRouter', () => {
		expect(lookupContextWindow('us.anthropic.claude-sonnet-5-v1:0')).toBe(1_000_000)
		expect(lookupContextWindow('anthropic/claude-opus-5')).toBe(1_000_000)
	})

	// The window is not a property of the family. Within one family and one
	// major version, 4.5 is 200k and 4.6+ is 1M, so a key covering the whole
	// family gets one of the two wrong. The table shipped with exactly that
	// bug: a family-level key answered 200k for every 4.x, which made a
	// 1M run compact at ~14% full. The ids below are the assertion.
	it('separates the 1M models from the 200k ones inside the same family', () => {
		expect(lookupContextWindow('claude-opus-4-8')).toBe(1_000_000)
		expect(lookupContextWindow('claude-opus-4-7')).toBe(1_000_000)
		expect(lookupContextWindow('claude-opus-4-6')).toBe(1_000_000)
		expect(lookupContextWindow('claude-sonnet-4-6')).toBe(1_000_000)

		expect(lookupContextWindow('claude-opus-4-5-20251101')).toBe(200_000)
		expect(lookupContextWindow('claude-sonnet-4-5-20250929')).toBe(200_000)
		expect(lookupContextWindow('claude-haiku-4-5-20251001')).toBe(200_000)
	})

	it('keeps an unlisted Claude id on the conservative 200k floor', () => {
		// Over-stating kills a turn with `context_length_exceeded` and nothing
		// recoverable; under-stating costs one summarization pass. An id this
		// table has never seen takes the survivable error.
		expect(lookupContextWindow('claude-something-unreleased')).toBe(200_000)
	})

	it('is case-insensitive', () => {
		expect(lookupContextWindow('GPT-4O')).toBe(128_000)
	})

	it('prefers the more specific key when two prefixes both match', () => {
		// 'gpt-4' also matches 'gpt-4.1' and 'gpt-4o' as a substring; the
		// longest key must win or every GPT-4 family model collapses to 8k.
		expect(lookupContextWindow('gpt-4.1')).toBe(1_047_576)
		expect(lookupContextWindow('gpt-4o-mini')).toBe(128_000)
		expect(lookupContextWindow('gpt-4')).toBe(8_192)
	})

	it('returns undefined for an unknown model rather than guessing', () => {
		expect(lookupContextWindow('some-local-finetune-v3')).toBeUndefined()
		expect(lookupContextWindow(undefined)).toBeUndefined()
	})
})

describe('resolveContextWindow', () => {
	it('an explicit config value wins over the table', () => {
		expect(resolveContextWindow(50_000, 'claude-opus-5')).toEqual({
			tokens: 50_000,
			source: 'config',
		})
	})

	it('falls back to the model table', () => {
		expect(resolveContextWindow(undefined, 'claude-opus-5')).toEqual({
			tokens: 1_000_000,
			source: 'model-table',
		})
	})

	it('falls back to a conservative default for an unknown model', () => {
		expect(resolveContextWindow(undefined, 'mystery-model')).toEqual({
			tokens: DEFAULT_ASSUMED_CONTEXT_WINDOW,
			source: 'default',
		})
	})

	it('ignores a zero or negative configured window instead of dividing by it', () => {
		expect(resolveContextWindow(0, 'claude-opus-5').source).toBe('model-table')
		expect(resolveContextWindow(-1, 'claude-opus-5').source).toBe('model-table')
	})

	it('never returns zero — the trigger divides by this', () => {
		for (const model of [undefined, '', 'unknown', 'claude-opus-5', 'gpt-4']) {
			expect(resolveContextWindow(undefined, model).tokens).toBeGreaterThan(0)
		}
	})
})

describe('the gpt-6 family', () => {
	it.each(['gpt-6', 'gpt-6-mystery', 'gpt-6.3-sol'])(
		'has no table row for %s: an unknown window is the default guess',
		(id) => {
			expect(lookupContextWindow(id)).toBeUndefined()
			expect(resolveContextWindow(undefined, id)).toEqual({
				tokens: DEFAULT_ASSUMED_CONTEXT_WINDOW,
				source: 'default',
			})
		},
	)

	it('takes the provider value, up or down', () => {
		expect(resolveContextWindow(undefined, 'gpt-6.2-sol', 1_050_000)).toEqual({
			tokens: 1_050_000,
			source: 'provider',
		})
		expect(resolveContextWindow(undefined, 'gpt-6.2-sol', 200_000)).toEqual({
			tokens: 200_000,
			source: 'provider',
		})
	})

	it.each([
		'gpt-6-astra',
		'gpt-6-luna',
		'gpt-6-sol',
		'gpt-6.1-sol',
		'gpt-6.1-terra',
		'gpt-6.2-astra',
		'gpt-6.2-sol',
	])('%s has the 1,050,000-token window its model page states', (model) => {
		expect(lookupContextWindow(model)).toBe(1_050_000)
	})

	it('leaves the gpt-5 row alone', () => {
		expect(lookupContextWindow('gpt-5.6-sol')).toBe(400_000)
	})
})

describe('providerTriggerFraction', () => {
	it('is the limit as a share of the window, held to 90%', () => {
		expect(providerTriggerFraction(100_000, 200_000)).toBe(0.5)
		expect(providerTriggerFraction(190_000, 200_000)).toBe(0.9)
	})

	it('answers nothing without a usable limit or window', () => {
		expect(providerTriggerFraction(undefined, 200_000)).toBeUndefined()
		expect(providerTriggerFraction(0, 200_000)).toBeUndefined()
		expect(providerTriggerFraction(Number.NaN, 200_000)).toBeUndefined()
		expect(providerTriggerFraction(100_000, 0)).toBeUndefined()
	})
})
