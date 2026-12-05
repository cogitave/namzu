import { expect, it } from 'vitest'
import { customEndpointOutcome } from './provider-connections-model.js'

it('gives each endpoint check outcome distinct, plain wording', () => {
	const messages = Object.values(customEndpointOutcome)
	expect(new Set(messages).size).toBe(5)
	expect(customEndpointOutcome['key-rejected']).toContain('rejected the credential')
	expect(customEndpointOutcome['model-unavailable']).toContain('configured model')
})
