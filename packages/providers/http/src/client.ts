import type {
	ChatCompletionParams,
	ChatCompletionResponse,
	LLMProvider,
	ModelIdGrammar,
	ModelInfo,
	ProviderCapabilities,
	StreamChunk,
	TokenUsage,
	ToolChoice,
	ToolResultContent,
} from '@namzu/sdk'
import { isModelContentOmission } from '@namzu/sdk'
import {
	ProviderRequestError,
	assertStrictSchema,
	assertThinkingUnsupported,
	createStreamRequestTimeout,
	isCallerAbortError,
	isProviderRequestError,
	modelVersionAtLeast,
	providerHttpError,
	providerVendorError,
	toSchemaDialect,
	toolResultToText,
} from '@namzu/sdk'
import { attributionHeaders } from '@namzu/sdk'
import { createParser } from 'eventsource-parser'
import { eventStreamResponse } from './event-stream-check.js'
import { DialectMismatchError, type HttpConfig, type HttpDialect } from './types.js'

const DEFAULT_TIMEOUT_MS = 60_000

// --------------------------------------------------------------------------------------
// Usage parsing
// --------------------------------------------------------------------------------------

interface OpenAIUsage {
	prompt_tokens: number
	completion_tokens: number
	total_tokens: number
	prompt_tokens_details?: { cached_tokens?: number }
	cache_read_input_tokens?: number
	cache_creation_input_tokens?: number
}

interface AnthropicUsage {
	input_tokens: number
	output_tokens: number
	cache_read_input_tokens?: number
	cache_creation_input_tokens?: number
}

function emptyUsage(): TokenUsage {
	return {
		promptTokens: 0,
		completionTokens: 0,
		totalTokens: 0,
		cachedTokens: 0,
		cacheWriteTokens: 0,
	}
}

function parseOpenAIUsage(raw?: OpenAIUsage): TokenUsage {
	if (!raw) return emptyUsage()
	return {
		promptTokens: raw.prompt_tokens,
		completionTokens: raw.completion_tokens,
		totalTokens: raw.total_tokens,
		cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? raw.cache_read_input_tokens ?? 0,
		cacheWriteTokens: raw.cache_creation_input_tokens ?? 0,
	}
}

function parseAnthropicUsage(raw?: AnthropicUsage): TokenUsage {
	if (!raw) return emptyUsage()
	const cached = raw.cache_read_input_tokens ?? 0
	const written = raw.cache_creation_input_tokens ?? 0
	const input = (raw.input_tokens ?? 0) + cached + written
	const output = raw.output_tokens ?? 0
	return {
		promptTokens: input,
		completionTokens: output,
		totalTokens: input + output,
		cachedTokens: cached,
		cacheWriteTokens: written,
		cacheTokensInPrompt: cached + written,
	}
}

// --------------------------------------------------------------------------------------
// Shared helpers
// --------------------------------------------------------------------------------------

function formatToolChoice(tc: ToolChoice | undefined): unknown {
	if (tc === undefined) return undefined
	return tc
}

/**
 * The vocabulary this gateway's ids may be spelled in.
 *
 * Declared here rather than imported from the dedicated driver because
 * drivers are siblings and nothing may import across that level. Duplicating
 * five words is the cost of the dependency direction; the MATCHER is shared,
 * which is what mattered — this file's own copy of it read the 8-digit date
 * suffix as the minor version.
 */
const MODEL_ID_GRAMMAR: ModelIdGrammar = {
	product: 'claude',
	families: ['haiku', 'sonnet', 'opus', 'fable', 'mythos'],
	routingPrefix: 'anthropic/',
}

function shouldUseStrictToolInputs(
	model: string,
	mode: HttpConfig['strictToolUse'] = 'auto',
): boolean {
	if (mode === 'on') return true
	if (mode === 'off') return false

	const normalized = model.toLowerCase()
	if (/^(?:anthropic\/)?claude-mythos-preview$/.test(normalized)) return true
	return modelVersionAtLeast(normalized, MODEL_ID_GRAMMAR, 4, 5)
}

function joinUrl(base: string, path: string): string {
	const trimmedBase = base.endsWith('/') ? base.slice(0, -1) : base
	const trimmedPath = path.startsWith('/') ? path : `/${path}`
	return `${trimmedBase}${trimmedPath}`
}

type NamzuFinishReason = ChatCompletionResponse['finishReason']

