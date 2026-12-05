import {
	InMemorySessionLog,
	ProviderRequestError,
	classifyProviderError,
	createAssistantMessage,
	createToolMessage,
	createUserMessage,
	generateSessionId,
	runAgent,
} from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'
import { GoogleProvider } from './client.js'
import { buildRequest } from './wire.js'
const model = 'gemini-2.5-flash'
function response(events: unknown[]) {
	return new Response(events.map((x) => `data: ${JSON.stringify(x)}\r\n\r\n`).join(''), {
		headers: { 'content-type': 'text/event-stream' },
	})
}
async function collect(provider: GoogleProvider, messages = [createUserMessage('hi')]) {
	const chunks = []
	for await (const c of provider.chatStream({ model, messages })) chunks.push(c)
	return chunks
}
describe('native Gemini transport', () => {
	it.each(['stream', 'credential probe'] as const)(
		'treats resolver failures during %s as non-retryable auth errors',
		async (operation) => {
			const detail = 'Sign-in has expired. Refresh it in the owning CLI.'
			const secret = 'abcdef0123456789ABCDEF'
			const fetch = vi.fn<typeof globalThis.fetch>()
			const getAccessToken = vi
				.fn()
				.mockRejectedValue(new Error(`${detail} Authorization: Bearer ${secret}`))
			const provider = new GoogleProvider({ getAccessToken, fetch })
			const result = operation === 'stream' ? collect(provider) : provider.probeCredential()
			const error = await result.catch((cause: unknown) => cause)
			expect(error).toMatchObject({
				kind: 'auth',
				providerId: 'google',
				detail: expect.stringContaining(detail),
				message: expect.stringContaining(detail),
			})
			expect(JSON.stringify(error)).not.toContain(secret)
			expect(classifyProviderError(error).retryable).toBe(false)
			expect(getAccessToken).toHaveBeenCalledTimes(1)
			expect(fetch).not.toHaveBeenCalled()
		},
	)

	it('lists the bundled OAuth models without resolving credentials', async () => {
		const getAccessToken = vi.fn()
		const fetch = vi.fn<typeof globalThis.fetch>()
		const provider = new GoogleProvider({ getAccessToken, fetch })
		expect(await provider.listModels()).toContainEqual(expect.objectContaining({ id: model }))
		expect(getAccessToken).not.toHaveBeenCalled()
		expect(fetch).not.toHaveBeenCalled()
	})

	it('preserves a classified resolver error', async () => {
		const error = new ProviderRequestError({ kind: 'throttle', providerId: 'google' })
		const provider = new GoogleProvider({ getAccessToken: vi.fn().mockRejectedValue(error) })
		await expect(collect(provider)).rejects.toBe(error)
	})

	it('preserves caller cancellation during token resolution', async () => {
		const caller = new AbortController()
		const reason = new Error('stop')
		const fetch = vi.fn<typeof globalThis.fetch>()
		const provider = new GoogleProvider({
			fetch,
			getAccessToken: async (signal) => {
				caller.abort(reason)
				signal?.throwIfAborted()
				throw new Error('Expected cancellation')
			},
		})
		const stream = provider.chatStream({ model, messages: [], signal: caller.signal })
		await expect(stream[Symbol.asyncIterator]().next()).rejects.toBe(reason)
		expect(fetch).not.toHaveBeenCalled()
	})

	it('classifies a deadline during token resolution as a timeout', async () => {
		vi.useFakeTimers()
		try {
			const fetch = vi.fn<typeof globalThis.fetch>()
			const provider = new GoogleProvider({
				fetch,
				timeoutMs: 20,
				getAccessToken: (signal) =>
					new Promise((_resolve, reject) => {
						signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
					}),
			})
			const outcome = expect(collect(provider)).rejects.toMatchObject({
				kind: 'network',
				detail: 'the request timed out',
			})
			await vi.advanceTimersByTimeAsync(20)
			await outcome
			expect(fetch).not.toHaveBeenCalled()
		} finally {
			vi.useRealTimers()
		}
	})

	it('discovers existing Code Assist account and sends native envelope without API key', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				Response.json({
					currentTier: { id: 'free-tier' },
					cloudaicompanionProject: 'managed-project',
				}),
			)
			.mockResolvedValueOnce(
				response([
					{
						response: {
							candidates: [
								{
									content: { parts: [{ text: 'hello' }] },
									finishReason: 'STOP',
								},
							],
						},
					},
				]),
			)
		const getAccessToken = vi.fn().mockResolvedValue('token')
		const chunks = await collect(new GoogleProvider({ getAccessToken, fetch }))
		expect(chunks[0]?.delta.content).toBe('hello')
		expect(fetch.mock.calls[0]?.[0]).toContain(':loadCodeAssist')
		const init = fetch.mock.calls[1]?.[1]
		expect(JSON.parse(String(init?.body))).toMatchObject({
			project: 'managed-project',
			model,
			request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
		})
		expect(init?.headers).toMatchObject({ Authorization: 'Bearer token' })
		expect(init?.signal).toBeInstanceOf(AbortSignal)
	})
	it('does not onboard uninitialized accounts', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValue(Response.json({ allowedTiers: [{ id: 'paid' }] }))
		await expect(
			collect(new GoogleProvider({ getAccessToken: async () => 'token', fetch })),
		).rejects.toThrow('automatic onboarding')
		expect(fetch).toHaveBeenCalledTimes(1)
	})
	it('replays signed native parts only on the original unmodified route', async () => {
		const signed = {
			functionCall: { name: 'read', args: { path: 'a' } },
			thoughtSignature: 'signature',
		}
		const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
			response([
				{
					candidates: [
						{
							content: {
								parts: [{ thought: true, text: 'summary' }, { text: 'checking' }, signed],
							},
							finishReason: 'STOP',
						},
					],
					usageMetadata: {
						promptTokenCount: 5,
						candidatesTokenCount: 3,
						thoughtsTokenCount: 2,
						totalTokenCount: 10,
					},
				},
			]),
		)
		const chunks = await collect(new GoogleProvider({ apiKey: 'key', fetch }))
		const last = chunks.at(-1)
		expect(last?.usage?.completionTokens).toBe(5)
		expect(last?.finishReason).toBe('tool_calls')
		const callChunk = chunks.find((c) => c.delta.toolCalls)?.delta.toolCalls?.[0]
		const call = {
			id: callChunk?.id as string,
			type: 'function' as const,
			function: { name: 'read', arguments: '{"path":"a"}' },
		}
		const source = {
			type: 'model' as const,
			providerId: 'google',
			model,
			chainIndex: 0,
			replayState: last?.replayState,
		}
		const assistant = createAssistantMessage('checking', [call], undefined, undefined, source)
		const request = buildRequest({
			model,
			messages: [createUserMessage('hi'), assistant, createToolMessage('ok', call.id)],
		}) as { contents: Array<{ parts: unknown[] }> }
		expect(request.contents[1]?.parts).toContainEqual(signed)
		expect(request.contents[2]?.parts[0]).toEqual({
			functionResponse: { name: 'read', response: { output: 'ok' } },
		})
		assistant.content = 'edited'
		expect(JSON.stringify(buildRequest({ model, messages: [assistant] }))).not.toContain(
			'signature',
		)
		assistant.content = 'checking'
		expect(
			JSON.stringify(
				buildRequest({
					model,
					providerRoute: { providerId: 'google', model, chainIndex: 1 },
					messages: [assistant],
				}),
			),
		).not.toContain('signature')
	})
	it('rejects premature EOF and redacts HTTP response bodies', async () => {
		await expect(
			collect(
				new GoogleProvider({
					apiKey: 'key',
					fetch: async () =>
						response([{ candidates: [{ content: { parts: [{ text: 'partial' }] } }] }]),
				}),
			),
		).rejects.toMatchObject({ kind: 'network', providerId: 'google' })
		await expect(
			collect(
				new GoogleProvider({
					apiKey: 'key',
					fetch: async () => new Response('secret-account', { status: 401 }),
				}),
			),
		).rejects.toMatchObject({
			status: 401,
		})
	})
	it('keeps the status, type and request ID Google sent with a refusal', async () => {
		const failure = (await collect(
			new GoogleProvider({
				apiKey: 'key',
				fetch: async () =>
					new Response(
						JSON.stringify({
							error: { code: 403, message: 'Denied for this project', status: 'PERMISSION_DENIED' },
						}),
						{ status: 403, headers: { 'x-goog-request-id': 'goog_req_1' } },
					),
			}),
		).catch((err: unknown) => err as { detail?: string })) as { detail?: string }
		expect(JSON.parse(failure.detail ?? '')).toEqual({
			error: { message: 'Denied for this project', type: 'PERMISSION_DENIED' },
			request_id: 'goog_req_1',
		})
	})
	it('cancels before obtaining credentials or fetching', async () => {
		const controller = new AbortController()
		controller.abort()
		const fetch = vi.fn()
		const provider = new GoogleProvider({ apiKey: 'key', fetch })
		await expect(
			(async () => {
				for await (const _ of provider.chatStream({
					model,
					messages: [],
					signal: controller.signal,
				})) {
				}
			})(),
		).rejects.toThrow()
		expect(fetch).not.toHaveBeenCalled()
	})
	it('maps native JSON schema and rejects unimplemented controls before transport', () => {
		expect(
			buildRequest({
				model,
				messages: [],
				responseFormat: {
					type: 'json_schema',
					json_schema: { name: 'answer', schema: { type: 'object' } },
				},
			}),
		).toMatchObject({
			generationConfig: {
				responseMimeType: 'application/json',
				responseJsonSchema: { type: 'object' },
			},
		})
		expect(() => buildRequest({ model, messages: [], effort: 'low' })).toThrow(
			'does not publish effort',
		)
		expect(() => buildRequest({ model, messages: [], parallelToolCalls: false })).toThrow(
			'parallelToolCalls',
		)
	})
	it('preserves retry hints and rejects malformed model termination', async () => {
		await expect(
			collect(
				new GoogleProvider({
					apiKey: 'key',
					fetch: async () => new Response('', { status: 429, headers: { 'retry-after': '7' } }),
				}),
			),
		).rejects.toMatchObject({ status: 429, retryAfterMs: 7000 })
		await expect(
			collect(
				new GoogleProvider({
					apiKey: 'key',
					fetch: async () =>
						response([{ candidates: [{ finishReason: 'MALFORMED_FUNCTION_CALL' }] }]),
				}),
			),
		).rejects.toMatchObject({
			kind: 'server',
			providerCode: 'MALFORMED_FUNCTION_CALL',
		})
	})
	it('reports a quota error after streaming partial content', async () => {
		const provider = new GoogleProvider({
			apiKey: 'key',
			fetch: async () =>
				response([
					{ candidates: [{ content: { parts: [{ text: 'partial' }] } }] },
					{ error: { code: 429, message: 'quota exceeded', status: 'RESOURCE_EXHAUSTED' } },
				]),
		})
		const stream = provider.chatStream({ model, messages: [createUserMessage('hi')] })
		const iterator = stream[Symbol.asyncIterator]()
		await expect(iterator.next()).resolves.toMatchObject({
			done: false,
			value: { delta: { content: 'partial' } },
		})
		await expect(iterator.next()).rejects.toMatchObject({
			kind: 'throttle',
			status: 429,
			detail: expect.stringContaining('quota exceeded'),
		})
	})
	it.each([
		{ delay: '17s', header: null, expected: 17000 },
		{ delay: '0.125s', header: null, expected: 125 },
		{ delay: '17s', header: '7', expected: 7000 },
		{ delay: '-17s', header: null, expected: undefined },
	])(
		'handles RetryInfo delay $delay with Retry-After $header',
		async ({ delay, header, expected }) => {
			const provider = new GoogleProvider({
				apiKey: 'key',
				fetch: async () =>
					Response.json(
						{
							error: {
								code: 429,
								message: 'quota exceeded',
								status: 'RESOURCE_EXHAUSTED',
								details: [
									{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay },
								],
							},
						},
						{ status: 429, headers: header === null ? {} : { 'retry-after': header } },
					),
			})
			await expect(collect(provider)).rejects.toMatchObject({
				kind: 'throttle',
				status: 429,
				retryAfterMs: expected,
			})
		},
	)
	it('classifies a refused connection and pauses the agent turn', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockRejectedValue(new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } }))
		const provider = Object.assign(new GoogleProvider({ apiKey: 'key', fetch }), {
			retryDefaults: { maxRetries: 0 },
		})
		const sessionId = generateSessionId()
		const { turn } = await runAgent({
			provider,
			model,
			prompt: 'hi',
			sessionId,
			sessionLog: new InMemorySessionLog({ sessionId }),
		})
		expect(turn.stopReason).toBe('paused')
		expect(turn.lastProviderError).toMatchObject({ kind: 'network', providerId: 'google' })
	})

	it('classifies a reset after receiving response headers', async () => {
		const stream = new ReadableStream({
			pull(controller) {
				controller.error(new TypeError('terminated'))
			},
		})
		const provider = new GoogleProvider({ apiKey: 'key', fetch: async () => new Response(stream) })
		await expect(collect(provider)).rejects.toMatchObject({
			name: 'ProviderRequestError',
			kind: 'network',
			providerId: 'google',
		})
	})

	it.each(['timeout', 'caller abort'] as const)(
		'handles %s during a pending read',
		async (mode) => {
			const caller = new AbortController()
			// The stream timeout is a timer inside the driver: the read stays pending
			// until the driver's own timeout aborts the request signal.
			const reason =
				mode === 'timeout' ? new DOMException('expired', 'TimeoutError') : new Error('stop')
			const provider = new GoogleProvider({
				apiKey: 'key',
				timeoutMs: 20,
				fetch: async (_url, init) => {
					const signal = init?.signal as AbortSignal
					return new Response(
						new ReadableStream(
							{
								pull(controller) {
									signal.addEventListener('abort', () => controller.error(signal.reason), {
										once: true,
									})
									if (mode !== 'timeout') caller.abort(reason)
								},
							},
							{ highWaterMark: 0 },
						),
					)
				},
			})
			const result = provider.chatStream({ model, messages: [], signal: caller.signal })
			const next = result[Symbol.asyncIterator]().next()
			if (mode === 'timeout') {
				await expect(next).rejects.toMatchObject({
					name: 'ProviderRequestError',
					kind: 'network',
					detail: expect.stringMatching(/timed out/),
				})
			} else {
				await expect(next).rejects.toBe(reason)
			}
		},
	)

	it('reports malformed stream JSON without retaining its contents', async () => {
		const provider = new GoogleProvider({
			apiKey: 'key',
			fetch: async () => new Response('data: {"x": SECRETFRAG\n\n'),
		})
		const error = await collect(provider).catch((error: unknown) => error)
		expect(error).toBeInstanceOf(ProviderRequestError)
		expect(error).toMatchObject({
			kind: 'server',
			detail: 'the response contained invalid streaming JSON',
		})
		expect(String(error)).not.toContain('SECRETFRAG')
		expect(error).not.toHaveProperty('cause')
	})

	it('handles CRLF SSE boundaries split across bytes', async () => {
		const bytes = new TextEncoder().encode(
			'data: {"candidates":[{"content":{"parts":[{"text":"İyi"}]},"finishReason":"STOP"}]}\r\n\r\n',
		)
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
				controller.close()
			},
		})
		const chunks = await collect(
			new GoogleProvider({ apiKey: 'key', fetch: async () => new Response(stream) }),
		)
		expect(chunks[0]?.delta.content).toBe('İyi')
	})
	it('accepts kernel automatic caching but probes even with a configured project', async () => {
		expect(() =>
			buildRequest({ model, messages: [], cacheControl: { type: 'auto' } }),
		).not.toThrow()
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValue(new Response('', { status: 401 }))
		await expect(
			new GoogleProvider({
				projectId: 'known',
				getAccessToken: async () => 'bad',
				fetch,
			}).probeCredential(),
		).rejects.toMatchObject({ status: 401 })
		expect(fetch).toHaveBeenCalledTimes(1)
	})
	it('discovers a fresh project for each OAuth generation using one token snapshot', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValueOnce(
				Response.json({ currentTier: { id: 'free' }, cloudaicompanionProject: 'one' }),
			)
			.mockResolvedValueOnce(response([{ response: { candidates: [{ finishReason: 'STOP' }] } }]))
			.mockResolvedValueOnce(
				Response.json({ currentTier: { id: 'free' }, cloudaicompanionProject: 'two' }),
			)
			.mockResolvedValueOnce(response([{ response: { candidates: [{ finishReason: 'STOP' }] } }]))
		const getAccessToken = vi.fn().mockResolvedValueOnce('first').mockResolvedValueOnce('second')
		const provider = new GoogleProvider({ fetch, getAccessToken })
		await collect(provider)
		await collect(provider)
		expect(getAccessToken).toHaveBeenCalledTimes(2)
		expect(JSON.parse(String(fetch.mock.calls[3]?.[1]?.body)).project).toBe('two')
		expect(fetch.mock.calls[2]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer second' })
		expect(fetch.mock.calls[3]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer second' })
	})
	it('echoes a native function ID rather than replacing it with a runtime ID', async () => {
		const native = {
			functionCall: { id: 'google-call', name: 'read', args: {} },
			thoughtSignature: 'signed',
		}
		const provider = new GoogleProvider({
			apiKey: 'key',
			fetch: async () =>
				response([{ candidates: [{ content: { parts: [native] }, finishReason: 'STOP' }] }]),
		})
		const chunks = await collect(provider)
		const call = {
			id: 'google-call',
			type: 'function' as const,
			function: { name: 'read', arguments: '{}' },
		}
		const assistant = createAssistantMessage(null, [call], undefined, undefined, {
			type: 'model',
			providerId: 'google',
			model,
			chainIndex: 0,
			replayState: chunks.at(-1)?.replayState,
		})
		const request = buildRequest({
			model,
			messages: [assistant, createToolMessage('ok', call.id)],
			enforceToolInputSchema: ['read'],
		}) as { contents: Array<{ parts: unknown[] }> }
		expect(request.contents[1]?.parts[0]).toEqual({
			functionResponse: { id: 'google-call', name: 'read', response: { output: 'ok' } },
		})
	})
})

