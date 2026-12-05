import { createHash } from 'node:crypto'
import type { HttpConfig } from '@namzu/http'
import type { CustomEndpoint } from '../../config/custom-endpoints.js'
import { configFilePolicy } from '../../config/file-policy.js'
import { type LoadConfigOptions, loadBootstrapConfigWithProvenance } from '../../config/load.js'
import type { DetectedProvider } from './discover.js'

export function readEndpointSettings(options: LoadConfigOptions = {}) {
	const { profile, launchLayers } = configFilePolicy.getStore() ?? {}
	return loadBootstrapConfigWithProvenance({
		...(profile === undefined ? {} : { profile }),
		...(launchLayers === undefined ? {} : { launchLayers }),
		...options,
	})
}

export function endpointId(name: string): `custom:${string}` {
	return `custom:${createHash('sha256').update(name.normalize('NFC').toLowerCase()).digest('hex').slice(0, 32)}`
}

// Bind a stored credential to the destination and its authentication scheme.
export function endpointCredentialId(endpoint: CustomEndpoint): string {
	const route = JSON.stringify([endpoint.baseUrl, endpoint.wireKind, endpoint.headerNames])
	return `${endpointId(endpoint.name)}:${createHash('sha256').update(route).digest('hex')}`
}

export function endpointDriverConfig(endpoint: CustomEndpoint, key?: string): HttpConfig {
	return {
		baseURL: endpoint.baseUrl,
		dialect: endpoint.wireKind === 'messages' ? 'anthropic' : 'openai',
		allowRedirects: false,
		includeErrorDetails: false,
		...(key &&
			(endpoint.headerNames?.length
				? {
						headers: Object.fromEntries(endpoint.headerNames.map((name) => [name, key])),
					}
				: { apiKey: key })),
	}
}

export function detectCustomEndpoint(endpoint: CustomEndpoint, apiKey?: string): DetectedProvider {
	const id = endpointId(endpoint.name)
	return {
		entry: {
			id,
			label: endpoint.name,
			vendor: 'http',
			envVars: [],
			defaultModel: endpoint.models[0],
			requiresApiKey: false,
			acceptsTypedCredential: false,
			constructible: true,
			driverPackage: '@namzu/http',
		},
		source: { kind: 'session' },
		alternatives: [],
		apiKey,
		customEndpoint: endpoint,
	}
}
