/**
 * Discover usable credential sources, reachable local servers, and public Zen.
 *
 * Claude/Codex device sessions precede Namzu-owned sign-ins and their optional
 * API environment alternatives. Gemini prefers environment API keys, then a
 * Namzu-owned saved key, then its installed CLI Google session. Zen/Go use
 * direct API environment variables, then exact API entries in OpenCode's owner
 * store. Anonymous Zen is offered without a credential or local installation
 * and is ordered last; discovery has not verified inference access.
 *
 * A public source means the documented anonymous option exists. It does not
 * assert model inference access or network reachability. Local servers require a
 * successful bounded probe. Discovery never writes borrowed credentials.
 */

import { EnvCredentialProvider } from '@namzu/sdk'

import type { CustomEndpoint } from '../../config/custom-endpoints.js'
import { startupNow, startupSpan, startupTime } from '../../startup-record.js'
import { hasApiCredential } from './access.js'
import type { ApiKeyHelper } from './api-key-helper.js'
import {
	apiKeysPath,
	credentialsPath,
	googleApiKeyPath,
	locateStoredCodexCredential,
	locateStoredSubscriptionCredential,
	readStoredApiKeys,
	readStoredCodexCredential,
	readStoredGeminiApiKey,
	readStoredSubscriptionCredential,
} from './credential-store.js'
import {
	detectCustomEndpoint,
	endpointCredentialId,
	readEndpointSettings,
} from './custom-endpoints.js'
import { readGeminiFileCredentialCandidates } from './gemini-credentials.js'
import {
	preferFresherCredential,
	readClaudeFileCredentialCandidates,
	readCodexFileCredentialCandidates,
	readOpenCodeApiCredentialCandidates,
} from './harness-credentials.js'
import { KEYCHAIN_SERVICE, readAgentKeychainCredential } from './keychain.js'
import type { CredentialOrigin } from './oauth.js'
import {
	PROVIDER_REGISTRY,
	type ProviderId,
	type ProviderRegistryEntry,
	replaceCustomProviderEntries,
} from './registry.js'
import { windowsHomeForDiscovery } from './windows-home.js'

export type DetectionSource =
	| { readonly kind: 'env'; readonly envName: string }
	/** Anonymous Zen option; inference access and connectivity are unverified. */
	| { readonly kind: 'public' }
	/** A read-only API key owned by OpenCode, kept on its original billing route. */
	| { readonly kind: 'opencode-file'; readonly path: string }
	| { readonly kind: 'probe'; readonly url: string }
	| { readonly kind: 'keychain'; readonly service: string }
	/** A read-only Claude Code OAuth envelope owned by the Claude CLI. */
	| { readonly kind: 'claude-file'; readonly path: string }
	/** A read-only ChatGPT/Codex OAuth envelope owned by the Codex CLI. */
	| { readonly kind: 'codex-file'; readonly path: string }
	/** A Google account session owned by Gemini CLI. */
	| { readonly kind: 'gemini-file'; readonly path: string; readonly expired?: true }
	/** A Gemini API key Namzu stored after the operator pasted it. */
	| { readonly kind: 'stored-gemini-key'; readonly path: string }
	/** An API key a person pasted for this provider and Namzu saved privately. */
	| { readonly kind: 'stored-api-key'; readonly path: string }
	/** A command from the person's own config (`apiKeyHelper`) that prints the key. Never a path or the key. */
	| { readonly kind: 'helper' }
	/**
	 * namzu's own credential store — a subscription the operator signed in to
	 * from inside namzu. Carries the path because "where did this come from"
	 * is the first question asked of a credential nobody typed.
	 *
	 * `shared: 'desktop'` marks a sign-in read in place from Namzu Desktop's store on the
	 * paired Windows side (see `desktop-sign-in.ts`); `path` is that file.
	 */
	| { readonly kind: 'stored'; readonly path: string; readonly shared?: 'desktop' }
	/**
	 * Typed into a running namzu and held in memory for this session.
	 *
	 * Never produced by `discoverProviders` — discovery reads the machine, and
	 * this one came from a person. It is in the union so a credential the
	 * operator typed flows through every path that handles a discovered one,
	 * differing only where a surface says where it came from.
	 */
	| { readonly kind: 'session' }

