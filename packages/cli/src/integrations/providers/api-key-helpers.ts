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
	} catch {
		return {}
	}
	const helpers: Partial<Record<string, ApiKeyHelper>> = {}
	for (const [provider, command] of Object.entries(declared ?? {})) {
		helpers[provider] = createApiKeyHelper({
			command,
			env,
			onStale: (message) => cliLogger().warn(message),
		})
	}
	return helpers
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
