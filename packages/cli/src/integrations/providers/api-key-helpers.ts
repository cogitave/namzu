import { loadBootstrapConfigWithProvenance } from '../../config/load.js'
import { cliLogger } from '../../logging.js'
import { type ApiKeyHelper, createApiKeyHelper } from './api-key-helper.js'

/**
 * The `apiKeyHelper` commands a session may run, one helper (and so one kept key) per provider.
 *
 * Read from the user's file and the managed one only (`loadBootstrapConfigWithProvenance` has no
 * project layer, and the project loader drops the key besides), so a repository cannot make
 * Namzu run its command. A file that does not load gives none: the loader reports that where it
 * is read for everything else.
 */
export function configuredApiKeyHelpers(
	env: NodeJS.ProcessEnv = process.env,
): Readonly<Partial<Record<string, ApiKeyHelper>>> {
	let declared: Readonly<Record<string, string | readonly string[]>> | undefined
	try {
		declared = loadBootstrapConfigWithProvenance({ env }).config.apiKeyHelper
	} catch (error) {
		// The message names the setting at fault, never a key. Without it a person sees only
		// "No credential found" and cannot tell the helper was never read.
		cliLogger().warn('The API key helper setting was not read', {
			'namzu.config.error':
				error instanceof Error ? error.message : 'the settings file did not load',
		})
		failures.clear()
		kept.clear()
		return {}
	}
	const helpers: Partial<Record<string, ApiKeyHelper>> = {}
	const live = new Set<string>()
	for (const [provider, command] of Object.entries(declared ?? {})) {
		const cacheKey = JSON.stringify([
			provider,
			command,
			env.NAMZU_HOME,
			env.HOME,
			env.NAMZU_API_KEY_HELPER_TTL_MS,
		])
		live.add(cacheKey)
		latestEnv.set(cacheKey, env)
		let helper = kept.get(cacheKey)
		if (!helper) {
			const inner = createApiKeyHelper({
				command,
				env,
				// The shared helper runs with the environment of the latest caller, not the first.
				resolveEnv: () => latestEnv.get(cacheKey) ?? env,
				onStale: (message) => cliLogger().warn(message),
			})
			helper = {
				async get(options) {
					const key = await inner.get(options)
					failures.delete(provider)
					return key
				},
				reset: () => inner.reset(),
			}
			kept.set(cacheKey, helper)
		}
		helpers[provider] = helper
	}
	// A helper whose command was removed or changed no longer holds a key, and a failure noted for
	// a provider that has none must not colour an unrelated refusal later.
	for (const cacheKey of [...kept.keys()]) {
		if (!live.has(cacheKey)) {
			kept.delete(cacheKey)
			latestEnv.delete(cacheKey)
		}
	}
	for (const provider of failures.keys()) if (!(provider in helpers)) failures.delete(provider)
	return helpers
}

/**
 * One helper per provider and command, shared by every probe in the process: a probe builds its
 * helpers anew, and without this each provider listing or re-probe would run the command again
 * instead of answering from the kept key within its TTL.
 */
const latestEnv = new Map<string, NodeJS.ProcessEnv>()
const kept = new Map<string, ApiKeyHelper>()

/** For tests: forget every shared helper and noted failure. */
export function resetApiKeyHelperState(): void {
	kept.clear()
	failures.clear()
}

/** Why a provider's helper gave no key, for the refusal that follows; never holds the key. */
const failures = new Map<string, string>()

export function noteApiKeyHelperFailure(providerId: string, message: string): void {
	failures.set(providerId, message)
	cliLogger().warn(message, { 'namzu.provider.id': providerId })
}

export function apiKeyHelperFailure(providerId: string): string | undefined {
	return failures.get(providerId)
}