export interface DetectedProvider {
	readonly entry: ProviderRegistryEntry
	readonly customEndpoint?: CustomEndpoint
	/** First positive source (used by default). */
	readonly source: DetectionSource
	/** Resolved API key, if the source carried one. */
	readonly apiKey?: string
	/** Resolved base URL (overrides the registry default if set). */
	readonly baseUrl?: string
	/** Present when `apiKey` came from the person's `apiKeyHelper`: asked again for a fresh key. */
	readonly keyHelper?: ApiKeyHelper
	/**
	 * OAuth refresh metadata, present only when `apiKey` is an OAuth access
	 * token carrying a refresh token + expiry (namzu's own store, or the
	 * Keychain). Lets the session layer renew a lapsed token instead of
	 * failing with a 401.
	 *
	 * `origin` travels with it because the refresh has to be written BACK, and
	 * the two sources are not interchangeable: one is namzu's file and the
	 * other is a co-installed tool's Keychain entry.
	 */
	readonly oauth?: {
		readonly refreshToken?: string
		readonly expiresAt?: number
		readonly origin?: CredentialOrigin
		/** Exact Claude owner file admitted by discovery. */
		readonly sourcePath?: string
	}
	/** Account-routed OAuth metadata for the Codex Responses backend. */
	readonly codex?: {
		readonly accountId: string
		readonly expiresAt?: number
		readonly origin: 'codex-file' | 'stored'
	}
	/** Exact owner file and optional Google Cloud billing project, never a Namzu project ID. */
	readonly gemini?: {
		readonly sourcePath: string
		readonly projectId?: string
	}
	/** Other sources that also satisfy this provider — informational. */
	readonly alternatives: readonly DetectionSource[]
}

export interface DiscoverOptions {
	/** Override `process.env` for tests. */
	readonly env?: NodeJS.ProcessEnv
	/** Override `homedir()` for tests. */
	readonly home?: string
	/** Override the fetch impl for probe URLs (tests inject a mock). */
	readonly fetch?: typeof fetch
	/** Probe deadline in ms (default 300). */
	readonly probeTimeoutMs?: number
	/** Skip network probes entirely (tests, offline mode). */
	readonly skipProbes?: boolean
	/** Skip the macOS Keychain read (tests, non-darwin runs). */
	readonly skipKeychain?: boolean
	/** Skip Namzu-owned credential stores (test and embedding option). */
	readonly skipStored?: boolean
	/** Explicit paired Windows home for a WSL credential fixture. */
	readonly windowsHome?: string | null
	/**
	 * The person's `apiKeyHelper` commands by provider id. Only a session that will use the key
	 * passes them: listing and status screens leave them out, so they never run a command.
	 */
	readonly apiKeyHelpers?: Readonly<Partial<Record<string, ApiKeyHelper>>>
	/** Told, with text that holds no secret, why a helper gave no key. */
	readonly onApiKeyHelperError?: (providerId: string, message: string) => void
}

/**
 * Providers backed by a subscription session that is already usable now.
 *
 * This is intentionally narrower than "detected providers". An API key, a
 * custom endpoint, and a local model are all valid optional choices, but none
 * means the operator has already signed in to Claude or Codex. First-run
 * routing uses this distinction to avoid asking for a second credential when
 * the device already owns one.
 *
 * `CLAUDE_CODE_OAUTH_TOKEN` is included because it is the environment form of
 * the same Claude device session. Generic Anthropic token/key variables are
 * not: they are explicit API credentials and remain ordinary picker choices.
 */
export function signedInSubscriptionProviders(
	detected: readonly DetectedProvider[],
): readonly DetectedProvider[] {
	return detected.filter((provider) => {
		if (provider.entry.id === 'google')
			return provider.source.kind === 'gemini-file' && !provider.source.expired
		if (provider.entry.subscriptionLogin === undefined) return false
		return [provider.source, ...provider.alternatives].some(
			(source) =>
				source.kind === 'claude-file' ||
				source.kind === 'codex-file' ||
				source.kind === 'keychain' ||
				source.kind === 'stored' ||
				(source.kind === 'env' && source.envName === 'CLAUDE_CODE_OAUTH_TOKEN'),
		)
	})
}

