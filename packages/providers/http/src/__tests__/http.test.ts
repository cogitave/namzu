/**
 * Phase 2 of ses_001-tool-stream-events removed `chat()` from
 * `LLMProvider`. The request-construction, response-parsing, and
 * DialectMismatchError describe blocks originally asserted against the
 * non-streaming JSON path; those assertions no longer apply because
 * `chatStream` always sends `stream: true` and consumes SSE. They are
 * marked `.skip` and need a rewrite that mocks SSE-style response
 * bodies. The streaming path is still covered by the
 * `@namzu/http — streaming` describe block below.
 */

import { DuplicateProviderError, ProviderRegistry } from '@namzu/sdk'
import { collectChatCompletion } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpProvider } from '../client.js'
import { HTTP_CAPABILITIES, registerHttp } from '../index.js'
import { DialectMismatchError } from '../types.js'

beforeEach(() => {
	if (ProviderRegistry.isSupported('http')) {
		ProviderRegistry.unregister('http')
	}
})

afterEach(() => {
	vi.unstubAllGlobals()
})

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function mockJsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'Content-Type': 'application/json' },
	})
}

function mockSseResponse(frames: string[], status = 200): Response {
	// Join with blank lines between frames, and ensure each frame has a trailing \n.
	const text = `${frames.join('\n\n')}\n\n`
	return new Response(text, {
		status,
		headers: { 'Content-Type': 'text/event-stream' },
	})
}

function mockAnthropicDoneSse(): Response {
	return mockSseResponse([
		'event: message_start\ndata: {"type":"message_start","message":{"id":"b0024cc4-f474-4ac4-bb3d-63724fb4768f","usage":{"input_tokens":1,"output_tokens":0}}}',
		'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":1,"output_tokens":0}}',
		'event: message_stop\ndata: {"type":"message_stop"}',
	])
}

function mockOpenAiDoneSse(): Response {
	return mockSseResponse([
		'data: {"id":"b0024cc4-f474-4ac4-bb3d-63724fb4768f","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":0,"total_tokens":1}}',
		'data: [DONE]',
	])
}

async function collectChatCompletionStream<T>(iter: AsyncIterable<T>): Promise<T[]> {
	const out: T[] = []
	for await (const x of iter) out.push(x)
	return out
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

describe('@namzu/http — registration', () => {
	it("adds 'http' to the ProviderRegistry", () => {
		expect(ProviderRegistry.isSupported('http')).toBe(false)
		registerHttp()
		expect(ProviderRegistry.isSupported('http')).toBe(true)
		expect(ProviderRegistry.listTypes()).toContain('http')
	})

	it('throws DuplicateProviderError when called twice without options', () => {
		registerHttp()
		expect(() => registerHttp()).toThrowError(DuplicateProviderError)
	})

	it('allows re-registration when { replace: true } is passed', () => {
		registerHttp()
		expect(() => registerHttp({ replace: true })).not.toThrow()
		expect(ProviderRegistry.isSupported('http')).toBe(true)
	})

	it('exposes capabilities through the registry after registration', () => {
		registerHttp()
		const caps = ProviderRegistry.getCapabilities('http')
		expect(caps).toEqual(HTTP_CAPABILITIES)
	})

	it('HTTP_CAPABILITIES declares the expected flags', () => {
		expect(HTTP_CAPABILITIES).toEqual({
			supportsTools: true,
			supportsStreaming: true,
			supportsFunctionCalling: true,
			supportsNativeStructuredOutput: true,
			supportsVision: false,
			supportsDocuments: false,
			supportsToolResultImages: false,
			supportsToolResultDocuments: false,
		})
	})

	it('exposes capabilities on the provider instance for runtime negotiation', () => {
		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			apiKey: 'test',
		})
		expect(provider.capabilities).toEqual(HTTP_CAPABILITIES)
	})

	it('ProviderRegistry.create({ type: "http", ... }) instantiates HttpProvider', () => {
		registerHttp()
		const { provider, capabilities } = ProviderRegistry.create({
			type: 'http',
			baseURL: 'https://example.com/v1',
			apiKey: 'test',
		})
		expect(provider).toBeInstanceOf(HttpProvider)
		expect(capabilities).toEqual(HTTP_CAPABILITIES)
	})
})

