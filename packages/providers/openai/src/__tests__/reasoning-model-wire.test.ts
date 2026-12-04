import type { ChatCompletionParams } from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'

import { OpenAIProvider } from '../client.js'
import type { OpenAIConfig } from '../types.js'

/**
 * A reasoning model takes `max_completion_tokens` and refuses the sampling
 * fields on Chat Completions; other models and compatible endpoints keep
 * `max_tokens`. The choice follows the model and the endpoint.
 */

function providerOver(config: Partial<OpenAIConfig>) {
	const provider = new OpenAIProvider({ apiKey: 'test-key', ...config })
	const create = vi.fn(async (_body: Record<string, unknown>) =>
		(async function* () {
			yield {
				id: 'c1',
				choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
				usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
			}
		})(),
	)
	;(provider as unknown as { client: { chat: { completions: { create: unknown } } } }).client = {
		chat: { completions: { create } },
	}
	return { provider, create }
}

const sized: Partial<ChatCompletionParams> = {
	maxTokens: 64,
	temperature: 0.2,
	topP: 0.9,
	frequencyPenalty: 0.1,
	presencePenalty: 0.1,
}

async function wireFor(model: string, config: Partial<OpenAIConfig>, extra = sized) {
	const { provider, create } = providerOver(config)
	for await (const _ of provider.chatStream({
		model,
		messages: [{ role: 'user', content: 'hi' }],
		...extra,
	} as ChatCompletionParams)) {
		// drained
	}
	return create.mock.calls[0]?.[0] as Record<string, unknown>
}

const SAMPLING = ['temperature', 'top_p', 'frequency_penalty', 'presence_penalty']

describe('output ceiling and sampling follow the model', () => {
	it.each([
		'gpt-5',
		'gpt-5-mini',
		'gpt-5.1',
		'gpt-5.4-nano',
		'gpt-5.5',
		'gpt-5.6-sol',
		'gpt-5-pro',
		'gpt-5-codex',
		'gpt-5.1-codex',
		'gpt-5.2-pro',
		'gpt-5-search-api',
		'gpt-5-2025-08-07',
		'ft:gpt-5-mini:acme::abc123',
		'ft:o4-mini:acme::abc123',
		'o1',
		'o3-mini',
		'o4-mini',
	])('%s gets max_completion_tokens and no sampling fields', async (model) => {
		const body = await wireFor(model, {})
		expect(body.max_completion_tokens).toBe(64)
		expect(body).not.toHaveProperty('max_tokens')
		for (const key of SAMPLING) expect(body).not.toHaveProperty(key)
	})

	it.each([
		'gpt-4o',
		'gpt-4.1-mini',
		'gpt-5-chat-latest',
		'gpt-5.1-chat-latest',
		'ft:gpt-4o:acme::abc123',
	])('%s keeps max_tokens and the sampling fields', async (model) => {
		const body = await wireFor(model, {})
		expect(body.max_tokens).toBe(64)
		expect(body).not.toHaveProperty('max_completion_tokens')
		expect(body).toMatchObject({
			temperature: 0.2,
			top_p: 0.9,
			frequency_penalty: 0.1,
			presence_penalty: 0.1,
		})
	})

	it('keeps the sampling fields on GPT-6 Astra but sends the new ceiling', async () => {
		const body = await wireFor('gpt-6-astra', {})
		expect(body.max_completion_tokens).toBe(64)
		expect(body).not.toHaveProperty('max_tokens')
		expect(body.temperature).toBe(0.2)
	})

	it('leaves both keys unset when the caller sized nothing', async () => {
		const body = await wireFor('gpt-5-mini', {}, {})
		expect(body.max_completion_tokens).toBeUndefined()
		expect(body.max_tokens).toBeUndefined()
	})

	it('keeps max_tokens and sampling for a reasoning-looking id on a custom base URL', async () => {
		const body = await wireFor('gpt-5-mini', { baseURL: 'https://gateway.example.test/v1' })
		expect(body.max_tokens).toBe(64)
		expect(body).not.toHaveProperty('max_completion_tokens')
		expect(body.temperature).toBe(0.2)
	})

	it('treats the explicit first-party base URL like the default', async () => {
		const body = await wireFor('o3', { baseURL: 'https://api.openai.com/v1' })
		expect(body.max_completion_tokens).toBe(64)
		expect(body).not.toHaveProperty('max_tokens')
	})
})

describe('tools with reasoning on a model that needs the Responses API', () => {
	const tools = [
		{
			type: 'function',
			function: { name: 'f', description: 'd', parameters: { type: 'object', properties: {} } },
		},
	] as unknown as ChatCompletionParams['tools']

	it('refuses up front, saying what to change', async () => {
		await expect(wireFor('gpt-5.6-sol', {}, { tools, effort: 'high' })).rejects.toThrow(
			/Responses API.*effort/s,
		)
		await expect(wireFor('gpt-5.6', {}, { tools })).rejects.toThrow(/Responses API/)
	})

	it('sends the request when effort is none', async () => {
		const body = await wireFor('gpt-5.6', {}, { tools, effort: 'none', maxTokens: 8 })
		expect(body.max_completion_tokens).toBe(8)
	})

	it('does not refuse without tools, for other models, or on a custom base URL', async () => {
		await expect(wireFor('gpt-5.6', {}, { effort: 'high' })).resolves.toBeDefined()
		await expect(wireFor('gpt-5.5', {}, { tools, effort: 'high' })).resolves.toBeDefined()
		await expect(
			wireFor('gpt-5.6', { baseURL: 'https://gateway.example.test/v1' }, { tools, effort: 'high' }),
		).resolves.toBeDefined()
	})
})
