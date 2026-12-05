import type { ChatCompletionParams } from '@namzu/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
	OpenAIProvider,
	openAIModelNeedsResponses,
	resetLearnedResponsesModels,
} from '../client.js'

/**
 * On OpenAI's own endpoint, models that cannot take function tools on Chat
 * Completions are served through the Responses API with the same key.
 */

const tools = [
	{
		type: 'function',
		function: { name: 'f', description: 'd', parameters: { type: 'object', properties: {} } },
	},
] as unknown as ChatCompletionParams['tools']

const responseStream = () =>
	(async function* () {
		yield {
			type: 'response.completed',
			response: { id: 'resp_1', output: [], usage: { input_tokens: 1, output_tokens: 1 } },
		}
	})()

const chatStream = () =>
	(async function* () {
		yield {
			id: 'c1',
			choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
			usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
		}
	})()

function rig(config: { baseURL?: string } = {}) {
	const provider = new OpenAIProvider({ apiKey: 'test-key', ...config })
	const chat = vi.fn(async (_body: Record<string, unknown>) => chatStream())
	const responses = vi.fn(async (_body: Record<string, unknown>) => responseStream())
	;(provider as unknown as { client: unknown }).client = { chat: { completions: { create: chat } } }
	const route = (provider as unknown as { responsesRoute(): { client: unknown } }).responsesRoute()
	route.client = { responses: { create: responses } }
	return { provider, chat, responses, route }
}

async function run(provider: OpenAIProvider, params: Partial<ChatCompletionParams>) {
	for await (const _ of provider.chatStream({
		messages: [{ role: 'user', content: 'hi' }],
		...params,
	} as ChatCompletionParams)) {
		// drained
	}
}

beforeEach(() => resetLearnedResponsesModels())

describe('which models go through Responses', () => {
	const none = {} as ChatCompletionParams
	const withTools = { tools } as ChatCompletionParams
	const withEffort = { tools, effort: 'high' } as ChatCompletionParams

	it.each([
		'gpt-5.6-sol',
		'gpt-5.6',
		'gpt-6-sol',
		'gpt-6-astra',
		'gpt-6-luna',
		'gpt-6.1-terra',
		'gpt-6.2-sol',
		'gpt-6.2-sol-healthcare',
		'gpt-5-pro',
		'gpt-5.2-pro',
		'gpt-live-1',
		'gpt-live-1.1',
		'gpt-live-transcribe',
	])('%s always does', (model) => {
		expect(openAIModelNeedsResponses(model, none)).toBe(true)
	})

	it.each(['gpt-5.4-mini', 'gpt-5.5'])('%s does only with tools and an effort', (model) => {
		expect(openAIModelNeedsResponses(model, none)).toBe(false)
		expect(openAIModelNeedsResponses(model, withTools)).toBe(false)
		expect(openAIModelNeedsResponses(model, withEffort)).toBe(true)
	})

	it.each(['gpt-4o', 'gpt-4.1', 'gpt-5', 'gpt-5.2', 'o3', 'gpt-5-chat-latest'])(
		'%s stays on Chat Completions',
		(model) => {
			expect(openAIModelNeedsResponses(model, withEffort)).toBe(false)
		},
	)
})