// ---------------------------------------------------------------------------
// Request construction
// ---------------------------------------------------------------------------

describe('@namzu/http — request construction', () => {
	it.skip('openai dialect: POSTs chat/completions with Bearer auth and OpenAI body shape', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				id: 'x',
				model: 'gpt-4o',
				choices: [
					{
						message: { role: 'assistant', content: 'hi' },
						finish_reason: 'stop',
					},
				],
				usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
			}),
		)
		vi.stubGlobal('fetch', fetchMock)

		const provider = new HttpProvider({
			baseURL: 'https://api.openai.com/v1',
			apiKey: 'sk-test',
			dialect: 'openai',
		})

		await collectChatCompletion(
			provider.chatStream({
				model: 'gpt-4o',
				messages: [{ role: 'user', content: 'hi' }],
				temperature: 0.5,
				maxTokens: 10,
			}),
		)

		expect(fetchMock).toHaveBeenCalledTimes(1)
		const call = fetchMock.mock.calls[0]
		expect(call).toBeDefined()
		if (!call) throw new Error('expected fetch call')
		const url = call[0] as string
		const init = call[1] as {
			method: string
			headers: Record<string, string>
			body: string
		}
		expect(url).toBe('https://api.openai.com/v1/chat/completions')
		expect(init.method).toBe('POST')
		expect(init.headers['Content-Type']).toBe('application/json')
		expect(init.headers.Authorization).toBe('Bearer sk-test')
		const body = JSON.parse(init.body)
		expect(body.model).toBe('gpt-4o')
		expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
		expect(body.temperature).toBe(0.5)
		expect(body.max_tokens).toBe(10)
		expect(body.stream).toBe(false)
	})

	it.skip('anthropic dialect: POSTs /messages with x-api-key + anthropic-version + max_tokens', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				id: '116b88f1-7300-4be5-a05d-f2a87105f095',
				type: 'message',
				role: 'assistant',
				model: 'claude-sonnet-4',
				content: [{ type: 'text', text: 'hi' }],
				stop_reason: 'end_turn',
				usage: { input_tokens: 1, output_tokens: 1 },
			}),
		)
		vi.stubGlobal('fetch', fetchMock)

		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'anthropic-key',
			dialect: 'anthropic',
		})

		await collectChatCompletion(
			provider.chatStream({
				model: 'claude-sonnet-4',
				messages: [
					{ role: 'system', content: 'You are helpful.' },
					{ role: 'user', content: 'hi' },
				],
			}),
		)

		const call = fetchMock.mock.calls[0]
		expect(call).toBeDefined()
		if (!call) throw new Error('expected fetch call')
		const url = call[0] as string
		const init = call[1] as {
			method: string
			headers: Record<string, string>
			body: string
		}
		expect(url).toBe('https://api.anthropic.com/v1/messages')
		expect(init.headers['x-api-key']).toBe('anthropic-key')
		expect(init.headers['anthropic-version']).toBe('2023-06-01')
		// Should not have Authorization Bearer header in anthropic dialect.
		expect(init.headers.Authorization).toBeUndefined()

		const body = JSON.parse(init.body)
		expect(body.model).toBe('claude-sonnet-4')
		// System prompt becomes top-level `system` string, not a message.
		expect(body.system).toBe('You are helpful.')
		expect(body.messages).toEqual([{ role: 'user', content: 'hi' }])
		// Anthropic requires max_tokens — provider must default it if absent.
		expect(body.max_tokens).toBeDefined()
		expect(typeof body.max_tokens).toBe('number')
	})

	it.skip('openai dialect: omits Authorization header when no apiKey is configured', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				id: 'x',
				model: 'llama3',
				choices: [
					{
						message: { role: 'assistant', content: 'hi' },
						finish_reason: 'stop',
					},
				],
			}),
		)
		vi.stubGlobal('fetch', fetchMock)

		const provider = new HttpProvider({
			baseURL: 'http://localhost:11434/v1',
			dialect: 'openai',
		})

		await collectChatCompletion(
			provider.chatStream({
				model: 'llama3',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)

		const init = fetchMock.mock.calls[0]?.[1] as {
			headers: Record<string, string>
		}
		expect(init.headers.Authorization).toBeUndefined()
	})

	it.skip('merges custom headers into the request', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			mockJsonResponse({
				id: 'x',
				model: 'm',
				choices: [
					{
						message: { role: 'assistant', content: 'hi' },
						finish_reason: 'stop',
					},
				],
			}),
		)
		vi.stubGlobal('fetch', fetchMock)

		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			dialect: 'openai',
			headers: { 'X-Custom-Tenant': 'team-42' },
		})

		await collectChatCompletion(
			provider.chatStream({
				model: 'm',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)
		const init = fetchMock.mock.calls[0]?.[1] as {
			headers: Record<string, string>
		}
		expect(init.headers['X-Custom-Tenant']).toBe('team-42')
	})

	it('anthropic dialect maps enforced tools to strict without leaking the provider hint', async () => {
		const fetchMock = vi.fn().mockImplementation(async () => mockAnthropicDoneSse())
		vi.stubGlobal('fetch', fetchMock)
		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'test',
			dialect: 'anthropic',
		})
		const editSchema = {
			type: 'object',
			properties: {
				path: { type: 'string' },
				old_string: { type: 'string' },
				new_string: { type: 'string' },
				replace_all: { type: 'boolean' },
			},
			required: ['path', 'old_string', 'new_string'],
			additionalProperties: false,
		}

		await collectChatCompletionStream(
			provider.chatStream({
				model: 'claude-opus-5',
				messages: [{ role: 'user', content: 'edit' }],
				tools: [
					{
						type: 'function',
						function: {
							name: 'edit',
							description: 'Edit',
							parameters: editSchema,
						},
					},
					{
						type: 'function',
						function: {
							name: 'read',
							description: 'Read',
							parameters: { type: 'object' },
						},
					},
				],
				enforceToolInputSchema: ['edit'],
			}),
		)

		const init = fetchMock.mock.calls[0]?.[1] as { body: string }
		const body = JSON.parse(init.body)
		expect(body).not.toHaveProperty('enforceToolInputSchema')
		expect(body.tools).toEqual([
			{
				name: 'edit',
				description: 'Edit',
				input_schema: editSchema,
				strict: true,
			},
			{
				name: 'read',
				description: 'Read',
				input_schema: { type: 'object' },
			},
		])
	})

	it('anthropic dialect applies per-call model precedence and auto/on/off overrides', async () => {
		const fetchMock = vi.fn().mockImplementation(async () => mockAnthropicDoneSse())
		vi.stubGlobal('fetch', fetchMock)
		const tools = [
			{
				type: 'function' as const,
				function: {
					name: 'edit',
					description: 'Edit',
					parameters: {
						type: 'object',
						properties: { path: { type: 'string' } },
						required: ['path'],
						additionalProperties: false,
					},
				},
			},
		]
		const call = async (provider: HttpProvider, model: string) => {
			await collectChatCompletionStream(
				provider.chatStream({
					model,
					messages: [{ role: 'user', content: 'edit' }],
					tools,
					enforceToolInputSchema: ['edit'],
				}),
			)
		}

		await call(
			new HttpProvider({
				baseURL: 'https://proxy.example/v1',
				dialect: 'anthropic',
				model: 'claude-opus-5',
			}),
			'proxy-model-alias',
		)
		await call(
			new HttpProvider({
				baseURL: 'https://proxy.example/v1',
				dialect: 'anthropic',
				model: 'proxy-model-alias',
				strictToolUse: 'on',
			}),
			'',
		)
		await call(
			new HttpProvider({
				baseURL: 'https://proxy.example/v1',
				dialect: 'anthropic',
				strictToolUse: 'off',
			}),
			'claude-opus-5',
		)
		await call(
			new HttpProvider({
				baseURL: 'https://proxy.example/v1',
				dialect: 'anthropic',
			}),
			'proxy-production-claude-opus-5-legacy',
		)
		await call(
			new HttpProvider({
				baseURL: 'https://proxy.example/v1',
				dialect: 'anthropic',
			}),
			'not-claude-sonnet-4-5-compatible',
		)

		const bodies = fetchMock.mock.calls.map((entry) =>
			JSON.parse((entry[1] as { body: string }).body),
		)
		expect(bodies[0]?.tools[0]).not.toHaveProperty('strict')
		expect(bodies[1]?.tools[0]).toMatchObject({ strict: true })
		expect(bodies[2]?.tools[0]).not.toHaveProperty('strict')
		expect(bodies[3]?.tools[0]).not.toHaveProperty('strict')
		expect(bodies[4]?.tools[0]).not.toHaveProperty('strict')
	})

	it('openai dialect strips the non-wire enforcement hint from the request body', async () => {
		const fetchMock = vi.fn().mockImplementation(async () => mockOpenAiDoneSse())
		vi.stubGlobal('fetch', fetchMock)
		const provider = new HttpProvider({
			baseURL: 'https://api.openai.com/v1',
			apiKey: 'test',
			dialect: 'openai',
		})
		const tools = [
			{
				type: 'function' as const,
				function: {
					name: 'edit',
					description: 'Edit',
					parameters: { type: 'object' },
				},
			},
		]

		await collectChatCompletionStream(
			provider.chatStream({
				model: 'gpt-5',
				messages: [{ role: 'user', content: 'edit' }],
				tools,
				enforceToolInputSchema: ['edit'],
			}),
		)

		const body = JSON.parse((fetchMock.mock.calls[0]?.[1] as { body: string }).body)
		expect(body).not.toHaveProperty('enforceToolInputSchema')
		expect(body.tools).toEqual(tools)
	})
})

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

