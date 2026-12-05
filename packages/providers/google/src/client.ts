import { randomUUID } from 'node:crypto'
import {
	ProviderRequestError,
	attributionHeaders,
	createStreamRequestTimeout,
	isCallerAbortError,
	isProviderRequestError,
	providerHttpError,
	providerVendorError,
} from '@namzu/sdk'
import type {
	ChatCompletionParams,
	LLMProvider,
	ModelInfo,
	ProviderCapabilities,
	StreamChunk,
	ToolCall,
} from '@namzu/sdk'
import type { GoogleConfig } from './types.js'
import {
	type Part,
	buildRequest,
	effortLevels,
	partDigest,
	routeFor,
	supportsGoogleSearch,
} from './wire.js'
export const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash'
// Standard text/image API reference prices, USD per million; not subscription billing.
const PRICES: Record<string, readonly [number, number]> = {
	'gemini-2.5-flash': [0.3, 2.5],
	'gemini-2.5-pro': [1.25, 10],
}
/**
 * The rates for a model, when the table above holds them.
 *
 * An absent row yields an absent price, NOT a price of zero. Two models are
 * priced here and the listing carries many more, so the `?? 0` this replaces
 * told every consumer that every unpriced Gemini was free — and a `(free)`
 * marker reads both prices being zero as exactly that claim. Absence is the
 * honest answer: gemini's rates are published, this driver just was not given
 * them. See `ModelInfo.inputPrice`.
 */
function priceFor(id: string): Pick<ModelInfo, 'inputPrice' | 'outputPrice'> {
	const row = PRICES[id]
	return row ? { inputPrice: row[0], outputPrice: row[1] } : {}
}
export const GOOGLE_CAPABILITIES: ProviderCapabilities = {
	supportsTools: true,
	supportsStreaming: true,
	supportsFunctionCalling: true,
	supportsVision: true,
	supportsDocuments: true,
	supportsToolResultImages: true,
	supportsToolResultDocuments: true,
	supportsNativeStructuredOutput: true,
	supportsHostedWebSearch: true,
}
const API = 'https://generativelanguage.googleapis.com/v1beta'
const ASSIST = 'https://cloudcode-pa.googleapis.com/v1internal'
interface RequestSignals {
	readonly signal: AbortSignal
	readonly caller?: AbortSignal
}
interface GoogleError {
	code?: number
	details?: Array<{ '@type'?: string; retryDelay?: string } | null>
}
interface ResponseBody {
	error?: GoogleError
	response?: ResponseBody
	candidates?: Array<{
		content?: { parts?: Part[] }
		finishReason?: string
		groundingMetadata?: {
			webSearchQueries?: string[]
			groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>
		}
	}>
	promptFeedback?: { blockReason?: string }
	usageMetadata?: {
		promptTokenCount?: number
		candidatesTokenCount?: number
		thoughtsTokenCount?: number
		totalTokenCount?: number
		cachedContentTokenCount?: number
	}
}

function retryInfoSeconds(error: GoogleError | undefined): string | undefined {
	if (!Array.isArray(error?.details)) return undefined
	for (const detail of error.details) {
		if (detail?.['@type'] !== 'type.googleapis.com/google.rpc.RetryInfo') continue
		const delay = detail.retryDelay
		if (typeof delay !== 'string' || !/^\d+(\.\d{1,9})?s$/.test(delay)) continue
		const seconds = delay.slice(0, -1)
		if (Number.isFinite(Number(seconds) * 1000)) return seconds
	}
	return undefined
}

function httpRetryInfoSeconds(body: string): string | undefined {
	let envelope: ResponseBody | null
	try {
		envelope = JSON.parse(body)
	} catch {
		return undefined
	}
	return retryInfoSeconds(envelope?.error)
}

