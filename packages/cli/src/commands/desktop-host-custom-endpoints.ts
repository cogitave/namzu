import { ProviderRequestError } from '@namzu/sdk'
import { parseCustomEndpoints } from '../config/custom-endpoints.js'
import { ConfigLoadError, ConfigValueError } from '../config/load.js'
import { editUserConfigDocument, withUserConfigLock } from '../config/user-config.js'
import {
	clearStoredApiKey,
	readOwnStoredApiKey,
	writeStoredApiKey,
} from '../integrations/providers/credential-store.js'
import {
	endpointCredentialId,
	endpointDriverConfig,
	endpointId,
	readEndpointSettings,
} from '../integrations/providers/custom-endpoints.js'

function exact(params: Record<string, unknown>, keys: readonly string[]): void {
	if (Object.keys(params).some((key) => !keys.includes(key)))
		throw new Error('This endpoint action contains an unknown field.')
}

function inventory() {
	const { config, provenance } = readEndpointSettings()
	const source = provenance.customEndpoints
	return {
		endpoints: config.customEndpoints ?? [],
		editable: source === undefined || source.kind === 'user-file',
	}
}

function list() {
	const { endpoints, editable } = inventory()
	return {
		editable,
		endpoints: endpoints.map((endpoint) => ({
			...endpoint,
			id: endpointId(endpoint.name),
		})),
	}
}

async function check(params: Record<string, unknown>) {
	exact(params, ['id', 'model'])
	const { DialectMismatchError, HttpProvider } = await import('@namzu/http')
	try {
		const endpoint = inventory().endpoints.find((entry) => endpointId(entry.name) === params.id)
		const model = params.model === undefined ? endpoint?.models[0] : params.model
		if (!endpoint || typeof model !== 'string' || !endpoint.models.includes(model))
			return { status: 'invalid-configuration' }
		const provider = new HttpProvider({
			...endpointDriverConfig(
				endpoint,
				readOwnStoredApiKey(endpointCredentialId(endpoint)) ?? undefined,
			),
			timeout: 8_000,
		})
		for await (const chunk of provider.chatStream({
			model,
			messages: [{ role: 'user', content: 'Connection check' }],
			maxTokens: 1,
			signal: AbortSignal.timeout(8_000),
		})) {
			if (chunk.finishReason !== undefined) return { status: 'ok' }
		}
		return { status: 'invalid-configuration' }
	} catch (error) {
		if (
			error instanceof DialectMismatchError ||
			error instanceof ConfigLoadError ||
			error instanceof ConfigValueError
		)
			return { status: 'invalid-configuration' }
		if (error instanceof ProviderRequestError) {
			if (error.status === 401 || error.status === 403) return { status: 'key-rejected' }
			if (error.status === 404 || error.status === 422 || error.kind === 'no_endpoints')
				return { status: 'model-unavailable' }
			if (error.kind === 'bad_request') return { status: 'invalid-configuration' }
		}
		return { status: 'endpoint-unreachable' }
	}
}

export function createCustomEndpointMethods(refresh: () => Promise<unknown>) {
	async function mutate(action: 'add' | 'change' | 'remove', params: Record<string, unknown>) {
		exact(
			params,
			action === 'remove'
				? ['id']
				: action === 'add'
					? ['endpoint', 'credential']
					: ['id', 'endpoint', 'credential'],
		)
		const credential = params.credential
		if (
			credential !== undefined &&
			credential !== null &&
			(typeof credential !== 'string' ||
				!credential ||
				credential.length > 4096 ||
				/[^\x20-\x7e]/u.test(credential))
		)
			throw new Error('Enter a valid credential.')
		withUserConfigLock(() => {
			const { endpoints, editable } = inventory()
			if (!editable)
				throw new Error(
					'These endpoints are set for this launch, by a profile, or by managed settings.',
				)
			const before = endpoints.find((endpoint) => endpointId(endpoint.name) === params.id)
			if (action !== 'add' && !before) throw new Error('This endpoint no longer exists.')
			const after = action === 'remove' ? undefined : parseCustomEndpoints([params.endpoint])[0]
			const remaining = endpoints.filter((endpoint) => endpoint !== before)
			const next = parseCustomEndpoints(after ? [...remaining, after] : remaining)
			const previousKeyId = before && endpointCredentialId(before)
			const keyId = after && endpointCredentialId(after)
			const previousKey = keyId && credential !== undefined ? readOwnStoredApiKey(keyId) : null
			if (keyId && typeof credential === 'string') writeStoredApiKey(keyId, credential)
			if (keyId && credential === null) clearStoredApiKey(keyId)
			try {
				editUserConfigDocument((doc) => doc.set('customEndpoints', next))
			} catch (error) {
				if (keyId && credential !== undefined) {
					if (previousKey) writeStoredApiKey(keyId, previousKey)
					else clearStoredApiKey(keyId)
				}
				throw error
			}
			if (previousKeyId && previousKeyId !== keyId) clearStoredApiKey(previousKeyId)
		})
		await refresh()
		return list()
	}
	return {
		'namzu/providers/custom/list': (params: Record<string, unknown>) => {
			exact(params, [])
			return list()
		},
		'namzu/providers/custom/add': (params: Record<string, unknown>) => mutate('add', params),
		'namzu/providers/custom/change': (params: Record<string, unknown>) => mutate('change', params),
		'namzu/providers/custom/remove': (params: Record<string, unknown>) => mutate('remove', params),
		'namzu/providers/custom/check': check,
	}
}