const DEFAULT_PROBE_TIMEOUT_MS = 300

function storedSource(
	location: ReturnType<typeof locateStoredSubscriptionCredential>,
	home: string | undefined,
): Extract<DetectionSource, { kind: 'stored' }> {
	if (location?.shared) return { kind: 'stored', path: location.path, shared: location.shared }
	return {
		kind: 'stored',
		path: location?.path ?? credentialsPath(...(home === undefined ? [] : [home])),
	}
}

export async function discoverProviders(
	opts: DiscoverOptions = {},
): Promise<readonly DetectedProvider[]> {
	const env = opts.env ?? process.env
	// `anyKey`, because the registry's `envVars` are credential names BY
	// CONSTRUCTION — the seam's own name filter would be a second opinion on
	// a list that is already the answer, and a provider whose variable did
	// not look credential-shaped would silently stop being discovered.
	// The vocabulary agreement is asserted instead, where it can fail loudly.
	const credentials = new EnvCredentialProvider({ env, anyKey: true })
	const detected: DetectedProvider[] = []
	// Asked once for the four credential families below: on WSL each ask is a
	// blocking round trip into Windows.
	const windowsHome =
		opts.windowsHome !== undefined
			? opts.windowsHome
			: opts.home === undefined
				? await startupTime('discovery.windows_home', () => windowsHomeForDiscovery(env))
				: null
	const credentialReadsAt = startupNow()
	const geminiCredentials = readGeminiFileCredentialCandidates(opts.home, env, windowsHome)

	// Read both credential sources once, up front, so the loop body stays
	// uniform. Only anthropic consumes either.
	//
	// ## Two lookups, one store per credential — do not "fix" this
	//
	// These are two SOURCES, not two stores, and the difference is the whole
	// design. A credential belongs to exactly one of them for its whole life:
	// the one namzu obtained lives in namzu's file, the one a co-installed tool
	// obtained lives in that tool's Keychain entry, and `origin` — set below and
	// carried on the detected provider — is what pairs every later READ with the
	// matching WRITE (see `oauth.ts`).
	//
	// So the two obvious tidy-ups are both defects:
	//
	//  - **Merging them into one lookup** would blend fields across sources —
	//    an access token from one with a refresh token from the other. The
	//    refresh would then be attempted with a token the endpoint never issued
	//    against that access token, and the failure surfaces as a 401 in a
	//    session the operator signed into successfully.
	//  - **Writing a refresh back to both** would put namzu's secret in another
	//    product's envelope, under their name, and give one credential two
	//    homes that drift the moment either side rotates.
	//
	// A second lookup is not a gap to be closed; it is the only way to reach a
	// credential namzu did not write. What must stay single is the store each
	// credential is read from and written to, and that is `origin`'s job.
	const storedCredential = opts.skipStored
		? null
		: readStoredSubscriptionCredential(...(opts.home === undefined ? [] : [opts.home]))
	const storedCodexCredential = opts.skipStored
		? null
		: readStoredCodexCredential(...(opts.home === undefined ? [] : [opts.home]))
	// One read for every provider that accepts a typed key, not one per provider.
	const storedApiKeys: Readonly<Record<string, string>> = opts.skipStored
		? {}
		: readStoredApiKeys(...(opts.home === undefined ? [] : [opts.home]))
	const storedGeminiApiKey = opts.skipStored
		? null
		: readStoredGeminiApiKey(...(opts.home === undefined ? [] : [opts.home]))
	// macOS-only: the OAuth credential a co-installed tool keeps in the login
	// Keychain.
	// A custom Claude profile has its own Keychain service. This reader only
	// knows the default service, so it must not supply a different account.
	const keychainCredential =
		opts.skipKeychain || env.CLAUDE_CONFIG_DIR ? null : readAgentKeychainCredential()
	const claudeFileCredentials = readClaudeFileCredentialCandidates(opts.home, env, windowsHome)
	const openCodeCredentials = readOpenCodeApiCredentialCandidates(opts.home, env, windowsHome)
	const codexFileCredentials = readCodexFileCredentialCandidates(
		opts.home,
		env,
		windowsHome,
	).filter(
		(candidate) =>
			candidate.credential.expiresAt === undefined ||
			candidate.credential.expiresAt - Date.now() > 60_000,
	)
	const usableCodexFileCredential = codexFileCredentials.reduce<
		(typeof codexFileCredentials)[number] | null
	>((current, candidate) => {
		if (!current) return candidate
		return preferFresherCredential(current.credential, candidate.credential) ===
			candidate.credential
			? candidate
			: current
	}, null)
	startupSpan('discovery.credential_reads', credentialReadsAt)

	// Local servers are asked at the same moment, so a machine with none costs one deadline
	// rather than one per server. Each answer is only read for a provider with no other source.
	const probes = new Map<ProviderId, Promise<boolean>>()
	if (!opts.skipProbes) {
		for (const probed of Object.values(PROVIDER_REGISTRY)) {
			if (probed.probeUrl) probes.set(probed.id, probe(probed.probeUrl, opts))
		}
	}

	for (const id of Object.keys(PROVIDER_REGISTRY) as readonly ProviderId[]) {
		const entry = PROVIDER_REGISTRY[id]
		const sources: DetectionSource[] = []
		let apiKey: string | undefined
		let anonymousSelected = false
		let oauth: DetectedProvider['oauth']
		let codex: DetectedProvider['codex']
		let gemini: DetectedProvider['gemini']
		let keyHelper: ApiKeyHelper | undefined

		if (id === 'anthropic') {
			const borrowedCandidates = [
				...claudeFileCredentials.map(({ credential, path }) => ({
					credential,
					source: { kind: 'claude-file', path } as const,
				})),
				...(keychainCredential
					? [
							{
								credential: keychainCredential,
								source: {
									kind: 'keychain',
									service: KEYCHAIN_SERVICE,
								} as const,
							},
						]
					: []),
			].filter(
				(candidate) =>
					candidate.credential.expiresAt === undefined ||
					candidate.credential.expiresAt - Date.now() > 60_000 ||
					(candidate.source.kind === 'claude-file' &&
						candidate.credential.refreshToken !== undefined),
			)
			const borrowed = borrowedCandidates.reduce<(typeof borrowedCandidates)[number] | null>(
				(current, candidate) => {
					if (!current) return candidate
					return preferFresherCredential(current.credential, candidate.credential) ===
						candidate.credential
						? candidate
						: current
				},
				null,
			)
			if (borrowed) {
				if (apiKey === undefined) {
					apiKey = borrowed.credential.accessToken
					oauth = {
						refreshToken: borrowed.credential.refreshToken,
						expiresAt: borrowed.credential.expiresAt,
						origin: borrowed.source.kind === 'claude-file' ? 'claude-file' : 'keychain',
						...(borrowed.source.kind === 'claude-file' ? { sourcePath: borrowed.source.path } : {}),
					}
				}
				sources.push(borrowed.source)
			}
			for (const candidate of borrowedCandidates) {
				if (candidate !== borrowed) sources.push(candidate.source)
			}
			if (storedCredential) {
				if (apiKey === undefined) {
					apiKey = storedCredential.accessToken
					oauth = {
						refreshToken: storedCredential.refreshToken,
						expiresAt: storedCredential.expiresAt,
						origin: 'stored',
					}
				}
				sources.push(storedSource(locateStoredSubscriptionCredential(opts.home), opts.home))
			}
		}

		if (id === 'codex' && (storedCodexCredential || usableCodexFileCredential)) {
			const credential = usableCodexFileCredential?.credential ?? storedCodexCredential
			if (!credential) throw new Error('unreachable')
			apiKey = credential.accessToken
			sources.push(
				usableCodexFileCredential
					? { kind: 'codex-file', path: usableCodexFileCredential.path }
					: storedSource(locateStoredCodexCredential(opts.home), opts.home),
			)
			codex = {
				accountId: credential.accountId,
				expiresAt: credential.expiresAt,
				origin: usableCodexFileCredential ? 'codex-file' : 'stored',
			}
			if (storedCodexCredential && usableCodexFileCredential) {
				sources.push(storedSource(locateStoredCodexCredential(opts.home), opts.home))
			}
			for (const candidate of codexFileCredentials) {
				if (candidate !== usableCodexFileCredential) {
					sources.push({ kind: 'codex-file', path: candidate.path })
				}
			}
		}

		for (const envName of entry.envVars) {
			// Through the SDK's seam rather than a direct `env[envName]`. The
			// read is identical; what changes is that a host embedding the SDK
			// without this CLI can now answer the same question with its own
			// provider, and that the "is this a credential" vocabulary is the
			// one the host-bash scrub uses rather than a third table beside it.
			const resolved = await credentials.resolve(envName)
			if (anonymousSelected) continue
			if ((id === 'zen' || id === 'zen-go') && resolved?.value.trim() === 'public') {
				if (sources.length === 0) {
					anonymousSelected = true
					sources.push({ kind: 'env', envName })
				}
				continue
			}
			if (resolved && hasApiCredential(entry, resolved.value)) {
				if (apiKey === undefined) apiKey = resolved.value
				sources.push({ kind: 'env', envName })
			}
		}
		// The person's own helper outranks a sign-in found on the machine and a saved key, and
		// yields to a key in the environment, which says what this shell wants.
		const helper = opts.apiKeyHelpers?.[id]
		if (helper && !sources.some((source) => source.kind === 'env')) {
			try {
				const key = await helper.get()
				if (hasApiCredential(entry, key)) {
					apiKey = key
					oauth = undefined
					codex = undefined
					gemini = undefined
					keyHelper = helper
					sources.unshift({ kind: 'helper' })
				}
			} catch (error) {
				opts.onApiKeyHelperError?.(
					id,
					error instanceof Error ? error.message : 'The API key helper failed.',
				)
			}
		}
		if (!opts.skipStored && id !== 'google' && entry.acceptsTypedCredential) {
			const saved = Object.hasOwn(storedApiKeys, id) ? (storedApiKeys[id] ?? null) : null
			if (saved && hasApiCredential(entry, saved)) {
				if (apiKey === undefined) apiKey = saved
				sources.push({ kind: 'stored-api-key', path: apiKeysPath(opts.home) })
			}
		}
		if (id === 'google') {
			if (storedGeminiApiKey && hasApiCredential(entry, storedGeminiApiKey)) {
				if (apiKey === undefined) apiKey = storedGeminiApiKey
				sources.push({
					kind: 'stored-gemini-key',
					path: googleApiKeyPath(...(opts.home === undefined ? [] : [opts.home])),
				})
			}
			const borrowed = geminiCredentials[0]
			if (borrowed) {
				if (apiKey === undefined) {
					apiKey = borrowed.credential.accessToken
					const projectId = env.GOOGLE_CLOUD_PROJECT?.trim() || env.GOOGLE_CLOUD_PROJECT_ID?.trim()
					gemini = {
						sourcePath: borrowed.path,
						...(projectId ? { projectId } : {}),
					}
				}
				sources.push({
					kind: 'gemini-file',
					path: borrowed.path,
					...(borrowed.expired ? { expired: true } : {}),
				})
			}
		}
		if (id === 'zen' || id === 'zen-go') {
			for (const candidate of openCodeCredentials) {
				if (anonymousSelected) break
				if (candidate.provider !== id) continue
				if (apiKey === undefined) apiKey = candidate.apiKey
				sources.push(candidate.source)
			}
			if (id === 'zen' && sources.length === 0) sources.push({ kind: 'public' })
		}
		if (id === 'zen-go' && anonymousSelected) continue
		if (sources.length === 0 && entry.probeUrl && probes.has(id)) {
			const reachable = await probes.get(id)
			if (reachable) {
				sources.push({ kind: 'probe', url: entry.probeUrl })
			}
		}
		if (sources.length > 0) {
			detected.push({
				entry,
				source: sources[0] as DetectionSource,
				apiKey,
				baseUrl: entry.defaultBaseUrl,
				...(oauth ? { oauth } : {}),
				...(codex ? { codex } : {}),
				...(gemini ? { gemini } : {}),
				...(keyHelper ? { keyHelper } : {}),
				alternatives: sources.slice(1),
			})
		}
	}
	// With nothing saved the first entry is the default: a sign-in already on this computer, then
	// an API key, then a local server, then the keyless Zen free models. The sort is stable, so
	// the registry order still decides between two of the same kind. An explicit public
	// environment marker retains env provenance but is still anonymous.
	const { config } = readEndpointSettings({
		env,
		...(opts.home === undefined ? {} : { home: opts.home }),
	})
	const custom = (config.customEndpoints ?? []).map((endpoint) =>
		detectCustomEndpoint(endpoint, storedApiKeys[endpointCredentialId(endpoint)]),
	)
	replaceCustomProviderEntries(custom.map(({ entry }) => entry))
	return [...detected, ...custom].sort((left, right) => automaticRank(left) - automaticRank(right))
}