function mapAnthropicStopReason(reason?: string | null): NamzuFinishReason {
	switch (reason) {
		case 'end_turn':
		case 'stop_sequence':
			return 'stop'
		case 'tool_use':
			return 'tool_calls'
		case 'max_tokens':
		case 'model_context_window_exceeded':
			return 'length'
		case 'refusal':
			return 'content_filter'
		default:
			return 'stop'
	}
}

/**
 * An OpenAI-dialect `finish_reason` as the finish fields of a stream chunk:
 * `finishReason`, and `finishDetail` when a `'length'` finish was the model's
 * context window. Nothing for the `null` every frame but the last carries, or
 * for a value this driver does not know.
 *
 * The value used to be cast straight through, and then was mapped with every
 * unknown value read as `'stop'`: a normal finish. That is the one reading
 * that cannot be right for a response stopped on something other than the
 * model's own choice, and it turned a tool call such a stop cut off into one
 * the model "finished" and got wrong. An unknown value now reports no finish
 * reason, which the runtime treats as a stream that did not say how it ended.
 *
 * - `'error'` fails the stream, as OpenRouter's does: the server says the
 *   model failed while generating, so what arrived is not a response.
 * - The limits some servers name in their own words are `'length'`:
 *   `max_tokens` and `max_output_tokens` the output limit, and
 *   `model_length` (Mistral), `context_length`, `context_length_exceeded`
 *   and `model_context_window_exceeded` the context window.
 * - A stop the model chose, in any server's words, is `'stop'`.
 */
function mapOpenAIFinish(
	reason?: string | null,
): Pick<StreamChunk, 'finishReason' | 'finishDetail' | 'refusal'> {
	switch (reason) {
		case null:
		case undefined:
		case '':
			return {}
		case 'length':
		case 'max_tokens':
		case 'max_output_tokens':
			return { finishReason: 'length' }
		case 'model_length':
		case 'context_length':
		case 'context_length_exceeded':
		case 'model_context_window_exceeded':
			return { finishReason: 'length', finishDetail: 'context_window' }
		case 'tool_calls':
		case 'function_call':
			return { finishReason: 'tool_calls' }
		case 'content_filter':
			return { finishReason: 'content_filter', refusal: {} }
		case 'stop':
		case 'eos':
		case 'eos_token':
		case 'end_turn':
		case 'stop_sequence':
			return { finishReason: 'stop' }
		case 'error':
			throw new ProviderRequestError({
				kind: 'server',
				providerId: 'http',
				detail: 'the upstream model failed while generating',
			})
		default:
			return {}
	}
}

// --------------------------------------------------------------------------------------
// OpenAI dialect — request construction
// --------------------------------------------------------------------------------------

/**
 * The history without assistant entries that have neither text nor a tool call
 * (the model produced only reasoning, or was cut off). Endpoints reject such a
 * message ("content or tool_calls must be set"), and the second dialect used to
 * send it as the literal text "null". No filler is invented. An entry with tool
 * calls is never dropped, so every tool result still follows the call it
 * answers; the stored history is untouched.
 */
function withoutEmptyAssistantTurns(
	messages: ChatCompletionParams['messages'],
): ChatCompletionParams['messages'] {
	return messages.filter(
		(msg) => msg.role !== 'assistant' || Boolean(msg.content) || (msg.toolCalls?.length ?? 0) > 0,
	)
}

