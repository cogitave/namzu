import type { ChatCompletionParams } from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'

import { OpenAIProvider } from '../client.js'
import type { OpenAIConfig } from '../types.js'

/**
 * On OpenAI's own endpoint every chat model takes `max_completion_tokens`, and
 * only the gpt-3.5/gpt-4 families still take the sampling fields; a compatible
 * endpoint keeps `max_tokens` and the classic fields.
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
		'gpt-5.5',
		'gpt-5-codex',
		'gpt-5.1-codex',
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

	it.each(['gpt-4o', 'gpt-4.1-mini', 'ft:gpt-4o:acme::abc123', 'chatgpt-4o-latest'])(
		'%s takes max_completion_tokens and keeps the sampling fields the caller set',
		async (model) => {
			const body = await wireFor(model, {})
			expect(body.max_completion_tokens).toBe(64)
			expect(body).not.toHaveProperty('max_tokens')
			expect(body).toMatchObject({
				temperature: 0.2,
				top_p: 0.9,
				frequency_penalty: 0.1,
				presence_penalty: 0.1,
			})
		},
	)

	it.each(['gpt-5-chat-latest', 'gpt-5.1-chat-latest'])(
		'%s takes max_completion_tokens and no sampling fields',
		async (model) => {
			const body = await wireFor(model, {})
			expect(body.max_completion_tokens).toBe(64)
			expect(body).not.toHaveProperty('max_tokens')
			for (const key of SAMPLING) expect(body).not.toHaveProperty(key)
		},
	)

	it.each(['gpt-5.1', 'gpt-5.2', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.4-nano'])(
		'%s keeps the sampling fields while reasoning is off, and drops them with an effort',
		async (model) => {
			const off = await wireFor(model, {})
			expect(off).toMatchObject({ temperature: 0.2, top_p: 0.9, max_completion_tokens: 64 })
			const none = await wireFor(model, {}, { ...sized, effort: 'none' })
			expect(none).toMatchObject({ temperature: 0.2 })
			const on = await wireFor(model, {}, { ...sized, effort: 'low' })
			expect(on.reasoning_effort).toBe('low')
			for (const key of SAMPLING) expect(on).not.toHaveProperty(key)
		},
	)

	it.each(['gpt-4o', 'chatgpt-4o-latest', 'ft:gpt-4o:acme::abc123'])(
		'%s gets no reasoning_effort',
		async (model) => {
			const body = await wireFor(model, {}, { effort: 'low' })
			expect(body).not.toHaveProperty('reasoning_effort')
		},
	)

	it('does not send reasoning_effort to a model that refuses it', async () => {
		const body = await wireFor('gpt-4o', {}, { effort: 'low' })
		expect(body).not.toHaveProperty('reasoning_effort')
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
