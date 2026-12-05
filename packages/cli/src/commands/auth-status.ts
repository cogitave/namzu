/**
 * `namzu auth status` — which credentials this machine has, and whether each
 * can still be used.
 *
 * The report is built from what discovery already found, so it cannot drift
 * from what a session would use. It carries no secret: no token, no key, no
 * fragment of either, and no account identifier the provider issued. Each row
 * says where the credential comes from in words, never what it contains.
 */

import { hasApiCredential } from '../integrations/providers/access.js'
import type { DetectedProvider, DetectionSource } from '../integrations/providers/discover.js'
import { EXPIRED_GOOGLE_SESSION_HINT } from '../integrations/providers/gemini-credentials.js'
import { choiceDisplayWidth, wrapChoiceText } from '../tui/terminal-choice-text.js'

export type AuthKind = 'subscription' | 'api-key' | 'environment'
export type AuthState = 'usable' | 'expired'

export interface AuthStatusRow {
	readonly provider: string
	readonly label: string
	/** Where the credential comes from, in words. Never a secret. */
	readonly account: string
	readonly kind: AuthKind
	readonly state: AuthState
}

const KIND_TEXT: Record<AuthKind, string> = {
	subscription: 'subscription sign-in',
	'api-key': 'API key',
	environment: 'environment variable',
}

function describeSource(source: DetectionSource): { kind: AuthKind; account: string } | null {
	switch (source.kind) {
		case 'env':
			return { kind: 'environment', account: source.envName }
		case 'stored':
			return {
				kind: 'subscription',
				account: source.shared === 'desktop' ? 'Namzu Desktop sign-in' : 'signed in with Namzu',
			}
		case 'claude-file':
			return { kind: 'subscription', account: 'Claude session on this machine' }
		case 'codex-file':
			return { kind: 'subscription', account: 'Codex session on this machine' }
		case 'gemini-file':
			return { kind: 'subscription', account: 'Gemini session on this machine' }
		case 'keychain':
			return { kind: 'subscription', account: 'Claude session in the system keychain' }
		case 'stored-api-key':
		case 'stored-gemini-key':
			return { kind: 'api-key', account: 'saved by Namzu' }
		case 'helper':
			return { kind: 'api-key', account: 'from your API key helper' }
		case 'opencode-file':
			return { kind: 'api-key', account: 'saved by OpenCode' }
		// Local servers, the anonymous free option and typed-in keys are not stored credentials.
		case 'probe':
		case 'public':
		case 'session':
			return null
	}
}

/** Rows for every stored or detected credential, one per source. */
export function authStatusRows(
	detected: readonly DetectedProvider[],
	now: number = Date.now(),
): AuthStatusRow[] {
	const rows: AuthStatusRow[] = []
	for (const d of detected) {
		const primary = describeSource(d.source)
		if (primary === null) continue
		if (d.source.kind === 'env' && d.entry.id === 'zen' && !hasApiCredential(d.entry, d.apiKey)) {
			continue
		}
		const expiresAt = d.oauth?.expiresAt ?? d.codex?.expiresAt
		// Borrowed Google sessions have their own renewal requirements.
		const refreshes = d.oauth?.refreshToken !== undefined
		const expired =
			d.source.kind === 'gemini-file'
				? d.source.expired === true
				: primary.kind === 'subscription' &&
					expiresAt !== undefined &&
					expiresAt <= now &&
					!refreshes
		rows.push({
			provider: d.entry.id,
			label: d.entry.label,
			account: primary.account,
			kind: primary.kind,
			state: expired ? 'expired' : 'usable',
		})
		// Discovery records the health of borrowed Google sessions even when an
		// API key takes precedence. Other alternate sign-ins have no expiry data.
		for (const alt of d.alternatives) {
			const described = describeSource(alt)
			if (described === null || (described.kind === 'subscription' && alt.kind !== 'gemini-file'))
				continue
			rows.push({
				provider: d.entry.id,
				label: d.entry.label,
				account: described.account,
				kind: described.kind,
				state: alt.kind === 'gemini-file' && alt.expired ? 'expired' : 'usable',
			})
		}
	}
	return rows
}

export function renderAuthStatus(rows: readonly AuthStatusRow[], columns = 84): string {
	if (rows.length === 0) {
		return wrapChoiceText(
			'No credentials found. Sign in with `namzu auth login claude` or `namzu auth login codex`, or set an API key such as ANTHROPIC_API_KEY.',
			columns,
		).join('\n')
	}
	const lines = ['Credentials:']
	const providerWidth = Math.min(12, Math.max(1, Math.floor((columns - 12) / 4)))
	const kindWidth = Math.min(22, Math.max(1, Math.floor((columns - 12) / 3)))
	const accountWidth = Math.min(38, Math.max(1, columns - 12 - providerWidth - kindWidth))
	const pad = (value: string, width: number) =>
		value + ' '.repeat(width - choiceDisplayWidth(value))
	for (const row of rows) {
		if (columns < 20) {
			lines.push(
				...wrapChoiceText(
					`${row.provider} ${KIND_TEXT[row.kind]} ${row.account} ${row.state}`,
					columns,
				),
			)
			continue
		}
		const providers = wrapChoiceText(row.provider, providerWidth)
		const kinds = wrapChoiceText(KIND_TEXT[row.kind], kindWidth)
		const accounts = wrapChoiceText(row.account, accountWidth)
		const height = Math.max(providers.length, kinds.length, accounts.length)
		for (let line = 0; line < height; line++) {
			lines.push(
				`  ${pad(providers[line] ?? '', providerWidth)} ${pad(kinds[line] ?? '', kindWidth)} ${pad(accounts[line] ?? '', accountWidth)} ${line === 0 ? row.state : ''}`.trimEnd(),
			)
		}
	}
	if (rows.some((row) => row.provider === 'google' && row.state === 'expired')) {
		lines.push(
			'',
			...wrapChoiceText(`Google credential expired. ${EXPIRED_GOOGLE_SESSION_HINT}`, columns),
		)
	}
	if (rows.some((row) => row.provider !== 'google' && row.state === 'expired')) {
		lines.push(
			'',
			...wrapChoiceText('An expired sign-in needs `namzu auth login <provider>` again.', columns),
		)
	}
	return lines.join('\n')
}