function encodedSize(base64: string): string {
	const bytes = Math.floor((base64.length * 3) / 4)
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

type OpenAIPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

const dataUrl = (mediaType: string, data: string): string => `data:${mediaType};base64,${data}`

/**
 * The OpenAI-compatible shape. With `images` true (the endpoint's operator
 * opted this model in), a user message's pictures become `image_url` data-URL
 * parts. A tool message there takes text only, so a tool result's pictures go
 * in one user message right after that turn's tool messages, each introduced
 * by the tool call it came from.
 */
function formatOpenAIMessages(
	messages: ChatCompletionParams['messages'],
	images = false,
): unknown[] {
	const out: unknown[] = []
	let fromTools: OpenAIPart[] = []
	const flushToolImages = () => {
		if (fromTools.length > 0) out.push({ role: 'user', content: fromTools })
		fromTools = []
	}
	for (const msg of withoutEmptyAssistantTurns(messages)) {
		if (msg.role === 'tool') {
			const toolCallId = (msg as { toolCallId?: string }).toolCallId
			let text: string
			if (images && Array.isArray(msg.content)) {
				const lines: string[] = []
				const shown: OpenAIPart[] = []
				for (const block of msg.content) {
					if (block.type === 'image' && !isModelContentOmission(block.modelOmission)) {
						lines.push(
							`[image: ${block.mediaType}, ${encodedSize(block.data)}; shown in the next message]`,
						)
						shown.push({
							type: 'image_url',
							image_url: { url: dataUrl(block.mediaType, block.data) },
						})
					} else lines.push(toolResultToText([block]))
				}
				text = lines.join('\n')
				if (shown.length > 0) {
					fromTools.push({
						type: 'text',
						text: `Image${shown.length > 1 ? 's' : ''} returned by tool call ${toolCallId ?? 'unknown'}:`,
					})
					fromTools.push(...shown)
				}
			} else {
				// Tool messages are text-only on this wire. The raw content was
				// passed straight through, so a result carrying an image put
				// its base64 into the prompt: the model paid for every
				// character, could read none of them, and read a serialized
				// object where a picture should be with nothing saying so.
				text = toolResultToText(msg.content ?? '')
			}
			out.push({ role: 'tool', content: text, tool_call_id: toolCallId })
			continue
		}
		flushToolImages()
		if (msg.role === 'assistant' && 'toolCalls' in msg && msg.toolCalls?.length) {
			out.push({
				role: 'assistant',
				content: msg.content,
				tool_calls: msg.toolCalls.map((tc) => ({
					id: tc.id,
					type: tc.type,
					function: tc.function,
				})),
			})
			continue
		}
		if (images && msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
			const parts: OpenAIPart[] = []
			if (msg.content.length > 0) parts.push({ type: 'text', text: msg.content })
			for (const attachment of msg.attachments) {
				// Only inline images have a wire form here; a document is a
				// placeholder by the runtime, a stored reference is resolved
				// before this point, and a withheld image stays withheld.
				if (attachment.type === 'stored' || attachment.type === 'document') continue
				if (isModelContentOmission(attachment.modelOmission)) continue
				parts.push({
					type: 'image_url',
					image_url: { url: dataUrl(attachment.mediaType, attachment.data) },
				})
			}
			out.push({
				role: 'user',
				content: parts.some((part) => part.type === 'image_url') ? parts : msg.content,
			})
			continue
		}
		out.push({ role: msg.role, content: msg.content })
	}
	flushToolImages()
	return out
}

function buildOpenAIBody(
	params: ChatCompletionParams,
	stream: boolean,
	defaultModel?: string,
	images = false,
): Record<string, unknown> {
	const body: Record<string, unknown> = {
		model: params.model || defaultModel,
		messages: formatOpenAIMessages(params.messages, images),
		stream,
	}

	if (stream) body.stream_options = { include_usage: true }

	if (params.tools && params.tools.length > 0) body.tools = params.tools
	const toolChoice = formatToolChoice(params.toolChoice)
	if (toolChoice !== undefined) body.tool_choice = toolChoice
	if (params.parallelToolCalls !== undefined) body.parallel_tool_calls = params.parallelToolCalls

	if (params.temperature !== undefined) body.temperature = params.temperature
	if (params.maxTokens !== undefined) body.max_tokens = params.maxTokens
	if (params.topP !== undefined) body.top_p = params.topP
	if (params.topK !== undefined) body.top_k = params.topK
	if (params.frequencyPenalty !== undefined) body.frequency_penalty = params.frequencyPenalty
	if (params.presencePenalty !== undefined) body.presence_penalty = params.presencePenalty
	if (params.repetitionPenalty !== undefined) body.repetition_penalty = params.repetitionPenalty
	if (params.stop) body.stop = params.stop

	if (params.responseFormat) body.response_format = params.responseFormat

	return body
}

// --------------------------------------------------------------------------------------
// Anthropic dialect — request construction
// --------------------------------------------------------------------------------------

interface AnthropicContentBlock {
	type: 'text' | 'tool_use' | 'tool_result' | 'image'
	source?: { type: 'base64'; media_type: string; data: string }
	text?: string
	id?: string
	name?: string
	input?: unknown
	tool_use_id?: string
	content?: unknown
}

interface AnthropicMessage {
	role: 'user' | 'assistant'
	content: string | AnthropicContentBlock[]
}

function anthropicImage(mediaType: string, data: string): AnthropicContentBlock {
	return { type: 'image', source: { type: 'base64', media_type: mediaType, data } }
}

function formatAnthropicRequest(
	params: ChatCompletionParams,
	stream: boolean,
	defaultModel?: string,
	strictToolUse: HttpConfig['strictToolUse'] = 'auto',
	images = false,
): Record<string, unknown> {
	const systemParts: string[] = []
	const messages: AnthropicMessage[] = []
	let pendingToolResults: AnthropicContentBlock[] = []
	const model = params.model || defaultModel

	const flushToolResults = () => {
		if (pendingToolResults.length > 0) {
			messages.push({ role: 'user', content: pendingToolResults })
			pendingToolResults = []
		}
	}

	for (const msg of withoutEmptyAssistantTurns(params.messages)) {
		if (msg.role === 'system') {
			if (typeof msg.content === 'string') systemParts.push(msg.content)
			continue
		}

		if (msg.role === 'tool') {
			const toolMsg = msg as {
				toolCallId?: string
				content?: ToolResultContent
			}
			pendingToolResults.push({
				type: 'tool_result',
				tool_use_id: toolMsg.toolCallId ?? 'unknown',
				// Same degrade as the sibling dialect: the named placeholder
				// rather than a JSON dump of the payload. A model opted in to
				// pictures gets the result as blocks, pictures included.
				content:
					images &&
					Array.isArray(toolMsg.content) &&
					toolMsg.content.some((b) => b.type === 'image')
						? toolMsg.content.flatMap((block): AnthropicContentBlock[] =>
								block.type === 'image' && !isModelContentOmission(block.modelOmission)
									? [anthropicImage(block.mediaType, block.data)]
									: [{ type: 'text', text: toolResultToText([block]) }],
							)
						: toolResultToText(toolMsg.content ?? ''),
			})
			continue
		}

		flushToolResults()

		if (msg.role === 'assistant' && 'toolCalls' in msg && msg.toolCalls) {
			const blocks: AnthropicContentBlock[] = []
			if (msg.content && typeof msg.content === 'string') {
				blocks.push({ type: 'text', text: msg.content })
			}
			for (const tc of msg.toolCalls) {
				let parsedInput: unknown = {}
				try {
					parsedInput = JSON.parse(tc.function.arguments || '{}')
				} catch {
					parsedInput = {}
				}
				blocks.push({
					type: 'tool_use',
					id: tc.id,
					name: tc.function.name,
					input: parsedInput,
				})
			}
			messages.push({ role: 'assistant', content: blocks })
			continue
		}

		if (images && msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
			const blocks: AnthropicContentBlock[] = []
			for (const attachment of msg.attachments) {
				if (attachment.type === 'stored' || attachment.type === 'document') continue
				if (isModelContentOmission(attachment.modelOmission)) continue
				blocks.push(anthropicImage(attachment.mediaType, attachment.data))
			}
			if (blocks.length > 0) {
				if (msg.content.length > 0) blocks.push({ type: 'text', text: msg.content })
				messages.push({ role: 'user', content: blocks })
				continue
			}
		}

		const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
		messages.push({
			role: msg.role === 'assistant' ? 'assistant' : 'user',
			content,
		})
	}

	flushToolResults()

	const body: Record<string, unknown> = {
		model,
		messages,
		// Anthropic requires max_tokens. Default to 4096 if the caller didn't set one.
		max_tokens: params.maxTokens ?? 4096,
		stream,
	}

	if (params.responseFormat) {
		if (
			params.responseFormat.type !== 'json_schema' ||
			params.responseFormat.json_schema.strict === false
		) {
			throw new ProviderRequestError({
				providerId: 'http',
				kind: 'bad_request',
				detail: 'Anthropic dialect requires strict JSON Schema output.',
			})
		}
		body.output_config = {
			format: {
				type: 'json_schema',
				schema: params.responseFormat.json_schema.schema,
			},
		}
	}

	if (systemParts.length > 0) body.system = systemParts.join('\n\n')
	if (params.temperature !== undefined) body.temperature = params.temperature
	if (params.topP !== undefined) body.top_p = params.topP
	if (params.topK !== undefined) body.top_k = params.topK
	if (params.stop) body.stop_sequences = params.stop

	// 'none' means the model must not call a tool. Mapping it to the wire's
	// 'auto' said it MAY, so a caller that had forbidden tool use got a
	// request that permitted it. Omitting the tools is the guarantee.
	const toolsForbidden = params.toolChoice === 'none'

	if (params.tools && params.tools.length > 0 && !toolsForbidden) {
		const enforcedNames = new Set(params.enforceToolInputSchema ?? [])
		const strictEnabled = shouldUseStrictToolInputs(model ?? '', strictToolUse)
		body.tools = params.tools.map((t) => {
			const strict = strictEnabled && enforcedNames.has(t.function.name)
			// The registry refuses an unexpressible schema at declaration, which
			// is where the fix belongs. This is the second boundary: a host may
			// build `ChatCompletionParams` by hand and never touch the registry,
			// and a strict flag on a schema the subset cannot express does not
			// degrade one field — the vendor rejects the whole request.
			if (strict) assertStrictSchema(t.function.name, t.function.parameters)
			return {
				name: t.function.name,
				description: t.function.description ?? '',
				// The Anthropic dialect parses draft 2020-12 while the renderer
				// emits draft-07; they disagree about tuples and the wire
				// rejects the whole request over it. Only the OpenAI branch of
				// this file is left alone — that wire has not been measured, and
				// assuming one dialect fits every wire is the mistake being
				// fixed here.
				input_schema: toSchemaDialect(
					(t.function.parameters as Record<string, unknown> | undefined) ?? {
						type: 'object',
					},
					'2020-12',
				),
				...(strict ? { strict: true } : {}),
			}
		})
	}

	if (params.toolChoice !== undefined && !toolsForbidden) {
		const tc = params.toolChoice
		if (tc === 'auto') body.tool_choice = { type: 'auto' }
		else if (tc === 'required') body.tool_choice = { type: 'any' }
		else if (typeof tc === 'object' && tc.type === 'function') {
			body.tool_choice = { type: 'tool', name: tc.function.name }
		}
	}

	return body
}

// --------------------------------------------------------------------------------------
// HttpProvider
// --------------------------------------------------------------------------------------

/**
 * What this DRIVER does by default, not what the remote endpoint could do:
 * tools pass through to the request body, and pictures are NOT sent, because
 * a generic endpoint cannot say which of its models read them and a text-only
 * server usually refuses a request with an image part. An operator who knows
 * sets `vision` in the config (see `HttpConfig.vision`); that instance then
 * declares `supportsVision` and `supportsToolResultImages` and answers per
 * model through `supportsImageInputFor`.
 */
export const HTTP_CAPABILITIES: ProviderCapabilities = {
	supportsTools: true,
	supportsStreaming: true,
	supportsFunctionCalling: true,
	supportsNativeStructuredOutput: true,
	supportsVision: false,
	// Images only. A document degrades to a named placeholder.
	supportsDocuments: false,
	supportsToolResultImages: false,
	supportsToolResultDocuments: false,
}

/** The stream ended, or said it was done, without the marker that says the response is whole. */
function streamCutShort(): ProviderRequestError {
	return new ProviderRequestError({
		kind: 'network',
		providerId: 'http',
		detail: 'the connection closed before the response finished',
	})
}

export class HttpProvider implements LLMProvider {
	readonly id = 'http'
	readonly name = 'HTTP'
	readonly capabilities: ProviderCapabilities

	private config: HttpConfig
	private dialect: HttpDialect

	constructor(config: HttpConfig) {
		if (!config.baseURL) {
			throw new Error('HttpProvider: baseURL is required')
		}
		this.config = config
		this.dialect = config.dialect ?? 'openai'
		const vision =
			config.vision === true || (Array.isArray(config.vision) && config.vision.length > 0)
		this.capabilities = vision
			? { ...HTTP_CAPABILITIES, supportsVision: true, supportsToolResultImages: true }
			: HTTP_CAPABILITIES
	}

	/**
	 * Whether `model` reads pictures: only when the config opted in, for every
	 * model (`vision: true`) or for the ones it names.
	 */
	supportsImageInputFor(model: string): boolean {
		return this.readsImages(model)
	}

	private readsImages(model: string | undefined): boolean {
		const vision = this.config.vision
		if (vision === true) return true
		if (!Array.isArray(vision) || !model) return false
		const bare = model.includes(':') ? model.slice(0, model.indexOf(':')) : model
		return vision.some((name) => name === model || name === bare)
	}

	private getHeaders(): Record<string, string> {
		const headers: Record<string, string> = {
			// First: `config.headers` is merged last below, so a host keeps
			// the final word on every key including this one.
			...attributionHeaders(),
			'Content-Type': 'application/json',
		}
		if (this.dialect === 'anthropic') {
			if (this.config.apiKey) headers['x-api-key'] = this.config.apiKey
			headers['anthropic-version'] = '2023-06-01'
		} else if (this.config.apiKey) {
			headers.Authorization = `Bearer ${this.config.apiKey}`
		}
		if (this.config.headers) {
			for (const [k, v] of Object.entries(this.config.headers)) {
				headers[k] = v
			}
		}
		return headers
	}

	private responseError(error: ProviderRequestError): ProviderRequestError {
		if (this.config.includeErrorDetails !== false) return error
		return new ProviderRequestError({
			providerId: 'http',
			kind: error.kind,
			...(error.status === undefined ? {} : { status: error.status }),
			...(error.retryAfterMs === undefined ? {} : { retryAfterMs: error.retryAfterMs }),
			...(error.shouldRetry === undefined ? {} : { shouldRetry: error.shouldRetry }),
		})
	}

	private endpoint(): string {
		return this.dialect === 'anthropic'
			? joinUrl(this.config.baseURL, '/messages')
			: joinUrl(this.config.baseURL, '/chat/completions')
	}

	async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
		assertThinkingUnsupported('HttpProvider', params)
		const url = this.endpoint()
		const body =
			this.dialect === 'anthropic'
				? formatAnthropicRequest(
						params,
						true,
						this.config.model,
						this.config.strictToolUse,
						this.readsImages(params.model || this.config.model),
					)
				: buildOpenAIBody(
						params,
						true,
						this.config.model,
						this.readsImages(params.model || this.config.model),
					)

		const timeout = createStreamRequestTimeout(
			this.config.timeout ?? DEFAULT_TIMEOUT_MS,
			params.signal,
		)
		let response: Response
		try {
			response = await timeout.run((signal) =>
				fetch(url, {
					method: 'POST',
					...(this.config.allowRedirects === false ? { redirect: 'error' } : {}),
					headers: this.getHeaders(),
					body: JSON.stringify(body),
					signal,
				}),
			)
		} catch (err) {
			if (isCallerAbortError(err, params.signal)) throw params.signal?.reason ?? err
			throw providerVendorError({ providerId: 'http', error: err })
		}

		if (!response.ok) {
			// Body read to CLASSIFY, then dropped. It used to be interpolated into
			// the message together with the URL, so a credential the upstream echoed
			// back — or one embedded in the URL — reached every log that recorded the
			// failure. Proven with a planted fake token.
			const errorBody = await timeout.run(() => response.text()).catch(() => '')
			const error = providerHttpError({
				providerId: 'http',
				status: response.status,
				body: errorBody,
				retryAfter: response.headers.get('retry-after'),
				shouldRetry: response.headers.get('x-should-retry'),
			})
			throw this.responseError(error)
		}

		let streamed: Response
		try {
			streamed = await eventStreamResponse(response, 'http', (read) => timeout.run(read))
		} catch (err) {
			if (isProviderRequestError(err)) throw err
			if (isCallerAbortError(err, params.signal)) throw params.signal?.reason ?? err
			throw providerVendorError({ providerId: 'http', error: err })
		}
		if (!streamed.body) {
			throw new ProviderRequestError({
				kind: 'server',
				providerId: 'http',
				status: response.status,
				detail: 'the response contained no stream body',
			})
		}

		if (this.dialect === 'anthropic') {
			yield* this.streamAnthropic(streamed.body, url, response.status, timeout, params.signal)
		} else {
			yield* this.streamOpenAI(streamed.body, url, response.status, timeout, params.signal)
		}
	}

	private async readStream(
		reader: ReadableStreamDefaultReader<Uint8Array>,
		timeout: ReturnType<typeof createStreamRequestTimeout>,
		signal?: AbortSignal,
	) {
		try {
			return await timeout.run(() => reader.read())
		} catch (err) {
			if (isCallerAbortError(err, signal)) throw signal?.reason ?? err
			throw providerVendorError({ providerId: 'http', error: err })
		}
	}

	private async *streamOpenAI(
		body: ReadableStream<Uint8Array>,
		url: string,
		status: number,
		timeout: ReturnType<typeof createStreamRequestTimeout>,
		signal?: AbortSignal,
	): AsyncIterable<StreamChunk> {
		const reader = body.getReader()
		const decoder = new TextDecoder()
		const events: string[] = []
		const parser = createParser({ onEvent: ({ data }) => events.push(data) })
		let skipLeadingLF = false
		let firstFrame = true
		// A choice reported why it stopped. Without one, `[DONE]` or a plain close
		// means the connection cut the response.
		let finished = false

		try {
			while (true) {
				const { done, value } = await this.readStream(reader, timeout, signal)
				if (done) {
					if (!finished) throw streamCutShort()
					break
				}

				let text = decoder.decode(value, { stream: true })
				if (text === '') continue
				// Complete a bare CR immediately and consume any LF paired with it.
				if (skipLeadingLF && text.startsWith('\n')) text = text.slice(1)
				skipLeadingLF = text.endsWith('\r')
				parser.feed(skipLeadingLF ? `${text}\n` : text)

				for (const data of events.splice(0)) {
					if (data.trim() === '[DONE]') {
						if (!finished) throw streamCutShort()
						return
					}

					let parsed: unknown
					try {
						parsed = JSON.parse(data)
					} catch {
						// V8 includes a source snippet in SyntaxError.message. Never
						// place that message in a chunk or cause: the malformed frame
						// may contain a credential or request content.
						throw new ProviderRequestError({
							kind: 'server',
							providerId: 'http',
							detail: 'the provider stream returned malformed JSON',
						})
					}

					if (parsed && typeof parsed === 'object' && 'error' in parsed) {
						throw this.responseError(
							providerVendorError({ providerId: 'http', error: new Error(data) }),
						)
					}

					if (firstFrame) {
						firstFrame = false
						if (
							!parsed ||
							typeof parsed !== 'object' ||
							!('choices' in parsed) ||
							!Array.isArray((parsed as { choices: unknown }).choices)
						) {
							throw new DialectMismatchError('openai', url, status, data)
						}
					}

					const obj = parsed as {
						id?: string
						choices: Array<{
							delta: {
								content?: string
								tool_calls?: Array<{
									index: number
									id?: string
									type?: string
									function?: { name?: string; arguments?: string }
								}>
							}
							finish_reason?: string
						}>
						usage?: OpenAIUsage
					}

					const choice = obj.choices[0]
					const usage = obj.usage ? parseOpenAIUsage(obj.usage) : undefined
					if (!choice) {
						if (usage) yield { id: obj.id ?? '', delta: {}, usage }
						continue
					}
					if (choice.finish_reason) finished = true

					yield {
						id: obj.id ?? '',
						delta: {
							content: choice.delta.content,
							toolCalls: choice.delta.tool_calls?.map((tc) => ({
								index: tc.index,
								id: tc.id,
								type: tc.type as 'function' | undefined,
								function: tc.function,
							})),
						},
						...mapOpenAIFinish(choice.finish_reason),
						usage,
					}
				}
			}
		} finally {
			await reader.cancel().catch(() => {})
			reader.releaseLock()
		}
	}

	private async *streamAnthropic(
		body: ReadableStream<Uint8Array>,
		url: string,
		status: number,
		timeout: ReturnType<typeof createStreamRequestTimeout>,
		signal?: AbortSignal,
	): AsyncIterable<StreamChunk> {
		const reader = body.getReader()
		const decoder = new TextDecoder()
		const events: string[] = []
		const parser = createParser({ onEvent: ({ data }) => events.push(data) })
		let skipLeadingLF = false
		let messageId = ''
		let firstFrame = true

		// Track active tool-use blocks by content_block index.
		const activeTools = new Map<number, { id: string; name: string }>()

		try {
			while (true) {
				const { done, value } = await this.readStream(reader, timeout, signal)
				// The loop returns at `message_stop`; a close without it cut the response.
				if (done) throw streamCutShort()

				let text = decoder.decode(value, { stream: true })
				if (text === '') continue
				// Complete a bare CR immediately and consume any LF paired with it.
				if (skipLeadingLF && text.startsWith('\n')) text = text.slice(1)
				skipLeadingLF = text.endsWith('\r')
				parser.feed(skipLeadingLF ? `${text}\n` : text)

				for (const data of events.splice(0)) {
					let parsed: unknown
					try {
						parsed = JSON.parse(data)
					} catch {
						// SyntaxError.message may quote the response fragment. Replace
						// it with an authored diagnostic and drop the raw frame.
						throw new ProviderRequestError({
							kind: 'server',
							providerId: 'http',
							detail: 'the provider stream returned malformed JSON',
						})
					}

					if (!parsed || typeof parsed !== 'object') continue
					const event = parsed as {
						type?: string
						message?: { id?: string; usage?: AnthropicUsage }
						index?: number
						content_block?: { type?: string; id?: string; name?: string }
						delta?: {
							type?: string
							text?: string
							partial_json?: string
							stop_reason?: string
						}
						usage?: AnthropicUsage
					}

					if (firstFrame) {
						firstFrame = false
						// First frame of an Anthropic stream must be `message_start`.
						// If we see an OpenAI-shape `choices` array instead, that's a dialect mismatch.
						if (event.type === undefined && 'choices' in (parsed as object)) {
							throw new DialectMismatchError('anthropic', url, status, data)
						}
					}

					switch (event.type) {
						case 'message_start': {
							if (event.message?.id) messageId = event.message.id
							if (event.message?.usage) {
								yield {
									id: messageId,
									delta: {},
									usage: parseAnthropicUsage(event.message.usage),
								}
							}
							break
						}
						case 'content_block_start': {
							const idx = event.index ?? 0
							const block = event.content_block
							if (block?.type === 'tool_use') {
								const toolId = block.id ?? `tool-${Date.now()}`
								activeTools.set(idx, {
									id: toolId,
									name: block.name ?? '',
								})
								yield {
									id: messageId,
									delta: {
										toolCalls: [
											{
												index: idx,
												// Announce the id the deltas below will carry.
												id: toolId,
												type: 'function',
												function: { name: block.name ?? '' },
											},
										],
									},
								}
							}
							break
						}
						case 'content_block_delta': {
							const idx = event.index ?? 0
							const delta = event.delta
							if (delta?.type === 'text_delta' && delta.text) {
								yield { id: messageId, delta: { content: delta.text } }
							} else if (delta?.type === 'input_json_delta' && delta.partial_json !== undefined) {
								const active = activeTools.get(idx)
								yield {
									id: messageId,
									delta: {
										toolCalls: [
											{
												index: idx,
												id: active?.id,
												function: { arguments: delta.partial_json },
											},
										],
									},
								}
							}
							break
						}
						case 'content_block_stop':
							// Nothing to emit — aggregation is consumer-side.
							break
						case 'message_delta': {
							if (event.delta?.stop_reason) {
								yield {
									id: messageId,
									delta: {},
									finishReason: mapAnthropicStopReason(event.delta.stop_reason),
									// The context window rather than `max_tokens`: the turn loop
									// does not continue a reply that filled it.
									...(event.delta.stop_reason === 'model_context_window_exceeded'
										? { finishDetail: 'context_window' as const }
										: {}),
									...(event.delta.stop_reason === 'refusal' ? { refusal: {} } : {}),
									usage: event.usage ? parseAnthropicUsage(event.usage) : undefined,
								}
							} else if (event.usage) {
								yield {
									id: messageId,
									delta: {},
									usage: parseAnthropicUsage(event.usage),
								}
							}
							break
						}
						case 'message_stop':
							return
						case 'error': {
							throw this.responseError(
								providerVendorError({ providerId: 'http', error: new Error(data) }),
							)
						}
						default:
							// Unknown / ping events — ignore.
							break
					}
				}
			}
		} finally {
			await reader.cancel().catch(() => {})
			reader.releaseLock()
		}
	}

	async listModels(): Promise<ModelInfo[]> {
		// Generic HTTP provider can't assume the endpoint exposes a models list.
		// Callers who know their endpoint shape should query it directly.
		return []
	}

	async healthCheck(): Promise<boolean> {
		try {
			const response = await fetch(this.config.baseURL, {
				method: 'GET',
				...(this.config.allowRedirects === false ? { redirect: 'error' } : {}),
				headers: this.getHeaders(),
				signal: AbortSignal.timeout(5000),
			})
			return response.ok || response.status === 404 || response.status === 401
		} catch {
			return false
		}
	}
}
