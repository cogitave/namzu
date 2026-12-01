import { describe, expect, it } from 'vitest'

import { execResultSubtype } from './exec-result-subtype.js'

const base = { failed: false, paused: false, providerFailure: false }

describe('execResultSubtype', () => {
	it.each([
		['end_turn', 'success'],
		[undefined, 'success'],
		['max_iterations', 'max_turns'],
		['token_budget', 'budget'],
		['cost_limit', 'budget'],
		['cost_unmeasurable', 'budget'],
		['timeout', 'timeout'],
		['refused', 'refused'],
		['answer_rejected', 'rejected'],
		['output_guardrail', 'rejected'],
		['cancelled', 'cancelled'],
		['step_refused', 'stopped'],
	] as const)('maps the stop reason %s to %s', (stopReason, subtype) => {
		expect(execResultSubtype({ ...base, stopReason })).toBe(subtype)
	})

	it('names a provider failure and a pause before the stop reason', () => {
		expect(
			execResultSubtype({ ...base, stopReason: undefined, failed: true, providerFailure: true }),
		).toBe('provider_error')
		expect(execResultSubtype({ ...base, stopReason: undefined, failed: true })).toBe('error')
		expect(execResultSubtype({ ...base, stopReason: undefined, failed: true, paused: true })).toBe(
			'paused',
		)
		expect(
			execResultSubtype({
				...base,
				stopReason: undefined,
				failed: true,
				paused: true,
				providerFailure: true,
			}),
		).toBe('provider_error')
	})
})
