import { LOG_SECRET_PATTERNS } from '../../../constants/secret-patterns.js'
import { classifyProviderError } from '../../../types/provider/errors.js'

/** The most characters of the provider's own wording that are shown. */
const DETAIL_CHARS = 140

/** A query-parameter or field name that says its value is a credential. */
const SENSITIVE_NAME = String.raw`[A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d|pwd|sig|signature|auth|credential|cookie|session)[A-Za-z0-9_.-]*`

/**
 * Credential shapes that carry no vendor prefix: URL userinfo, a query
 * parameter or `name: value` / `name=value` pair whose name says secret, and
 * an `x-api-key` style header.
 */
function scrubCredentialShapes(input: string): string {
	return input
		.replace(/(\/\/)[^/@\s]+@/g, '$1[REDACTED:userinfo]@')
		.replace(
			new RegExp(
				String.raw`(\b${SENSITIVE_NAME}\b)(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s&;,"']+)`,
				'gi',
			),
			'$1$2[REDACTED:secret]',
		)
}

/**
 * The provider's own wording, fit to show: one line, anything shaped like a
 * credential replaced, and cut short. A refusal that says only "provider
 * error" hides the one fact that tells a person what to change.
 */
export function checkFailureDetail(error: unknown): string {
	let text = error instanceof Error ? error.message : String(error)
	for (const [label, pattern] of LOG_SECRET_PATTERNS) {
		pattern.lastIndex = 0
		text = text.replace(pattern, `[REDACTED:${label}]`)
	}
	text = scrubCredentialShapes(text)
	text = text.replace(/\s+/g, ' ').trim()
	return text.length > DETAIL_CHARS ? `${text.slice(0, DETAIL_CHARS - 1)}…` : text
}

/**
 * The class of a failure to complete the safety check, in a few plain words:
 * `no credential for the check model`, `timed out after 60 s`, or, when the
 * class alone says nothing, the status, the model and a short, scrubbed piece
 * of the provider's own wording: `provider returned 400 (gpt-6.2-sol): ...`.
 * The text is cut to one short line with anything shaped like a credential
 * replaced; the whole of it goes to the log.
 *
 * `deadlineMs` is the deadline the pass ran under, when the failure was the
 * deadline expiring.
 */
export function describeCheckFailure(error: unknown, deadlineMs?: number, model?: string): string {
	if (error instanceof Error && error.name === 'DeadlineError') {
		return deadlineMs !== undefined
			? `timed out after ${Math.round(deadlineMs / 1000)} s`
			: 'timed out'
	}
	const classified = classifyProviderError(error)
	// An HTTP status names the failure better than any word in the message: a
	// 401 that says "invalid credentials" is a refused credential, not a missing one.
	// The words are read only when there is no status.
	if (classified.status === undefined) {
		const message = error instanceof Error ? error.message : String(error)
		if (
			/no (api )?(key|credential)s?|missing (api )?(key|credential)s?|credentials? (is |are )?(not (set|configured|found)|missing)|not signed in|not logged in|api key (is )?(required|missing|not set)/i.test(
				message,
			)
		) {
			return 'no credential for the check model'
		}
	}
	const status = classified.status
	switch (classified.code) {
		case 'auth':
			return status !== undefined
				? `provider returned ${status}: the credential was refused`
				: 'the credential was refused'
		case 'rate_limit':
			return 'provider rate limit'
		case 'usage_limit':
			return 'provider usage limit reached'
		case 'network':
			return 'could not reach the provider'
		case 'not_found':
			return 'the check model was not found'
		default: {
			const head = status !== undefined ? `provider returned ${status}` : 'provider error'
			const where = model !== undefined && model !== '' ? ` (${model})` : ''
			const detail = checkFailureDetail(error)
			return detail === '' ? `${head}${where}` : `${head}${where}: ${detail}`
		}
	}
}