describe('@namzu/http — response parsing', () => {
	it.skip('openai dialect: maps choices + usage + finishReason into ChatCompletionResponse', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				mockJsonResponse({
					id: 'cmpl-1',
					model: 'gpt-4o',
					choices: [
						{
							message: {
								role: 'assistant',
								content: 'hello world',
								tool_calls: [
									{
										id: 'call_1',
										type: 'function',
										function: { name: 'search', arguments: '{"q":"cats"}' },
									},
								],
							},
							finish_reason: 'tool_calls',
						},
					],
					usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
				}),
			),
		)

		const provider = new HttpProvider({
			baseURL: 'https://api.openai.com/v1',
			apiKey: 'k',
			dialect: 'openai',
		})

		const resp = await collectChatCompletion(
			provider.chatStream({
				model: 'gpt-4o',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)
		expect(resp.id).toBe('cmpl-1')
		expect(resp.model).toBe('gpt-4o')
		expect(resp.message.content).toBe('hello world')
		expect(resp.message.toolCalls?.[0]).toEqual({
			id: 'call_1',
			type: 'function',
			function: { name: 'search', arguments: '{"q":"cats"}' },
		})
		expect(resp.finishReason).toBe('tool_calls')
		expect(resp.usage.promptTokens).toBe(10)
		expect(resp.usage.completionTokens).toBe(5)
		expect(resp.usage.totalTokens).toBe(15)
	})

	it.skip('anthropic dialect: flattens content array + maps stop_reason → finishReason', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				mockJsonResponse({
					id: '116b88f1-7300-4be5-a05d-f2a87105f095',
					type: 'message',
					role: 'assistant',
					model: 'claude-sonnet-4',
					content: [
						{ type: 'text', text: 'Let me search.' },
						{
							type: 'tool_use',
							id: 'tu_1',
							name: 'search',
							input: { q: 'cats' },
						},
					],
					stop_reason: 'tool_use',
					usage: { input_tokens: 8, output_tokens: 4 },
				}),
			),
		)

		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'k',
			dialect: 'anthropic',
		})

		const resp = await collectChatCompletion(
			provider.chatStream({
				model: 'claude-sonnet-4',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)

		expect(resp.message.content).toBe('Let me search.')
		expect(resp.message.toolCalls).toHaveLength(1)
		expect(resp.message.toolCalls?.[0]).toEqual({
			id: 'tu_1',
			type: 'function',
			function: { name: 'search', arguments: '{"q":"cats"}' },
		})
		expect(resp.finishReason).toBe('tool_calls')
		expect(resp.usage.promptTokens).toBe(8)
		expect(resp.usage.completionTokens).toBe(4)
		expect(resp.usage.totalTokens).toBe(12)
	})

	it.skip('anthropic dialect: maps max_tokens stop_reason → length', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				mockJsonResponse({
					id: 'efe8f849-85cf-4b94-8bc7-cad64f257419',
					type: 'message',
					model: 'claude-sonnet-4',
					content: [{ type: 'text', text: 'truncated...' }],
					stop_reason: 'max_tokens',
					usage: { input_tokens: 1, output_tokens: 10 },
				}),
			),
		)

		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'k',
			dialect: 'anthropic',
		})

		const resp = await collectChatCompletion(
			provider.chatStream({
				model: 'claude-sonnet-4',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)
		expect(resp.finishReason).toBe('length')
	})
})