describe('a stream that closes before it says it is over', () => {
	it('is not an error once a finish reason arrived', async () => {
		const fetch = vi
			.fn<typeof globalThis.fetch>()
			.mockResolvedValue(
				response([
					{ candidates: [{ content: { parts: [{ text: 'Done' }] }, finishReason: 'STOP' }] },
				]),
			)
		const chunks = await collect(new GoogleProvider({ apiKey: 'key', fetch }))
		expect(chunks.at(-1)?.finishReason).toBe('stop')
	})
})

it.each([
	['gemini-3.1-pro-preview', ['low', 'medium', 'high']],
	['gemini-3.5-flash', ['minimal', 'low', 'medium', 'high']],
	['gemini-3.5-flash-lite', ['minimal', 'low', 'medium', 'high']],
	['gemini-3.6-flash', ['minimal', 'low', 'medium', 'high']],
	['gemini-3.7-flash', ['low', 'medium', 'high']],
	['gemini-3.8-flash', ['low', 'medium', 'high']],
])('advertises the thinking levels for %s', (model, levels) => {
	expect(new GoogleProvider({ apiKey: 'key' }).reasoningEffortLevelsFor(model)).toEqual(levels)
	for (const effort of ['minimal', 'low', 'medium', 'high'] as const) {
		const request = () => buildRequest({ model, effort, messages: [createUserMessage('hi')] })
		if (levels.includes(effort)) {
			expect(request()).toMatchObject({
				generationConfig: { thinkingConfig: { thinkingLevel: effort.toUpperCase() } },
			})
		} else {
			expect(request).toThrow('does not publish effort')
		}
	}
})
