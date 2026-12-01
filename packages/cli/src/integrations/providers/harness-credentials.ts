/** Adapters for credentials owned by co-installed agent harnesses. */

import { randomBytes } from 'node:crypto'
import {
	closeSync,
	fsyncSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import type { AgentOAuthCredential } from './keychain.js'
import { peekWindowsHome, windowsPathToWsl } from './windows-home.js'

const MAX_CREDENTIAL_FILE_BYTES = 1024 * 1024

export interface CodexOAuthCredential extends AgentOAuthCredential {
	readonly accountId: string
}

export interface HarnessCredentialCandidate<T extends AgentOAuthCredential> {
	readonly path: string
	readonly credential: T
}

export interface ClaudeCredentialReplaceResult {
	readonly replaced: boolean
	readonly current: AgentOAuthCredential | null
}

export function claudeCredentialsPath(
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): string {
	const configured = env.CLAUDE_CONFIG_DIR
	return join(configured ? resolve(configured) : join(home, '.claude'), '.credentials.json')
}

export { windowsPathToWsl }

/**
 * The Windows account paired with this WSL process, from what is already known:
 * this process's answer, else the one the last start left on disk. It never starts a
 * process and never waits, so it is safe on any path; a start with nothing known yet
 * gets `null` here and the answer through `windowsHomeForDiscovery`, which the start-up
 * and the doctor await. Native Linux answers `null`.
 */
export function wslWindowsHome(env: NodeJS.ProcessEnv = process.env): string | null {
	return peekWindowsHome(env)
}

/**
 * Usable Claude sessions visible from this process, freshest first.
 *
 * WSL is one device with two home directories in practice. Claude may be
 * installed and signed in on Windows while Namzu runs inside WSL; treating the
 * Linux home as the whole device turns that valid subscription into a missing
 * credential. An explicit `home` remains hermetic for embeds and tests.
 */
export function readClaudeFileCredentialCandidates(
	home: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	windowsHome: string | null | undefined = home === undefined ? wslWindowsHome(env) : null,
): readonly HarnessCredentialCandidate<AgentOAuthCredential>[] {
	return claudeCredentialSearchPaths(home, env, windowsHome).flatMap((path) => {
		const credential = readClaudeCredentialFile(path)
		return credential ? [{ path, credential }] : []
	})
}

/** The same Claude Code owner files discovery checks, including the paired WSL Windows home. */
export function claudeCredentialSearchPaths(
	home: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	windowsHome: string | null | undefined = home === undefined ? wslWindowsHome(env) : null,
): readonly string[] {
	// The override selects one owner store. A missing or unusable custom
	// credential must not revive another account from either default home.
	const paths = env.CLAUDE_CONFIG_DIR
		? [claudeCredentialsPath(home, env)]
		: [
				claudeCredentialsPath(home, env),
				...(windowsHome ? [claudeCredentialsPath(windowsHome, {})] : []),
			]
	return [...new Set(paths)]
}

export function codexCredentialsPath(
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): string {
	const configured = env.CODEX_HOME?.trim()
	const root = configured
		? isAbsolute(configured)
			? configured
			: resolve(configured)
		: join(home, '.codex')
	return join(root, 'auth.json')
}

export interface OpenCodeApiCredentialCandidate {
	readonly provider: 'zen' | 'zen-go'
	readonly apiKey: string
	readonly source:
		| { readonly kind: 'opencode-file'; readonly path: string }
		| { readonly kind: 'env'; readonly envName: 'OPENCODE_AUTH_CONTENT' }
}

export function opencodeCredentialsPath(
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): string {
	const configured = env.XDG_DATA_HOME?.trim()
	const root = configured && isAbsolute(configured) ? configured : join(home, '.local', 'share')
	return join(root, 'opencode', 'auth.json')
}

/** Read only OpenCode-owned API entries; OAuth and provider aliases are not credentials here. */
export function readOpenCodeApiCredentialCandidates(
	home: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	windowsHome: string | null | undefined = home === undefined ? wslWindowsHome(env) : null,
): readonly OpenCodeApiCredentialCandidate[] {
	const parse = (
		value: unknown,
		source: OpenCodeApiCredentialCandidate['source'],
	): OpenCodeApiCredentialCandidate[] => {
		const root = record(value)
		return (['opencode', 'opencode-go'] as const).flatMap((id) => {
			const entry = record(root?.[id])
			const apiKey = typeof entry?.key === 'string' ? entry.key.trim() : undefined
			return entry?.type === 'api' && apiKey && apiKey !== 'public'
				? [
						{
							provider: id === 'opencode' ? ('zen' as const) : ('zen-go' as const),
							apiKey,
							source,
						},
					]
				: []
		})
	}
	// OpenCode treats this as the complete store. Even an invalid override must
	// not silently revive an older account from disk.
	if (env.OPENCODE_AUTH_CONTENT !== undefined) {
		try {
			if (Buffer.byteLength(env.OPENCODE_AUTH_CONTENT, 'utf8') > MAX_CREDENTIAL_FILE_BYTES)
				return []
			return parse(JSON.parse(env.OPENCODE_AUTH_CONTENT), {
				kind: 'env',
				envName: 'OPENCODE_AUTH_CONTENT',
			})
		} catch {
			return []
		}
	}
	const paths =
		env.XDG_DATA_HOME?.trim() && isAbsolute(env.XDG_DATA_HOME.trim())
			? [opencodeCredentialsPath(home, env)]
			: [
					opencodeCredentialsPath(home, env),
					...(windowsHome ? [opencodeCredentialsPath(windowsHome, {})] : []),
				]
	return [...new Set(paths)].flatMap((path) =>
		parse(readCredentialJson(path), { kind: 'opencode-file', path }),
	)
}

function readCredentialJson(path: string): unknown | null {
	try {
		const stat = statSync(path)
		if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CREDENTIAL_FILE_BYTES) return null
		return JSON.parse(readFileSync(path, 'utf8'))
	} catch {
		return null
	}
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function optionalString(value: unknown): string | undefined {
	return typeof value === 'string' && value.length > 0 ? value : undefined
}

function optionalFiniteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalStringArray(value: unknown): readonly string[] | undefined {
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return undefined
	return value as string[]
}

export function readClaudeFileCredential(
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): AgentOAuthCredential | null {
	return readClaudeCredentialFile(claudeCredentialsPath(home, env))
}

/** Read a Claude-owned credential from the exact path discovery admitted. */
export function readClaudeCredentialFile(path: string): AgentOAuthCredential | null {
	const root = record(readCredentialJson(path))
	const oauth = record(root?.claudeAiOauth)
	const accessToken = optionalString(oauth?.accessToken)
	if (!accessToken) return null
	return {
		accessToken,
		refreshToken: optionalString(oauth?.refreshToken),
		expiresAt: optionalFiniteNumber(oauth?.expiresAt),
		scopes: optionalStringArray(oauth?.scopes),
	}
}

function sameClaudeCredential(left: AgentOAuthCredential, right: AgentOAuthCredential): boolean {
	return (
		left.accessToken === right.accessToken &&
		left.refreshToken === right.refreshToken &&
		left.expiresAt === right.expiresAt &&
		JSON.stringify(left.scopes ?? []) === JSON.stringify(right.scopes ?? [])
	)
}

/**
 * Publish a refreshed Claude session back to the exact owner file discovered.
 *
 * Claude refresh grants may rotate. Keeping the successor only in Namzu would
 * consume the owner's grant and leave its file unusable, so this preserves the
 * full envelope and atomically replaces only its OAuth fields. The final
 * re-read lets an owner rotation that completed during the network request win.
 * Claude does not participate in Namzu's lock, so this is intentionally not
 * described as a cross-process CAS; it is the strongest owner-compatible
 * publication available for this shared file format.
 */
export function replaceClaudeCredentialFile(
	path: string,
	expected: AgentOAuthCredential,
	replacement: AgentOAuthCredential,
): ClaudeCredentialReplaceResult {
	const root = record(readCredentialJson(path))
	const oauth = record(root?.claudeAiOauth)
	const current = readClaudeCredentialFile(path)
	if (!root || !oauth || !current) return { replaced: false, current }
	if (!sameClaudeCredential(current, expected)) return { replaced: false, current }

	const updated = {
		...root,
		claudeAiOauth: {
			...oauth,
			accessToken: replacement.accessToken,
			...(replacement.refreshToken === undefined ? {} : { refreshToken: replacement.refreshToken }),
			...(replacement.expiresAt === undefined ? {} : { expiresAt: replacement.expiresAt }),
			...(replacement.scopes === undefined ? {} : { scopes: replacement.scopes }),
		},
	}
	const tempPath = join(
		dirname(path),
		`.${basename(path)}.namzu-${process.pid}-${randomBytes(8).toString('hex')}.tmp`,
	)
	let descriptor: number | undefined
	try {
		descriptor = openSync(tempPath, 'wx', 0o600)
		writeFileSync(descriptor, `${JSON.stringify(updated, null, 2)}\n`, 'utf8')
		fsyncSync(descriptor)
		closeSync(descriptor)
		descriptor = undefined

		const beforeCommit = readClaudeCredentialFile(path)
		if (!beforeCommit || !sameClaudeCredential(beforeCommit, expected)) {
			return { replaced: false, current: beforeCommit }
		}
		renameSync(tempPath, path)
		return { replaced: true, current: replacement }
	} finally {
		if (descriptor !== undefined) {
			try {
				closeSync(descriptor)
			} catch {
				// The primary publication error remains authoritative.
			}
		}
		try {
			unlinkSync(tempPath)
		} catch {
			// A successful rename has already consumed the temporary name.
		}
	}
}

interface JwtClaims {
	readonly expiresAt?: number
	readonly accountId?: string
}

export function codexCredentialFromTokens(tokens: {
	readonly accessToken: string
	readonly refreshToken?: string
	readonly accountId?: string
}): CodexOAuthCredential | null {
	if (tokens.accessToken.length === 0) return null
	const claims = jwtClaims(tokens.accessToken)
	const accountId = tokens.accountId ?? claims.accountId
	if (!accountId) return null
	return {
		accessToken: tokens.accessToken,
		...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
		accountId,
		...(claims.expiresAt === undefined ? {} : { expiresAt: claims.expiresAt }),
	}
}

function jwtClaims(token: string): JwtClaims {
	const parts = token.split('.')
	if (parts.length !== 3 || !parts[1]) return {}
	try {
		const payload = record(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')))
		const auth = record(payload?.['https://api.openai.com/auth'])
		const exp = optionalFiniteNumber(payload?.exp)
		return {
			...(exp === undefined ? {} : { expiresAt: exp * 1000 }),
			...(optionalString(auth?.chatgpt_account_id)
				? { accountId: optionalString(auth?.chatgpt_account_id) }
				: {}),
		}
	} catch {
		return {}
	}
}

/**
 * The ChatGPT plan an access token names (`plus`, `pro`, `free`, ...), lower-cased, or `undefined`
 * when the token is not a readable JWT or carries no plan claim.
 */
export function codexPlanType(accessToken: string): string | undefined {
	const parts = accessToken.split('.')
	if (parts.length !== 3 || !parts[1]) return undefined
	try {
		const payload = record(JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')))
		const auth = record(payload?.['https://api.openai.com/auth'])
		const plan = optionalString(auth?.chatgpt_plan_type)
		return plan ? plan.toLowerCase() : undefined
	} catch {
		return undefined
	}
}

/**
 * Read the ChatGPT subscription record produced by Codex CLI.
 *
 * `OPENAI_API_KEY` is intentionally ignored: it belongs to the ordinary
 * OpenAI provider. This reader admits only the `tokens` envelope used by the
 * Codex Responses backend and requires the account id that backend routes on.
 */
export function readCodexFileCredential(
	home: string = homedir(),
	env: NodeJS.ProcessEnv = process.env,
): CodexOAuthCredential | null {
	return readCodexCredentialFile(codexCredentialsPath(home, env))
}

/** Usable Codex sessions visible from this process, including a paired WSL host. */
export function readCodexFileCredentialCandidates(
	home: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
	windowsHome: string | null | undefined = home === undefined ? wslWindowsHome(env) : null,
): readonly HarnessCredentialCandidate<CodexOAuthCredential>[] {
	// CODEX_HOME is an explicit authority choice. Do not silently add another
	// store beside it, because two owners could then refresh independently.
	const paths = env.CODEX_HOME?.trim()
		? [codexCredentialsPath(home, env)]
		: [
				codexCredentialsPath(home, env),
				...(windowsHome ? [codexCredentialsPath(windowsHome, {})] : []),
			]
	return [...new Set(paths)].flatMap((path) => {
		const credential = readCodexCredentialFile(path)
		return credential ? [{ path, credential }] : []
	})
}

/** Read a Codex-owned credential from the exact path discovery admitted. */
export function readCodexCredentialFile(path: string): CodexOAuthCredential | null {
	const root = record(readCredentialJson(path))
	const tokens = record(root?.tokens)
	const accessToken = optionalString(tokens?.access_token)
	if (!accessToken) return null
	const accessClaims = jwtClaims(accessToken)
	const idToken = optionalString(tokens?.id_token)
	const idClaims = idToken ? jwtClaims(idToken) : {}
	const accountId =
		optionalString(tokens?.account_id) ?? accessClaims.accountId ?? idClaims.accountId
	if (!accountId) return null
	return codexCredentialFromTokens({
		accessToken,
		...(optionalString(tokens?.refresh_token)
			? { refreshToken: optionalString(tokens?.refresh_token) }
			: {}),
		accountId,
	})
}

/** Prefer the credential whose access token remains valid for longer. */
export function preferFresherCredential<T extends AgentOAuthCredential>(
	left: T | null,
	right: T | null,
	now = Date.now(),
): T | null {
	if (!left) return right
	if (!right) return left
	const leftExpiry = left.expiresAt ?? Number.POSITIVE_INFINITY
	const rightExpiry = right.expiresAt ?? Number.POSITIVE_INFINITY
	const leftFresh = leftExpiry > now + 60_000
	const rightFresh = rightExpiry > now + 60_000
	if (leftFresh !== rightFresh) return leftFresh ? left : right
	return leftExpiry >= rightExpiry ? left : right
}