/** Whether this is the keyless Zen free tier: offered, but nothing the person connected. */
export function isAnonymousZen(provider: DetectedProvider): boolean {
	return provider.entry.id === 'zen' && !hasApiCredential(provider.entry, provider.apiKey)
}

/** How a provider was found, in the order a first open prefers them. */
export type AutomaticKind = 'sign-in' | 'key' | 'local' | 'free'

const AUTOMATIC_ORDER: readonly AutomaticKind[] = ['sign-in', 'key', 'local', 'free']

export function automaticKind(provider: DetectedProvider): AutomaticKind {
	if (isAnonymousZen(provider)) return 'free'
	if (signedInSubscriptionProviders([provider]).length > 0) return 'sign-in'
	if (provider.customEndpoint || provider.source?.kind === 'probe') return 'local'
	return 'key'
}

function automaticRank(provider: DetectedProvider): number {
	return provider.customEndpoint
		? AUTOMATIC_ORDER.length
		: AUTOMATIC_ORDER.indexOf(automaticKind(provider))
}

/**
 * What to start with when nothing is saved: the best thing found, never something that needs
 * setting up. Null only when nothing at all is available.
 */
export function automaticChoice(
	detected: readonly DetectedProvider[],
): { readonly provider: DetectedProvider; readonly kind: AutomaticKind } | null {
	const ranked = [...detected].sort((left, right) => automaticRank(left) - automaticRank(right))
	const provider = ranked[0]
	return provider ? { provider, kind: automaticKind(provider) } : null
}