describe('the Responses request for an API key', () => {
	const namedChoice = { type: 'function', function: { name: 'f' } } as const

	it('flattens a named tool choice on Responses', async () => {
		const { provider, responses } = rig()
		await run(provider, { model: 'gpt-6-sol', tools, toolChoice: namedChoice })
		expect(responses.mock.calls[0]?.[0].tool_choice).toEqual({ type: 'function', name: 'f' })
	})

	it.each(['auto', 'none', 'required'] as const)(
		'passes %s through on Responses',
		async (toolChoice) => {
			const { provider, responses } = rig()
			await run(provider, { model: 'gpt-6-sol', tools, toolChoice })
			expect(responses.mock.calls[0]?.[0].tool_choice).toBe(toolChoice)
		},
	)

	it('rejects stop sequences before sending a Responses request', async () => {
		const { provider, chat, responses } = rig()
		await expect(run(provider, { model: 'gpt-6-sol', stop: ['END'] })).rejects.toMatchObject({
			kind: 'bad_request',
			providerId: 'openai',
			message: expect.stringContaining('Omit `stop`'),
		})
		expect(chat).not.toHaveBeenCalled()
		expect(responses).not.toHaveBeenCalled()
	})

	it('keeps the nested tool choice and stop sequences on Chat Completions', async () => {
		const { provider, chat, responses } = rig()
		await run(provider, { model: 'gpt-4.1', tools, toolChoice: namedChoice, stop: ['END'] })
		expect(chat.mock.calls[0]?.[0]).toMatchObject({ tool_choice: namedChoice, stop: ['END'] })
		expect(responses).not.toHaveBeenCalled()
	})

	it('goes to /v1/responses with tools, effort and the output ceiling, and never to chat', async () => {
		const { provider, chat, responses } = rig()
		await run(provider, {
			model: 'gpt-6-sol',
			tools,
			effort: 'high',
			maxTokens: 99,
			temperature: 0.5,
			topP: 0.9,
		})
		expect(chat).not.toHaveBeenCalled()
		expect(responses).toHaveBeenCalledTimes(1)
		const body = responses.mock.calls[0]?.[0] as Record<string, unknown>
		expect(body).toMatchObject({
			model: 'gpt-6-sol',
			stream: true,
			max_output_tokens: 99,
			reasoning: { effort: 'high' },
		})
		expect(body.tools).toEqual([expect.objectContaining({ type: 'function', name: 'f' })])
		for (const key of ['temperature', 'top_p', 'max_tokens', 'max_completion_tokens']) {
			expect(body).not.toHaveProperty(key)
		}
	})

	it('uses the public base URL and plain bearer, with no account routing', () => {
		const { route } = rig()
		const client = new (
			route.constructor as new (
				c: unknown,
			) => { client: Record<string, unknown> }
		)({
			responsesApi: true,
			apiKey: 'k',
		}).client as {
			baseURL: string
			apiKey: string
			_options: { defaultHeaders?: Record<string, string> }
		}
		expect(client.baseURL).toBe('https://api.openai.com/v1')
		expect(client.apiKey).toBe('k')
		const headers = Object.keys(client._options.defaultHeaders ?? {}).map((h) => h.toLowerCase())
		expect(headers.join(',')).not.toMatch(/account|originator|session/)
	})

	it('routes gpt-5.5 through Responses only when it has tools and an effort', async () => {
		const first = rig()
		await run(first.provider, { model: 'gpt-5.5', tools })
		expect(first.chat).toHaveBeenCalledTimes(1)
		expect(first.responses).not.toHaveBeenCalled()
		const second = rig()
		await run(second.provider, { model: 'gpt-5.5', tools, effort: 'low' })
		expect(second.chat).not.toHaveBeenCalled()
		expect(second.responses).toHaveBeenCalledTimes(1)
	})

	it('does not accept an effort the model does not publish, even on this route', async () => {
		const { provider, responses } = rig()
		await expect(run(provider, { model: 'gpt-5.6-sol', tools, effort: 'minimal' })).rejects.toThrow(
			/not supported by model/,
		)
		expect(responses).not.toHaveBeenCalled()
	})

	it('keeps a compatible host on Chat Completions with its own fields', async () => {
		const { provider, chat, responses } = rig({ baseURL: 'https://gateway.example.test/v1' })
		await run(provider, { model: 'gpt-6-sol', tools, effort: 'high', maxTokens: 7 })
		expect(responses).not.toHaveBeenCalled()
		expect(chat.mock.calls[0]?.[0]).toMatchObject({ max_tokens: 7 })
	})
})

describe('a model Chat Completions refuses for tools with reasoning', () => {
	it('switches to Responses for the process and resends once', async () => {
		const { provider, chat, responses } = rig()
		const refusal = Object.assign(
			new Error(
				'400 Function tools with reasoning_effort are not supported for gpt-5.9 in /v1/chat/completions.',
			),
			{ status: 400 },
		)
		chat.mockRejectedValueOnce(refusal)
		await run(provider, { model: 'gpt-5.9', tools, effort: 'low' })
		expect(chat).toHaveBeenCalledTimes(1)
		expect(responses).toHaveBeenCalledTimes(1)
		// The next request for that model does not try Chat Completions again.
		await run(provider, { model: 'gpt-5.9', tools, effort: 'low' })
		expect(chat).toHaveBeenCalledTimes(1)
		expect(responses).toHaveBeenCalledTimes(2)
	})

	it('does not switch for another 400', async () => {
		const { provider, chat, responses } = rig()
		chat.mockRejectedValueOnce(Object.assign(new Error('400 bad things'), { status: 400 }))
		await expect(run(provider, { model: 'gpt-5.9', tools })).rejects.toBeDefined()
		expect(responses).not.toHaveBeenCalled()
	})
})

describe('a model Chat Completions answers with a 404 naming Responses', () => {
	it.each([
		'This model is only supported in v1/responses and not in v1/chat/completions.',
		'This is not a chat model and thus not supported in the v1/chat/completions endpoint. Did you mean to use v1/completions?',
		'This model is not supported in the v1/chat/completions endpoint. Use the v1/responses endpoint instead.',
	])('learns it from "%s" and resends once through Responses', async (message) => {
		const { provider, chat, responses } = rig()
		chat.mockRejectedValueOnce(Object.assign(new Error(`404 ${message}`), { status: 404 }))
		await run(provider, { model: 'gpt-5.9-codex', tools })
		expect(chat).toHaveBeenCalledTimes(1)
		expect(responses).toHaveBeenCalledTimes(1)
		await run(provider, { model: 'gpt-5.9-codex', tools })
		expect(chat).toHaveBeenCalledTimes(1)
		expect(responses).toHaveBeenCalledTimes(2)
	})

	it('does not switch for an unrelated 404', async () => {
		const { provider, chat, responses } = rig()
		chat.mockRejectedValueOnce(
			Object.assign(new Error('404 The model `gpt-9` does not exist'), { status: 404 }),
		)
		await expect(run(provider, { model: 'gpt-9', tools })).rejects.toBeDefined()
		expect(chat).toHaveBeenCalledTimes(1)
		expect(responses).not.toHaveBeenCalled()
	})
})

