/**
 * Text taken from another process or a terminal screen is made safe before the agents screen
 * shows it: what looks like a secret is cut out. Kept apart from the feed so the screen can use it
 * without loading what the feed needs.
 */

const SECRET_PATTERNS: readonly RegExp[] = [
	/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/giu,
	/\b[\w.-]*(?:key|token|secret|passw(?:or)?d|passwd|auth|credential|cookie)[\w.-]*\s*[=:]\s*\S+/giu,
	/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[a-z]|glpat|AKIA|AIza)[-_A-Za-z0-9]{8,}/gu,
	/\b[A-Fa-f0-9]{32,}\b/gu,
	/\b[A-Za-z0-9+/_-]{40,}={0,2}/gu,
	/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/giu,
]

/** Takes out what looks like a secret: key=value pairs, Bearer strings, well-known key shapes, long tokens. */
export function redactSecrets(text: string): string {
	let out = text
	for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '…')
	return out
}