/** Native GenerateContent transport; credential ownership remains with the host. */
export class GoogleProvider implements LLMProvider {
	readonly id = 'google'
	readonly name = 'Google Gemini'
	readonly capabilities = GOOGLE_CAPABILITIES
	private readonly fetcher: typeof globalThis.fetch
	private readonly projectId?: string
	constructor(private readonly config: GoogleConfig) {
		if (Boolean(config.apiKey) === Boolean(config.getAccessToken))
			throw new Error('Configure exactly one of Gemini apiKey or getAccessToken.')
		if (
			config.timeoutMs !== undefined &&
			(!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0)
		)
			throw new Error('Gemini timeoutMs must be positive.')
		this.fetcher = config.fetch ?? globalThis.fetch
		this.projectId = config.projectId
	}
	supportsHostedWebSearchFor(model: string, mode: 'live' | 'cached') {
		return !this.config.getAccessToken && mode === 'live' && supportsGoogleSearch(model)
	}
	reasoningEffortLevelsFor(model: string) {
		return effortLevels(model)
	}
	private requestSignals(caller?: AbortSignal): RequestSignals {
		const timeout = AbortSignal.timeout(this.config.timeoutMs ?? 120_000)
		return { signal: caller ? AbortSignal.any([caller, timeout]) : timeout, caller }
	}
	private transportError(error: unknown, { signal, caller }: RequestSignals): unknown {
		if (isCallerAbortError(error, caller)) return caller?.reason ?? error
		if (isProviderRequestError(error)) return error
		const reason: unknown = signal.aborted ? signal.reason : error
		if (reason instanceof Error && reason.name === 'TimeoutError')
			return new ProviderRequestError({
				kind: 'network',
				providerId: this.id,
				detail: 'the request timed out',
			})
		return providerVendorError({ providerId: this.id, error })
	}
	private async resolveToken(signals: RequestSignals): Promise<string | undefined> {
		const { signal } = signals
		try {
			return await this.config.getAccessToken?.(signal)
		} catch (error) {
			if (signal.aborted) throw this.transportError(signal.reason, signals)
			if (isProviderRequestError(error)) throw error
			if (error instanceof Error && error.name === 'TimeoutError')
				throw this.transportError(error, signals)
			throw new ProviderRequestError({
				kind: 'auth',
				providerId: this.id,
				detail: providerVendorError({ providerId: this.id, error }).detail,
			})
		}
	}
	private async request(
		url: string,
		signals: RequestSignals,
		body?: unknown,
		accessToken?: string,
	): Promise<Response> {
		const { signal } = signals
		if (signal.aborted) throw this.transportError(signal.reason, signals)
		const headers: Record<string, string> = {
			...attributionHeaders(),
			'Content-Type': 'application/json',
		}
		if (this.config.getAccessToken)
			headers.Authorization = `Bearer ${accessToken ?? (await this.resolveToken(signals))}`
		else headers['x-goog-api-key'] = this.config.apiKey as string
		const serializedBody = body === undefined ? undefined : JSON.stringify(body)
		let res: Response
		try {
			signal.throwIfAborted()
			res = await this.fetcher(url, {
				redirect: 'error',
				method: body === undefined ? 'GET' : 'POST',
				headers,
				body: serializedBody,
				signal,
			})
		} catch (error) {
			throw this.transportError(error, signals)
		}
		if (!res.ok) {
			// The body is read for the provider's own sentence, status and code; the error keeps
			// those scrubbed and drops the rest.
			const body = await res.text().catch(() => '')
			throw providerHttpError({
				providerId: this.id,
				status: res.status,
				body,
				retryAfter: res.headers.get('retry-after') ?? httpRetryInfoSeconds(body),
				shouldRetry: res.headers.get('x-should-retry'),
				requestId: res.headers.get('x-request-id') ?? res.headers.get('x-goog-request-id'),
			})
		}
		return res
	}
	private async project(
		signals: RequestSignals,
		verify = false,
		accessToken?: string,
	): Promise<string> {
		if (this.projectId && !verify) return this.projectId
		const res = await this.request(
			`${ASSIST}:loadCodeAssist`,
			signals,
			{
				cloudaicompanionProject: this.projectId,
				metadata: {
					ideType: 'IDE_UNSPECIFIED',
					platform: 'PLATFORM_UNSPECIFIED',
					pluginType: 'GEMINI',
				},
			},
			accessToken,
		)
		const data = (await res.json()) as {
			currentTier?: unknown
			cloudaicompanionProject?: string | { id?: string }
		}
		const project =
			typeof data.cloudaicompanionProject === 'string'
				? data.cloudaicompanionProject
				: (data.cloudaicompanionProject?.id ?? this.projectId)
		if (!data.currentTier || !project)
			throw new Error(
				'Complete Gemini CLI login and Code Assist setup before using this account in Namzu; automatic onboarding is not performed.',
			)
		return project
	}
	async probeCredential(signal?: AbortSignal): Promise<void> {
		const signals = this.requestSignals(signal)
		if (this.config.getAccessToken) await this.project(signals, true)
		else await this.request(`${API}/models?pageSize=1`, signals).then((r) => r.body?.cancel())
	}
	async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
		signal?.throwIfAborted()
		if (this.config.getAccessToken)
			return Object.keys(PRICES).map((id) => ({
				id,
				name: id,
				...priceFor(id),
				supportsToolUse: true,
				supportsStreaming: true,
				reasoningEffortLevels: effortLevels(id),
			}))
		const models: ModelInfo[] = []
		let pageToken: string | undefined
		const signals = this.requestSignals(signal)
		do {
			const res = await this.request(
				`${API}/models?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
				signals,
			)
			const data = (await res.json()) as {
				models?: Array<{
					name: string
					displayName?: string
					inputTokenLimit?: number
					outputTokenLimit?: number
					supportedGenerationMethods?: string[]
				}>
				nextPageToken?: string
			}
			for (const m of data.models ?? [])
				if (m.supportedGenerationMethods?.includes('generateContent')) {
					const id = m.name.replace(/^models\//, '')
					models.push({
						id,
						name: m.displayName ?? id,
						contextWindow: m.inputTokenLimit,
						maxOutputTokens: m.outputTokenLimit,
						...priceFor(id),
						supportsToolUse: true,
						supportsStreaming: true,
						reasoningEffortLevels: effortLevels(id),
					})
				}
			pageToken = data.nextPageToken
		} while (pageToken)
		return models
	}
	async *chatStream(p: ChatCompletionParams): AsyncIterable<StreamChunk> {
		const scope = this.config.getAccessToken ? 'code-assist' : 'api-key'
		const body = buildRequest(p, scope)
		const timeout = createStreamRequestTimeout(this.config.timeoutMs ?? 120_000, p.signal)
		// Stand-in for the transport classifier once the per-operation signal has been
		// released: the timeout helper rethrows its own TimeoutError, which the
		// classifier maps to a network failure.
		const signals: RequestSignals = {
			signal: p.signal ?? new AbortController().signal,
			caller: p.signal,
		}
		const id = randomUUID()
		let res: Response
		try {
			res = await timeout.run(async (signal) => {
				const oauth = Boolean(this.config.getAccessToken)
				const op: RequestSignals = { signal, caller: p.signal }
				const accessToken = oauth ? await this.resolveToken(op) : undefined
				const url = oauth
					? `${ASSIST}:streamGenerateContent?alt=sse`
					: `${API}/models/${encodeURIComponent(p.model)}:streamGenerateContent?alt=sse`
				const payload = oauth
					? {
							model: p.model,
							project: await this.project(op, false, accessToken),
							user_prompt_id: id,
							request: body,
						}
					: body
				return this.request(url, op, payload, accessToken)
			})
		} catch (error) {
			throw this.transportError(error, signals)
		}
		if (!res.body) throw new Error('Gemini returned an empty streaming body.')
		const reader = res.body.getReader()
		const decoder = new TextDecoder()
		let buffer = ''
		let terminal = false
		let text = ''
		let searched = false
		let searchQuery: string | undefined
		const sources = new Map<string, string>()
		let toolIndex = 0
		let reasoningIndex = 0
		const parts: Part[] = []
		const calls: ToolCall[] = []
		let usage: StreamChunk['usage']
		let finish: StreamChunk['finishReason']
		const parse = (event: string): ResponseBody | undefined => {
			const data = event
				.split('\n')
				.filter((l) => l.startsWith('data:'))
				.map((l) => l.slice(5).trimStart())
				.join('\n')
			if (!data || data === '[DONE]') return undefined
			try {
				return JSON.parse(data)
			} catch {
				throw new ProviderRequestError({
					kind: 'server',
					providerId: this.id,
					detail: 'the response contained invalid streaming JSON',
				})
			}
		}
		try {
			while (true) {
				let next: Awaited<ReturnType<typeof reader.read>>
				try {
					next = await timeout.run(() => reader.read())
				} catch (error) {
					throw this.transportError(error, signals)
				}
				buffer += decoder.decode(next.value, { stream: !next.done })
				buffer = buffer.replace(/\r\n/g, '\n')
				if (buffer.length > 16 * 1024 * 1024) throw new Error('Gemini SSE event exceeds 16 MiB.')
				let boundary = buffer.indexOf('\n\n')
				while (boundary >= 0 || (next.done && buffer.trim())) {
					const event = boundary >= 0 ? buffer.slice(0, boundary) : buffer
					buffer = boundary >= 0 ? buffer.slice(boundary + 2) : ''
					boundary = buffer.indexOf('\n\n')
					const envelope = parse(event)
					if (!envelope) continue
					const chunk = envelope.response ?? envelope
					const error = envelope.error ?? chunk.error
					if (error && typeof error === 'object' && !Array.isArray(error)) {
						const code = error.code
						throw providerHttpError({
							providerId: this.id,
							status: code && Number.isInteger(code) && code >= 400 && code <= 599 ? code : 500,
							body: JSON.stringify({ error }),
							retryAfter: res.headers.get('retry-after') ?? retryInfoSeconds(error),
							requestId: res.headers.get('x-request-id') ?? res.headers.get('x-goog-request-id'),
							shouldRetry: res.headers.get('x-should-retry'),
						})
					}
					if (chunk.promptFeedback?.blockReason) {
						terminal = true
						finish = 'content_filter'
					}
					const candidate = chunk.candidates?.[0]
					if (candidate?.finishReason === 'MALFORMED_FUNCTION_CALL')
						throw new ProviderRequestError({
							kind: 'server',
							providerId: this.id,
							providerCode: 'MALFORMED_FUNCTION_CALL',
							detail: 'the provider generated a malformed function call',
						})
					const grounding = candidate?.groundingMetadata
					if (
						grounding &&
						(grounding.webSearchQueries?.length || grounding.groundingChunks?.length)
					) {
						searchQuery ??= grounding.webSearchQueries?.find((q) => q.trim().length > 0)?.trim()
						if (!searched)
							yield {
								id,
								delta: {
									hostedTool: {
										id: `${id}-search`,
										name: 'web_search',
										status: 'running',
										...(searchQuery ? { query: searchQuery } : {}),
									},
								},
							}
						searched = true
						for (const source of grounding.groundingChunks ?? []) {
							const url = source.web?.uri
							if (url && /^https?:\/\//.test(url)) sources.set(url, source.web?.title ?? url)
						}
					}
					for (const part of candidate?.content?.parts ?? []) {
						parts.push(part)
						if (part.functionCall) {
							const f = part.functionCall
							const callId = f.id ?? randomUUID()
							const args = JSON.stringify(f.args ?? {})
							calls.push({
								id: callId,
								type: 'function',
								function: { name: f.name, arguments: args },
							})
							yield {
								id,
								delta: {
									toolCalls: [
										{
											index: toolIndex,
											id: callId,
											type: 'function',
											function: { name: f.name, arguments: args },
										},
									],
								},
							}
							yield {
								id,
								delta: { toolCallEnd: { index: toolIndex++, id: callId } },
							}
						} else if (part.thought) {
							yield {
								id,
								delta: {
									reasoning: {
										index: reasoningIndex++,
										type: 'thinking',
										text: part.text ?? '',
										signature: part.thoughtSignature,
										done: true,
									},
								},
							}
						} else if (part.text) {
							text += part.text
							yield { id, delta: { content: part.text } }
						}
					}
					if (candidate?.finishReason) {
						terminal = true
						if (candidate.finishReason === 'MAX_TOKENS') finish = 'length'
						else if (candidate.finishReason === 'STOP')
							finish = calls.length ? 'tool_calls' : 'stop'
						else if (
							[
								'SAFETY',
								'RECITATION',
								'BLOCKLIST',
								'PROHIBITED_CONTENT',
								'SPII',
								'IMAGE_SAFETY',
							].includes(candidate.finishReason)
						)
							finish = 'content_filter'
						else throw new Error(`Gemini generation stopped with ${candidate.finishReason}.`)
					}
					const u = chunk.usageMetadata
					if (u)
						usage = {
							cachedTokens: u.cachedContentTokenCount ?? 0,
							cacheWriteTokens: 0,
							reasoningTokens: u.thoughtsTokenCount,
							promptTokens: u.promptTokenCount ?? 0,
							completionTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
							totalTokens:
								u.totalTokenCount ??
								(u.promptTokenCount ?? 0) +
									(u.candidatesTokenCount ?? 0) +
									(u.thoughtsTokenCount ?? 0),
						}
				}
				if (next.done) break
			}
			// A stream that closes without a finish reason was cut by the connection.
			if (!terminal)
				throw new ProviderRequestError({
					kind: 'network',
					providerId: 'google',
					detail: 'the connection closed before the response finished',
				})
			if (searched)
				yield {
					id,
					delta: {
						hostedTool: {
							id: `${id}-search`,
							name: 'web_search',
							status: 'completed',
							...(searchQuery ? { query: searchQuery } : {}),
							results: sources.size,
						},
					},
				}
			const missing = [...sources.keys()].filter((url) => !text.includes(url))
			if (missing.length) {
				const appendix = `\n\nSources:\n${missing.map((url) => `- ${url}`).join('\n')}`
				text += appendix
				parts.push({ text: appendix })
				// The driver's text, not the model's.
				yield { id, delta: { content: appendix, contentOrigin: 'driver' } }
			}

			yield {
				id,
				delta: {},
				finishReason: finish,
				// A blocked prompt or a safety stop; the API names no model to try instead.
				...(finish === 'content_filter' ? { refusal: {} } : {}),
				usage,
				replayState: {
					kind: 'namzu-google',
					version: 1,
					scope,
					digest: partDigest(parts),
					route: routeFor(p),
					parts,
					text,
					calls,
				},
			}
		} finally {
			await reader.cancel().catch(() => {})
			reader.releaseLock()
		}
	}
}