/**
 * The sentence that says what was picked, in plain words: no ids, no variable names.
 * The person can change it from the model picker.
 */
export function describeAutomaticChoice(choice: {
	readonly provider: DetectedProvider
	readonly kind: AutomaticKind
}): string {
	const { provider, kind } = choice
	const product = provider.entry.label.replace(/\s*\(.*\)\s*$/, '').trim() || provider.entry.label
	switch (kind) {
		case 'sign-in': {
			const account =
				provider.entry.id === 'anthropic'
					? 'Claude'
					: provider.entry.id === 'codex'
						? 'ChatGPT or Codex'
						: product
			return `Using your ${account} sign-in, found on this computer.`
		}
		case 'key':
			return `Using your ${product} key, found on this computer.`
		case 'local':
			return `Using ${product} running on this computer.`
		case 'free':
			return "Using Zen's free models (experimental)."
	}
}

async function probe(url: string, opts: DiscoverOptions): Promise<boolean> {
	const fetchFn = opts.fetch ?? globalThis.fetch
	const controller = new AbortController()
	const timer = setTimeout(
		() => controller.abort(),
		opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
	)
	try {
		const res = await fetchFn(url, {
			method: 'GET',
			signal: controller.signal,
		})
		return res.ok
	} catch {
		return false
	} finally {
		clearTimeout(timer)
	}
}

/** Resolve a single detected provider by id from the discovered list. */
export function findDetected(
	list: readonly DetectedProvider[],
	id: ProviderId,
): DetectedProvider | null {
	return list.find((d) => d.entry.id === id) ?? null
}