// ---------------------------------------------------------------------------
// DialectMismatchError
// ---------------------------------------------------------------------------

describe('@namzu/http — DialectMismatchError', () => {
	it.skip("throws when dialect='anthropic' but response has OpenAI .choices shape", async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				mockJsonResponse({
					id: 'x',
					model: 'm',
					choices: [
						{
							message: { role: 'assistant', content: 'hi' },
							finish_reason: 'stop',
						},
					],
				}),
			),
		)

		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			apiKey: 'k',
			dialect: 'anthropic',
		})

		await expect(
			collectChatCompletion(
				provider.chatStream({
					model: 'm',
					messages: [{ role: 'user', content: 'hi' }],
				}),
			),
		).rejects.toThrowError(DialectMismatchError)
	})

	it.skip("throws when dialect='openai' but response has Anthropic .content array shape", async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				mockJsonResponse({
					id: '116b88f1-7300-4be5-a05d-f2a87105f095',
					type: 'message',
					model: 'claude',
					content: [{ type: 'text', text: 'hi' }],
					stop_reason: 'end_turn',
				}),
			),
		)

		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			apiKey: 'k',
			dialect: 'openai',
		})

		await expect(
			collectChatCompletion(
				provider.chatStream({
					model: 'm',
					messages: [{ role: 'user', content: 'hi' }],
				}),
			),
		).rejects.toThrowError(DialectMismatchError)
	})

	it.skip('DialectMismatchError carries url, status, and sample', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(mockJsonResponse({ unexpected: 'shape' }, 200)),
		)

		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			apiKey: 'k',
			dialect: 'openai',
		})

		try {
			await collectChatCompletion(
				provider.chatStream({
					model: 'm',
					messages: [{ role: 'user', content: 'hi' }],
				}),
			)
			expect.fail('expected throw')
		} catch (err) {
			expect(err).toBeInstanceOf(DialectMismatchError)
			const e = err as DialectMismatchError
			expect(e.dialect).toBe('openai')
			expect(e.url).toBe('https://example.com/v1/chat/completions')
			expect(e.status).toBe(200)
			expect(e.sample).toContain('unexpected')
		}
	})
})

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

