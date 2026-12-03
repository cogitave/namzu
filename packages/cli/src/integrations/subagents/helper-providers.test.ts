import { describe, expect, it } from 'vitest'

import type { ModelListing } from '../../tui/agent.js'
import { resolveModelSwitch } from '../../tui/model-switch.js'
import { type DetectedProvider, PROVIDER_REGISTRY } from '../providers/index.js'
import { pinHelperProvider } from './helper-providers.js'

function detected(id: 'anthropic' | 'openrouter'): DetectedProvider {
	return {
		entry: PROVIDER_REGISTRY[id],
		apiKey: 'fixture-key',
		source: { kind: 'session' },
		alternatives: [],
	}
}

describe('a helper that names a model but no provider', () => {
	const model = 'vendor/model-1'
	const providers = [detected('anthropic'), detected('openrouter')]
	const describeModels = async (id: string): Promise<ModelListing> =>
		id === 'anthropic'
			? { kind: 'failed', reason: 'Model listing failed.' }
			: { kind: 'ok', models: [{ id: model, name: model }] }

	it('is moved onto a named provider when the request is left open', async () => {
		const result = await resolveModelSwitch(
			{ model },
			{ currentProvider: 'anthropic', detected: providers, describeModels },
		)
		expect(result.kind).toBe('resolved')
	})

	it('stays on the job provider and is rejected when its listing fails', async () => {
		const result = await resolveModelSwitch(pinHelperProvider({ model }, 'anthropic'), {
			currentProvider: 'anthropic',
			detected: providers,
			describeModels,
		})
		expect(result.kind).toBe('rejected')
	})

	it('keeps a provider the helper named', () => {
		expect(pinHelperProvider({ model, provider: 'openrouter' }, 'anthropic').provider).toBe(
			'openrouter',
		)
		expect(pinHelperProvider({ model, provider: '  ' }, 'anthropic').provider).toBe('anthropic')
	})
})