describe('the stream the API-key Responses route hands the SDK', () => {
	const events = [
		{ type: 'response.created', response: { id: 'resp_9' } },
		{
			type: 'response.output_item.added',
			output_index: 0,
			item: { type: 'reasoning', id: 'rs_1', summary: [] },
		},
		{
			type: 'response.reasoning_summary_text.delta',
			output_index: 0,
			item_id: 'rs_1',
			delta: 'thinking',
		},
		{ type: 'response.reasoning_summary_text.done', output_index: 0, item_id: 'rs_1' },
		{
			type: 'response.output_item.done',
			output_index: 0,
			item: { type: 'reasoning', id: 'rs_1', summary: [] },
		},
		{
			type: 'response.output_item.added',
			output_index: 1,
			item: { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'f', arguments: '' },
		},
		{
			type: 'response.function_call_arguments.delta',
			output_index: 1,
			item_id: 'fc_1',
			delta: '{"a":1}',
		},
		{
			type: 'response.output_item.done',
			output_index: 1,
			item: {
				type: 'function_call',
				id: 'fc_1',
				call_id: 'call_1',
				name: 'f',
				arguments: '{"a":1}',
			},
		},
		{ type: 'response.output_text.delta', output_index: 2, item_id: 'msg_1', delta: 'done' },
		{
			type: 'response.completed',
			response: {
				id: 'resp_9',
				output: [
					{ type: 'reasoning', id: 'rs_1', summary: [] },
					{ type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'f', arguments: '{"a":1}' },
				],
				usage: {
					input_tokens: 100,
					output_tokens: 20,
					total_tokens: 120,
					input_tokens_details: { cached_tokens: 64 },
				},
			},
		},
	]

	async function collect(evts: unknown[]) {
		const { provider, responses } = rig()
		responses.mockImplementationOnce(
			async () =>
				(async function* () {
					for (const e of evts) yield e
				})() as unknown as ReturnType<typeof responseStream>,
		)
		const chunks: Record<string, any>[] = []
		for await (const c of provider.chatStream({
			model: 'gpt-6.1-terra',
			messages: [{ role: 'user', content: 'hi' }],
			tools,
		} as ChatCompletionParams)) {
			chunks.push(c as Record<string, any>)
		}
		return chunks
	}

	it('maps text, reasoning, a function call and usage with cached tokens', async () => {
		const chunks = await collect(events)
		expect(chunks.some((c) => c.delta?.content === 'done')).toBe(true)
		const reasoning = chunks.filter((c) => c.delta?.reasoning)
		expect(reasoning.map((c) => c.delta.reasoning.text ?? 'end')).toEqual(['thinking', 'end'])
		const calls = chunks.flatMap((c) => c.delta?.toolCalls ?? [])
		expect(calls[0]).toMatchObject({ id: 'call_1', type: 'function', function: { name: 'f' } })
		expect(calls.map((c) => c.function?.arguments ?? '').join('')).toBe('{"a":1}')
		expect(chunks.some((c) => c.delta?.toolCallEnd?.id === 'call_1')).toBe(true)
		const last = chunks[chunks.length - 1] as Record<string, any>
		expect(last.finishReason).toBe('tool_calls')
		expect(last.usage).toMatchObject({
			promptTokens: 100,
			completionTokens: 20,
			totalTokens: 120,
			cachedTokens: 64,
		})
	})

	it('ends a text-only response with stop', async () => {
		const chunks = await collect([
			{ type: 'response.created', response: { id: 'r' } },
			{ type: 'response.output_text.delta', output_index: 0, item_id: 'm', delta: 'hi' },
			{
				type: 'response.completed',
				response: {
					id: 'r',
					output: [
						{
							type: 'message',
							id: 'm',
							content: [{ type: 'output_text', text: 'hi', annotations: [] }],
						},
					],
					usage: { input_tokens: 1, output_tokens: 1 },
				},
			},
		])
		expect(chunks[chunks.length - 1]?.finishReason).toBe('stop')
	})

	it('turns an error event into a provider error', async () => {
		await expect(
			collect([
				{ type: 'response.created', response: { id: 'r' } },
				{ type: 'error', message: 'x' },
			]),
		).rejects.toMatchObject({ kind: 'server' })
	})

	it('reports a length cut from an incomplete response', async () => {
		const chunks = await collect([
			{
				type: 'response.incomplete',
				response: {
					id: 'r',
					incomplete_details: { reason: 'max_output_tokens' },
					usage: { input_tokens: 1, output_tokens: 5 },
				},
			},
		])
		expect(chunks[chunks.length - 1]?.finishReason).toBe('length')
	})
})
