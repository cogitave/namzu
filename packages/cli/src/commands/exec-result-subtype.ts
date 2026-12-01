import type { StopReason } from '@namzu/sdk'

/**
 * How a headless run ended, as one word a script can branch on, on the final
 * result of `--output-format json`.
 *
 * `success` is a turn that finished. The rest name what stopped it: a limit
 * (`max_turns`, `budget`, `timeout`), the model declining (`refused`), the
 * provider failing or pausing the turn (`provider_error`, `paused`), a
 * cancellation, a guard that rejected the answer (`rejected`), or any other
 * failure (`error`). A stop reason this table does not name is `stopped`, so
 * a script sees "not success" for it instead of a guess.
 */
export type ExecResultSubtype =
	| 'success'
	| 'max_turns'
	| 'budget'
	| 'timeout'
	| 'refused'
	| 'rejected'
	| 'cancelled'
	| 'paused'
	| 'provider_error'
	| 'error'
	| 'stopped'

export function execResultSubtype(input: {
	readonly stopReason: StopReason | undefined
	/** The turn ended with an error or a pause event rather than a settled answer. */
	readonly failed: boolean
	readonly paused: boolean
	/** The failure came from the provider (a rejected or unreachable request). */
	readonly providerFailure: boolean
}): ExecResultSubtype {
	if (input.paused) return input.providerFailure ? 'provider_error' : 'paused'
	if (input.failed) return input.providerFailure ? 'provider_error' : 'error'
	switch (input.stopReason) {
		case undefined:
		case 'end_turn':
			return 'success'
		case 'max_iterations':
			return 'max_turns'
		case 'token_budget':
		case 'cost_limit':
		case 'cost_unmeasurable':
			return 'budget'
		case 'timeout':
			return 'timeout'
		case 'refused':
			return 'refused'
		case 'answer_rejected':
		case 'input_guardrail':
		case 'output_guardrail':
		case 'structured_output_failed':
			return 'rejected'
		case 'cancelled':
			return 'cancelled'
		case 'error':
			return 'error'
		default:
			return 'stopped'
	}
}