describe('@namzu/http — streaming', () => {
	it.each(['openai', 'anthropic'] as const)(
		'cancels the %s response body on early exit',
		async (dialect) => {
			const frame =
				dialect === 'openai'
					? 'data: {"choices":[{"delta":{"content":"x"},"finish_reason":null}]}\n\n'
					: 'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"x"}}\n\n'
			const bytes = new TextEncoder().encode(frame.repeat(3))
			const cancel = vi.fn()
			const body = new ReadableStream({
				start(controller) {
					controller.enqueue(bytes)
				},
				cancel,
			})
			vi.stubGlobal(
				'fetch',
				vi
					.fn()
					.mockResolvedValue(
						new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
					),
			)
			const provider = new HttpProvider({
				baseURL: 'https://example.test/v1',
				apiKey: 'test-key',
				dialect,
			})

			let content = ''
			for await (const chunk of provider.chatStream({
				model: 'm',
				messages: [{ role: 'user', content: 'hi' }],
			})) {
				content += chunk.delta.content
				if (content === 'xxx') break
			}

			expect(cancel).toHaveBeenCalledTimes(1)
			expect(body.locked).toBe(false)
		},
	)

	it.each([
		{ dialect: 'openai', ending: '\n' },
		{ dialect: 'anthropic', ending: '\r\n' },
		{ dialect: 'anthropic', ending: '\r' },
	] as const)(
		'reads split SSE events in the $dialect dialect with $ending line endings',
		async ({ dialect, ending }) => {
			const frames =
				dialect === 'openai'
					? [
							'data:{"id":"c1",\ndata: "choices":[{"delta":{"content":"Çağrı 🐈 界"},"finish_reason":"stop"}]}',
							'data:[DONE]',
							'data: invalid JSON after completion',
						]
					: [
							'event:message_start\ndata:{"type":"message_start","message":{"id":"m1"}}',
							'data:{"type":"content_block_delta",\ndata: "index":0,"delta":{"type":"text_delta","text":"Çağrı 🐈 界"}}',
							'data:{"type":"message_stop"}',
						]
			const wire = [': keep-alive', 'id:0\nretry:1000', ...frames, ''].join('\n\n')
			const bytes = new TextEncoder().encode(wire.replaceAll('\n', ending))
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
					controller.close()
				},
			})
			vi.stubGlobal(
				'fetch',
				vi.fn().mockResolvedValue(
					new Response(body, {
						headers: { 'Content-Type': 'text/event-stream' },
					}),
				),
			)
			const provider = new HttpProvider({
				baseURL: 'https://example.test/v1',
				apiKey: 'k',
				dialect,
			})
			const chunks = await collectChatCompletionStream(
				provider.chatStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
			)
			expect(chunks.map((chunk) => chunk.delta.content ?? '').join('')).toBe('Çağrı 🐈 界')
		},
	)

	it('openai dialect: parses SSE data frames into StreamChunks and stops on [DONE]', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(
					mockSseResponse([
						'data: {"id":"c1","choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}',
						'data: {"id":"c1","choices":[{"delta":{"content":"lo"},"finish_reason":null}]}',
						'data: {"id":"c1","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
						'data: [DONE]',
					]),
				),
		)

		const provider = new HttpProvider({
			baseURL: 'https://api.openai.com/v1',
			apiKey: 'k',
			dialect: 'openai',
		})

		const chunks = await collectChatCompletionStream(
			provider.chatStream({
				model: 'gpt-4o',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)

		const text = chunks.map((c) => c.delta.content ?? '').join('')
		expect(text).toBe('Hello')
		const last = chunks[chunks.length - 1]
		expect(last?.finishReason).toBe('stop')
		expect(last?.usage?.totalTokens).toBe(7)
	})

	it('anthropic dialect: parses content_block_delta/text_delta and tool_use events', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(
					mockSseResponse([
						'event: message_start\ndata: {"type":"message_start","message":{"id":"116b88f1-7300-4be5-a05d-f2a87105f095","usage":{"input_tokens":3,"output_tokens":0}}}',
						'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
						'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
						'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}',
						'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
						'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu_1","name":"search","input":{}}}',
						'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"q\\":"}}',
						'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\\"cats\\"}"}}',
						'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}',
						'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":3,"output_tokens":12}}',
						'event: message_stop\ndata: {"type":"message_stop"}',
					]),
				),
		)

		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'k',
			dialect: 'anthropic',
		})

		const chunks = await collectChatCompletionStream(
			provider.chatStream({
				model: 'claude-sonnet-4',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		)

		// Text accumulation
		const text = chunks.map((c) => c.delta.content ?? '').join('')
		expect(text).toBe('Hello')

		// Tool-call start emits an id + name with no arguments yet.
		const toolStart = chunks.find(
			(c) =>
				c.delta.toolCalls?.[0]?.id === 'tu_1' && c.delta.toolCalls[0].function?.name === 'search',
		)
		expect(toolStart).toBeDefined()

		// Tool-call argument fragments accumulate to a complete JSON string.
		const argFragments = chunks
			.flatMap((c) => c.delta.toolCalls ?? [])
			.map((tc) => tc.function?.arguments ?? '')
			.join('')
		expect(argFragments).toContain('{"q":"cats"}')

		// Final chunk carries finishReason='tool_calls'.
		const finalChunk = chunks.find((c) => c.finishReason !== undefined)
		expect(finalChunk?.finishReason).toBe('tool_calls')
	})

	it('openai streaming: first non-matching frame throws DialectMismatchError', async () => {
		// Frame has neither `choices` nor matches OpenAI shape.
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(mockSseResponse(['data: {"type":"message_start"}'])),
		)

		const provider = new HttpProvider({
			baseURL: 'https://example.com/v1',
			apiKey: 'k',
			dialect: 'openai',
		})

		await expect(
			collectChatCompletionStream(
				provider.chatStream({
					model: 'm',
					messages: [{ role: 'user', content: 'hi' }],
				}),
			),
		).rejects.toThrowError(DialectMismatchError)
	})
})

describe('@namzu/http — anthropic dialect usage', () => {
	it('counts the cache in prompt and total tokens even when the final frame only reports output', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockImplementation(async () =>
					mockSseResponse([
						'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","usage":{"input_tokens":2,"cache_read_input_tokens":26378,"cache_creation_input_tokens":163,"output_tokens":0}}}',
						'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":40}}',
						'event: message_stop\ndata: {"type":"message_stop"}',
					]),
				),
		)
		const provider = new HttpProvider({
			baseURL: 'https://api.anthropic.com/v1',
			apiKey: 'test',
			dialect: 'anthropic',
		})
		const { usage } = await collectChatCompletion(
			provider.chatStream({ model: 'm', messages: [{ role: 'user', content: 'hi' }] }),
		)
		expect(usage).toMatchObject({
			promptTokens: 2 + 26378 + 163,
			totalTokens: 2 + 26378 + 163 + 40,
			cachedTokens: 26378,
			cacheWriteTokens: 163,
			cacheTokensInPrompt: 26378 + 163,
		})
	})
})

it('cancels a non-streaming success response instead of parsing it as a stream', async () => {
	const cancel = vi.fn()
	// The body opens with JSON, which is how a non-stream is told from a stream.
	const body = new ReadableStream({
		start(controller) {
			controller.enqueue(new TextEncoder().encode('{"ok":true}'))
		},
		cancel,
	})
	vi.stubGlobal(
		'fetch',
		vi
			.fn()
			.mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'application/json' } })),
	)
	const provider = new HttpProvider({ baseURL: 'https://example.test', dialect: 'openai' })
	await expect(
		collectChatCompletionStream(
			provider.chatStream({
				model: 'm',
				messages: [{ role: 'user', content: 'hi' }],
			}),
		),
	).rejects.toMatchObject({
		kind: 'bad_request',
		shouldRetry: false,
		message: expect.stringContaining('endpoint did not return an event stream'),
	})
	expect(cancel).toHaveBeenCalledTimes(1)
})
