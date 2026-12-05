import type {
	ChatCompletionParams,
	ChatCompletionResponse,
	InferenceSpeed,
	LLMProvider,
	ModelInfo,
	ProviderCapabilities,
	ReasoningEffort,
	StreamChunk,
	TokenUsage,
	ToolChoice,
} from '@namzu/sdk'
import { assertThinkingUnsupported } from '@namzu/sdk'
import { acceptsStrictSchema, toolResultToText } from '@namzu/sdk'
import { ProviderRequestError, isProviderRequestError, providerVendorError } from '@namzu/sdk'
import { attributionHeaders } from '@namzu/sdk'
import OpenAI from 'openai'
import type {
	ChatCompletionContentPart,
	ChatCompletionCreateParamsStreaming,
	ChatCompletionMessageParam,
	ChatCompletionTool,
	ChatCompletionToolChoiceOption,
} from 'openai/resources/chat/completions'
import { CodexProvider } from './codex.js'
import { openAIEventStream, providerStreamError } from './event-stream.js'
import { assertFastModeAccepted, isFirstPartyOpenAIEndpoint, servedSpeed } from './fast-mode.js'
import { chatModelsOnly } from './listed-chat-models.js'
import { declaredContextWindow, firstCount } from './model-limits.js'
import type { OpenAIConfig } from './types.js'

/**
 * Full capability set — this driver maps tools (`toOpenAITools`), streams
 * natively, and maps user-message image `attachments` into `image_url`
 * content parts with base64 data URIs (`toOpenAIMessages`).
 */
export const OPENAI_CAPABILITIES: ProviderCapabilities = {
	supportsNativeStructuredOutput: true,
	supportsTools: true,
	supportsStreaming: true,
	supportsFunctionCalling: true,
	supportsVision: true,
	supportsDocuments: true,
	supportsToolResultImages: false,
	supportsToolResultDocuments: false,
}

const GPT_5_EFFORT = [
	'minimal',
	'low',
	'medium',
	'high',
] as const satisfies readonly ReasoningEffort[]
const GPT_5_1_EFFORT = [
	'none',
	'low',
	'medium',
	'high',
] as const satisfies readonly ReasoningEffort[]
const GPT_5_2_TO_5_5_EFFORT = [
	'none',
	'low',
	'medium',
	'high',
	'xhigh',
] as const satisfies readonly ReasoningEffort[]
// https://developers.openai.com/api/docs/models/gpt-6-astra (2026-09-08).
const GPT_6_ASTRA_EFFORT = ['low', 'medium', 'high', 'xhigh', 'max'] as const

const GPT_5_6_EFFORT = [
	'none',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
] as const satisfies readonly ReasoningEffort[]

/**
 * Exact reasoning-effort levels published for a recognized OpenAI model id.
 *
 * `undefined` is deliberately different from an empty array. This driver also
 * serves compatible endpoints with model identifiers OpenAI does not publish;
 * claiming that such a model has no effort levels would be as false as claiming
 * that it accepts every level in the SDK vocabulary.
 */
export function openAIReasoningEffortLevels(model: string): readonly ReasoningEffort[] | undefined {
	const normalized = model.toLowerCase()
	if (normalized === 'gpt-6-astra') return GPT_6_ASTRA_EFFORT
	if (/^gpt-5\.6(?:-(?:sol|terra|luna))?(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_6_EFFORT
	}
	if (/^gpt-5\.5(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_2_TO_5_5_EFFORT
	}
	if (/^gpt-5\.4(?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_2_TO_5_5_EFFORT
	}
	if (/^gpt-5\.2(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_2_TO_5_5_EFFORT
	}
	if (/^gpt-5\.1(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_1_EFFORT
	}
	if (/^gpt-5(?:-(?:mini|nano))?(?:-\d{4}-\d{2}-\d{2})?$/.test(normalized)) {
		return GPT_5_EFFORT
	}
	return undefined
}

/**
 * Whether OpenAI's own endpoint only takes a request for this model through
 * the Responses API. Measured against the live API: every `gpt-5.6-*` and
 * `gpt-6*` id answers a request that carries function tools on Chat
 * Completions with a 400 ("Function tools with reasoning_effort are not
 * supported"), and `*-pro` ids are not served there at all. `gpt-5.4-mini` and
 * `gpt-5.5` refuse the same pair only when a reasoning effort is sent as well.
 */
export function openAIModelNeedsResponses(model: string, params: ChatCompletionParams): boolean {
	const id = model.toLowerCase().replace(/^ft:/, '')
	if (/^gpt-5\.6(?![a-z0-9.])/.test(id) || /^gpt-6(?![a-z0-9])/.test(id)) return true
	if (/^gpt-live(?![a-z0-9])/.test(id)) return true
	if (/-pro(?:-\d{4}-\d{2}-\d{2})?$/.test(id)) return true
	if (learnedResponsesModels.has(id)) return true
	const hasTools = (params.tools?.length ?? 0) > 0
	if (hasTools && params.effort !== undefined && /^gpt-5\.(?:4-mini|5)(?![a-z0-9.])/.test(id)) {
		return true
	}
	return false
}

/**
 * Models this process has seen Chat Completions refuse because they need
 * Responses (the tools-with-reasoning 400, or a 404 naming Responses). They go straight to Responses afterwards.
 */
const learnedResponsesModels = new Set<string>()

/** Test hook: forget what this process learned about which models need Responses. */
export function resetLearnedResponsesModels(): void {
	learnedResponsesModels.clear()
}

function isResponsesOnlyRefusal(error: unknown): boolean {
	const e = error as { status?: unknown; message?: unknown } | null
	if (typeof e?.message !== 'string') return false
	if (e.status === 400)
		return /Function tools with reasoning_effort are not supported/i.test(e.message)
	// Chat Completions answers a Responses-only model with a 404 in one of
	// three wordings.
	return (
		e.status === 404 &&
		/not a chat model|only supported in v1\/responses|not supported in the v1\/chat\/completions endpoint|use the v1\/responses endpoint/i.test(
			e.message,
		)
	)
}

/** The classic families: they take the sampling fields always and refuse `reasoning_effort`. */
function isClassicChatModel(model: string): boolean {
	return /^(?:ft:)?(?:gpt-3\.5|gpt-4|chatgpt-4)/.test(model.toLowerCase())
}

/**
 * Whether Chat Completions takes a caller-set sampling field for this model
 * with this effort. Measured against the live API: `gpt-3.5`, `gpt-4*` and
 * `chatgpt-4*` always do; `gpt-5.1` to `gpt-5.4` (including `-mini` and
 * `-nano`) do only while reasoning is off, which is their default; `gpt-5`,
 * `gpt-5.5`, `gpt-5.6*`, `gpt-6*` and the o-series never do.
 */
function takesSamplingFields(model: string, effort: ChatCompletionParams['effort']): boolean {
	if (isClassicChatModel(model)) return true
	const id = model.toLowerCase()
	return (
		/^(?:ft:)?gpt-5\.[1-4](?![a-z0-9.])(?!-(?:codex|pro|chat))/.test(id) &&
		(effort === undefined || effort === 'none')
	)
}

/** Models that refuse `reasoning_effort` outright. */
function refusesReasoningEffort(model: string): boolean {
	return isClassicChatModel(model)
}

/** Whether a base URL names a host other than OpenAI's own API. */
function isCompatibleHost(baseURL: string | undefined): boolean {
	return !isFirstPartyOpenAIEndpoint(baseURL)
}

/** The host a base URL names, for a refusal that has to say where requests go. */
function hostOf(baseURL: string | undefined): string | undefined {
	if (!baseURL) return undefined
	try {
		return new URL(baseURL).hostname
	} catch {
		return undefined
	}
}

/** The most a compatible endpoint's listing may take before the window is left to the SDK's table. */
const WINDOW_LISTING_TIMEOUT_MS = 3_000
/** How long a failed listing is remembered, so a gateway without a usable listing is not asked every turn. */
const WINDOW_LISTING_RETRY_MS = 5 * 60_000

const EFFORT_VOCABULARY: readonly string[] = [
	'none',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
	'ultra',
]
type InputModality = NonNullable<ModelInfo['inputModalities']>[number]
const INPUT_MODALITIES: readonly InputModality[] = ['text', 'image', 'document']

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined
}

/** A price per token that is a number or a numeric string, as a rate per million tokens. */
function ratePerMillion(value: unknown): number | undefined {
	const perToken = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
	if (typeof perToken !== 'number' || !Number.isFinite(perToken) || perToken < 0) return undefined
	return Number((perToken * 1_000_000).toPrecision(12))
}

function inputModalitiesOf(
	row: Record<string, unknown>,
	capabilities: Record<string, unknown> | undefined,
): InputModality[] | undefined {
	// An explicit vision flag is the clearest statement a listing makes about images.
	if (capabilities?.vision === true) return ['text', 'image']
	if (capabilities?.vision === false) return ['text']
	const declared =
		row.input_modalities ??
		asRecord(row.architecture)?.input_modalities ??
		// A plain `modalities` list is read for a chat model only: on another task it may name outputs.
		(row.task === undefined || row.task === 'chat' ? row.modalities : undefined)
	if (!Array.isArray(declared)) return undefined
	const known = INPUT_MODALITIES.filter((kind) => declared.includes(kind))
	return known.length > 0 ? known : undefined
}

/**
 * Optional declarations returned by compatible model catalogues. Missing is unknown: a field is
 * read only where its meaning is stated (a limit, a flag, a list, a price in dollars per token), and
 * a value that could mean something else, such as a default output length or a price in a
 * gateway's own credits, is left out rather than guessed.
 */
function compatibleModelMetadata(model: unknown): Partial<ModelInfo> {
	const row = asRecord(model) ?? {}
	const capabilities = asRecord(row.capabilities)
	const result: Partial<ModelInfo> = {}

	// Catalogues spell the same limits several ways: the first spelling that holds a positive
	// integer wins.
	const contextWindow = declaredContextWindow(row)
	if (contextWindow !== undefined) result.contextWindow = contextWindow
	const maxOutputTokens =
		firstCount(row, ['maximum_output_tokens', 'max_output_tokens', 'max_completion_tokens']) ??
		firstCount(asRecord(row.top_provider), ['max_completion_tokens'])
	if (maxOutputTokens !== undefined) result.maxOutputTokens = maxOutputTokens

	const inputModalities = inputModalitiesOf(row, capabilities)
	if (inputModalities !== undefined) result.inputModalities = inputModalities

	// Tool use is assumed unless the listing says the model has none.
	if (capabilities?.tools === false) result.supportsToolUse = false

	// Dollars per token, the convention gateways share, as dollars per million. A price in another
	// currency, or a listing that does not say, is not a dollar price.
	const pricing = asRecord(row.pricing)
	const currency =
		typeof pricing?.currency === 'string' ? pricing.currency.toUpperCase() : undefined
	if (pricing && (currency === undefined || currency === 'USD')) {
		const input = ratePerMillion(pricing.prompt)
		const output = ratePerMillion(pricing.completion)
		if (input !== undefined) result.inputPrice = input
		if (output !== undefined) result.outputPrice = output
	}

	// The effort menu: listed outright, or as the values the endpoint accepts together with the
	// names it maps onto them. An endpoint that lists no values (null) has an unknown menu; one that
	// says it has no effort control has an empty menu.
	let offered: readonly unknown[] | undefined = Array.isArray(row.supported_reasoning_efforts)
		? row.supported_reasoning_efforts
		: undefined
	if (offered === undefined && Array.isArray(capabilities?.reasoning_effort_values)) {
		const aliases = asRecord(capabilities.reasoning_effort_aliases)
		offered = [...new Set([...capabilities.reasoning_effort_values, ...Object.keys(aliases ?? {})])]
	}
	const menu =
		offered !== undefined &&
		new Set(offered).size === offered.length &&
		offered.every((level) => typeof level === 'string' && EFFORT_VOCABULARY.includes(level))
			? (offered as ReasoningEffort[])
			: undefined
	if (menu) {
		result.reasoningEffortLevels = [...menu]
		const defaultEffort = row.reasoning_effort
		if (typeof defaultEffort === 'string' && menu.includes(defaultEffort as ReasoningEffort))
			result.reasoningEffortDefault = defaultEffort as ReasoningEffort
	} else if (offered === undefined && capabilities?.reasoning_effort === false) {
		result.reasoningEffortLevels = []
	}
	return result
}

function assertOpenAIReasoningEffort(model: string, effort: ReasoningEffort | undefined): void {
	if (effort === undefined) return
	const supported = openAIReasoningEffortLevels(model)
	if (supported === undefined || supported.includes(effort)) return
	throw new Error(
		`OpenAIProvider: effort "${effort}" is not supported by model "${model}". Supported levels: ${supported.join(', ')}. Choose one of those levels or omit \`effort\`.`,
	)
}

/**
 * Add the current effort vocabulary without widening any other vendor field.
 *
 * The installed vendor client declaration predates `max`, while the current
 * API model catalogue already publishes it for GPT-5.6. `ultra` remains valid
 * only for an unknown compatible endpoint here: every recognized official
 * model rejects it above before this bounded cast is reached.
 */
function withReasoningEffort(
	request: Omit<ChatCompletionCreateParamsStreaming, 'reasoning_effort'>,
	effort: ReasoningEffort | undefined,
): ChatCompletionCreateParamsStreaming {
	if (effort === undefined) return request
	return {
		...request,
		reasoning_effort: effort,
	} as ChatCompletionCreateParamsStreaming
}

type OpenAIFinishReason = 'stop' | 'length' | 'tool_calls' | 'content_filter' | 'function_call'

type NamzuFinishReason = ChatCompletionResponse['finishReason']

function mapFinishReason(reason: OpenAIFinishReason | null | undefined): NamzuFinishReason {
	switch (reason) {
		case 'length':
			return 'length'
		case 'tool_calls':
		case 'function_call':
			return 'tool_calls'
		case 'content_filter':
			return 'content_filter'
		default:
			return 'stop'
	}
}

interface RawOpenAIUsage {
	prompt_tokens?: number
	completion_tokens?: number
	total_tokens?: number
	prompt_tokens_details?: { cached_tokens?: number }
}

function parseUsage(
	raw?: RawOpenAIUsage | null,
	servedTier?: unknown,
	requestedSpeed?: InferenceSpeed,
): TokenUsage {
	if (!raw) {
		return {
			promptTokens: 0,
			completionTokens: 0,
			totalTokens: 0,
			cachedTokens: 0,
			cacheWriteTokens: 0,
		}
	}
	const promptTokens = raw.prompt_tokens ?? 0
	const completionTokens = raw.completion_tokens ?? 0
	return {
		promptTokens,
		completionTokens,
		totalTokens: raw.total_tokens ?? promptTokens + completionTokens,
		cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? 0,
		cacheWriteTokens: 0,
		billingRoute: 'api',
		...servedSpeed(servedTier, requestedSpeed),
	}
}

function formatToolChoice(tc: ToolChoice | undefined): ChatCompletionToolChoiceOption | undefined {
	if (tc === undefined) return undefined
	if (tc === 'auto' || tc === 'none' || tc === 'required') return tc
	if (typeof tc === 'object' && tc.type === 'function') {
		return { type: 'function', function: { name: tc.function.name } }
	}
	return undefined
}

/**
 * Refuse an extended-thinking request this driver does not implement.
 *
 * The parameter was accepted and dropped, so a caller who had asked for
 * reasoning got an ordinary completion: no thinking, no reasoning blocks,
 * no error — and the empty reasoning array reads as "the model did not
 * reason" rather than "nobody asked it to". Turning it OFF is honoured as
 * a no-op, because that is the state the driver is already in.
 */
export function assertThinkingSupported(params: {
	thinking?: { type: 'adaptive' | 'enabled' | 'disabled' }
}): void {
	// Delegates now. The rule was decided here and then applied only here,
	// while five sibling drivers went on dropping the field silently — so it
	// moved to the SDK where a new driver inherits it instead of re-deciding
	// it. Kept as a named export because it is one, and removing it would
	// break a caller for no gain.
	assertThinkingUnsupported('OpenAIProvider', { thinking: params.thinking })
}

/**
 * Refuse a document whose citations this wire cannot return.
 *
 * Citations are the difference between an answer you trust and one you
 * verify, and this request format has no mechanism to carry them back.
 * Sending the document anyway would answer the question and quietly drop
 * the checkability the caller specifically asked for — the caller would
 * see prose, no error, and an empty `citations` array they might read as
 * "the model cited nothing" rather than "nobody asked".
 */
function assertCitationsSupported(
	attachment: { citations?: boolean; name?: string },
	index: number,
): void {
	if (!attachment.citations) return
	const which = attachment.name ?? `attachment ${index}`
	throw new Error(
		`This provider cannot return citations, and ${which} asked for them. Drop \`citations\` to send the document without them, or use a provider whose capabilities include citation support.`,
	)
}

export function toOpenAIMessages(
	messages: ChatCompletionParams['messages'],
): ChatCompletionMessageParam[] {
	const converted = messages.map((msg): ChatCompletionMessageParam => {
		if (msg.role === 'system') {
			return { role: 'system', content: msg.content }
		}
		if (msg.role === 'user') {
			// User message with attachments → multimodal content parts, text
			// first. Images become an `image_url` part carrying a base64 data
			// URI; documents become a `file` part. Plain text-only user
			// messages keep the string form.
			if (msg.attachments && msg.attachments.length > 0) {
				const parts: ChatCompletionContentPart[] = []
				if (msg.content.length > 0) {
					parts.push({ type: 'text', text: msg.content })
				}
				for (const [index, att] of msg.attachments.entries()) {
					if (att.type === 'document') {
						// A document is not an image with a different media
						// type. Every attachment used to become an `image_url`,
						// so a PDF went up as `data:application/pdf;base64,...`
						// inside an image part — while the capability set
						// claimed documents were supported.
						assertCitationsSupported(att, index)
						parts.push({
							type: 'file',
							file: {
								file_data: `data:${att.mediaType};base64,${att.data}`,
								...(att.name ? { filename: att.name } : {}),
							},
						} as ChatCompletionContentPart)
						continue
					}
					if (att.type === 'stored') {
						// Unreachable through `query`, which resolves stored
						// attachments before a driver sees them. REFUSED rather
						// than skipped because the alternative is a user message
						// that silently lost its image: the model answers about a
						// picture it never saw, confidently, and nothing says why.
						throw new Error(
							`A stored attachment ("${att.ref}") reached the driver unresolved. Resolve it against the run's attachment store before sending.`,
						)
					}
					parts.push({
						type: 'image_url',
						image_url: { url: `data:${att.mediaType};base64,${att.data}` },
					})
				}
				return { role: 'user', content: parts }
			}
			return { role: 'user', content: msg.content }
		}
		if (msg.role === 'tool') {
			return {
				role: 'tool',
				// Tool messages are text-only on this wire, so a content block
				// degrades to an honest placeholder rather than having its
				// base64 payload dumped as text.
				content: toolResultToText(msg.content),
				tool_call_id: msg.toolCallId,
			}
		}
		// assistant
		const assistant: ChatCompletionMessageParam = {
			role: 'assistant',
			content: msg.content,
		}
		if ('toolCalls' in msg && msg.toolCalls && msg.toolCalls.length > 0) {
			;(assistant as { tool_calls?: unknown }).tool_calls = msg.toolCalls.map((tc) => ({
				id: tc.id,
				type: 'function' as const,
				function: {
					name: tc.function.name,
					arguments: tc.function.arguments,
				},
			}))
		}
		return assistant
	})
	// Interrupted or foreign reasoning-only turns can have no content on this
	// wire. Do not send invalid empty assistant entries, or invent filler text.
	// Filter after conversion: only fields this driver actually sends count.
	// Keep tool-only turns and leave the source history (including reasoning) intact.
	return converted.filter(
		(msg) => msg.role !== 'assistant' || Boolean(msg.content) || (msg.tool_calls?.length ?? 0) > 0,
	)
}

/**
 * Tool schemas, with constrained generation where the caller asked for it.
 *
 * `enforceToolInputSchema` names the tools whose schema should be enforced
 * rather than suggested. Both sibling drivers consumed it; this one dropped
 * it on the floor, so a caller who had asked for a guaranteed-valid tool
 * input got a best-effort one — and found out from a repair attempt rather
 * than from an error.
 *
 * This wire is the one the flag maps onto most directly: it takes `strict`
 * on the function itself. It also applies the strict dialect's structural
 * rule (every declared property listed in `required`) and refuses the WHOLE
 * request, naming the tool, when a schema breaks it. Namzu's tool contracts
 * carry optional fields on purpose (`edit.edits[].replace_all`), so the flag is
 * claimed only for a schema this wire would take; the rest keep their schema
 * and are validated at execution.
 */
export function toOpenAITools(params: ChatCompletionParams): ChatCompletionTool[] | undefined {
	if (!params.tools || params.tools.length === 0) return undefined
	const enforced = new Set(params.enforceToolInputSchema ?? [])
	return params.tools.map((t) => ({
		type: 'function' as const,
		function: {
			name: t.function.name,
			description: t.function.description ?? '',
			parameters: (t.function.parameters ?? {}) as Record<string, unknown>,
			...(enforced.has(t.function.name) && acceptsStrictSchema(t.function.parameters)
				? { strict: true }
				: {}),
		},
	}))
}

export class OpenAIProvider implements LLMProvider {
	readonly id = 'openai'
	readonly name = 'OpenAI'
	readonly capabilities = OPENAI_CAPABILITIES

	private client: OpenAI
	private defaultModel?: string
	/** Whether requests go somewhere other than OpenAI's own API, which is where a model's window is worth asking for. */
	private readonly compatibleHost: boolean
	/** The windows a compatible endpoint's last fulfilled listing declared, by model id. */
	private declaredWindows?: Map<string, number>
	/** Before this time (ms since the epoch) a failed listing is not asked for again. */
	private windowListingRetryAt = 0
	private thinkingOffFields: OpenAIConfig['thinkingOffFields']
	/** The base URL requests go to, kept to name the host when fast mode is refused there. */
	private readonly effectiveBaseURL: string | undefined
	private readonly config: OpenAIConfig
	private responses?: CodexProvider

	constructor(config: OpenAIConfig) {
		if (!config.apiKey) {
			throw new Error('OpenAI API key is required. Set OPENAI_API_KEY env variable.')
		}

		const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
			apiKey: config.apiKey,
		}
		if (config.baseURL) clientOptions.baseURL = config.baseURL
		if (config.organization) clientOptions.organization = config.organization
		if (config.project) clientOptions.project = config.project
		if (config.timeout !== undefined) clientOptions.timeout = config.timeout
		if (config.maxRetries !== undefined) clientOptions.maxRetries = config.maxRetries
		// Merged rather than replaced. Assigning `config.defaultHeaders`
		// straight over would drop attribution for exactly the hosts that
		// customise their transport.
		clientOptions.defaultHeaders = {
			...attributionHeaders(),
			...(config.defaultHeaders ?? {}),
		}

		this.client = new OpenAI(clientOptions)
		this.config = config
		this.defaultModel = config.model
		this.thinkingOffFields = config.thinkingOffFields
		// The client reads the standard base-URL variable when none is given, so that is where requests go.
		this.effectiveBaseURL = config.baseURL ?? process.env.OPENAI_BASE_URL
		this.compatibleHost = isCompatibleHost(this.effectiveBaseURL)
	}

	/**
	 * The window the runtime measures compaction against, as a compatible endpoint's own model
	 * listing declares it, or `undefined` when it declares none, which leaves the SDK's table to
	 * answer. The table is a hand-kept guess by model name; an endpoint that serves a model knows
	 * how long a prompt it takes. OpenAI's own API declares no window, so it is not asked.
	 *
	 * The listing is asked once and a fulfilled one is kept. A failure is remembered for a few
	 * minutes, so an endpoint with no usable listing is not asked at the start of every turn, and a
	 * listing that hangs is cut short. Neither ever fails a turn.
	 */
	async resolveContextWindow(model: string, signal?: AbortSignal): Promise<number | undefined> {
		signal?.throwIfAborted()
		if (!this.compatibleHost) return undefined
		if (!this.declaredWindows) {
			if (Date.now() < this.windowListingRetryAt) return undefined
			const controller = new AbortController()
			const forward = () => controller.abort()
			signal?.addEventListener('abort', forward, { once: true })
			const timer = setTimeout(forward, WINDOW_LISTING_TIMEOUT_MS)
			try {
				const listed = await this.listModels(controller.signal)
				this.declaredWindows ??= new Map(
					listed.flatMap((entry) =>
						entry.contextWindow !== undefined ? [[entry.id, entry.contextWindow] as const] : [],
					),
				)
			} catch {
				// The listing is a refinement; a turn must not fail because it is down.
				signal?.throwIfAborted()
				this.windowListingRetryAt = Date.now() + WINDOW_LISTING_RETRY_MS
				return undefined
			} finally {
				clearTimeout(timer)
				signal?.removeEventListener('abort', forward)
			}
		}
		return this.declaredWindows.get(model)
	}

	/**
	 * The Responses transport for this key, built on the subscription driver's
	 * request and stream handling. Only used on OpenAI's own endpoint.
	 */
	private responsesRoute(): CodexProvider {
		this.responses ??= new CodexProvider({
			responsesApi: true,
			apiKey: this.config.apiKey,
			model: this.defaultModel,
			...(this.effectiveBaseURL ? { baseURL: this.effectiveBaseURL } : {}),
			organization: this.config.organization,
			project: this.config.project,
			timeout: this.config.timeout,
			maxRetries: this.config.maxRetries,
			defaultHeaders: { ...attributionHeaders(), ...(this.config.defaultHeaders ?? {}) },
		})
		return this.responses
	}

	private resolveModel(params: ChatCompletionParams): string {
		const model = params.model || this.defaultModel
		if (!model) {
			throw new Error(
				'OpenAIProvider: model is required. Pass `model` in config or on the chat call.',
			)
		}
		return model
	}

	reasoningEffortLevelsFor(model: string): readonly ReasoningEffort[] | undefined {
		return openAIReasoningEffortLevels(model)
	}

	async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
		params.signal?.throwIfAborted()
		const model = this.resolveModel(params)
		assertThinkingSupported(params)
		assertOpenAIReasoningEffort(model, params.effort)
		// The model's own rules apply on OpenAI's own host only; a compatible
		// endpoint reached through a custom base URL keeps the classic fields.
		const firstParty = !this.compatibleHost
		if (firstParty && openAIModelNeedsResponses(model, params)) {
			yield* this.responsesRoute().chatStream({ ...params, model })
			return
		}
		// First-party Chat Completions always takes `max_completion_tokens`; the
		// sampling fields go only where the model accepts them, and only when the
		// caller set them; elsewhere they are dropped with no error.
		const dropsSampling = firstParty && !takesSamplingFields(model, params.effort)
		const effort = firstParty && refusesReasoningEffort(model) ? undefined : params.effort

		// A call that asked for no effort (or for thinking to be off) means no
		// reasoning at all. `reasoning_effort` alone is ignored by some compatible
		// endpoints, so the endpoint's own switch goes along with it.
		const reasoningOff = params.effort === 'none' || params.thinking?.type === 'disabled'
		const offFields = reasoningOff
			? typeof this.thinkingOffFields === 'function'
				? this.thinkingOffFields(model)
				: this.thinkingOffFields
			: undefined

		// Fast mode is admitted or refused here, before transport: a model or an
		// endpoint that does not take the tier would otherwise serve standard
		// speed (or fail) while the caller believes it was honoured. Only the
		// fast tier has a wire value; the verdict refuses `ultrafast` on this route.
		let serviceTier: 'priority' | undefined
		if (params.speed === 'fast' || params.speed === 'ultrafast') {
			const accepted = assertFastModeAccepted({
				route: 'api',
				model,
				tier: params.speed,
				firstPartyEndpoint: !this.compatibleHost,
				host: hostOf(this.effectiveBaseURL),
			})
			serviceTier = accepted.wire === 'priority' ? 'priority' : undefined
		}
		const requestedSpeed = params.speed === 'fast' ? ('fast' as const) : undefined

		let stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>
		try {
			const pending = this.client.chat.completions.create(
				withReasoningEffort(
					{
						model,
						messages: toOpenAIMessages(params.messages),
						stream: true,
						stream_options: { include_usage: true },
						tools: toOpenAITools(params),
						tool_choice: formatToolChoice(params.toolChoice),
						parallel_tool_calls: params.parallelToolCalls,
						...(dropsSampling
							? {}
							: {
									temperature: params.temperature,
									top_p: params.topP,
									frequency_penalty: params.frequencyPenalty,
									presence_penalty: params.presencePenalty,
								}),
						...(firstParty
							? { max_completion_tokens: params.maxTokens }
							: { max_tokens: params.maxTokens }),
						stop: params.stop,
						response_format: params.responseFormat,
						...(serviceTier ? { service_tier: serviceTier } : {}),
						...(offFields ?? {}),
					},
					effort,
				),
				// Per-request abort: a Stop tears the in-flight SSE request down.
				{ signal: params.signal },
			)
			stream = await openAIEventStream(pending, 'openai', this.client.timeout)
		} catch (err) {
			// The vendor SDK builds its error message FROM the response body, so a
			// credential the upstream echoed back is already inside `err.message`
			// before this code runs (proven with a planted fake token). Classify from
			// the status and drop the vendor error entirely — no re-throw, no
			// `cause`, because a `cause` is exactly what a structured logger walks.
			params.signal?.throwIfAborted()
			if (isProviderRequestError(err)) throw err
			// The model answered before any output that its tools cannot go with
			// reasoning on this endpoint: remember that for the process and send the
			// request once through Responses, which takes the pair.
			if (firstParty && isResponsesOnlyRefusal(err)) {
				learnedResponsesModels.add(model.toLowerCase().replace(/^ft:/, ''))
				yield* this.responsesRoute().chatStream({ ...params, model })
				return
			}
			throw providerVendorError({ providerId: 'openai', error: err })
		}

		// A choice reported why it stopped. A stream that closes without one was
		// cut by the connection, and what it carried is not a whole response.
		let finished = false
		let refusalText = ''
		// The tier the service says served the call, from whichever chunk carries it.
		let servedTier: unknown
		try {
			for await (const chunk of stream) {
				const echoed = chunk?.service_tier
				if (typeof echoed === 'string' && echoed.length > 0) servedTier = echoed
				// Stop pulling promptly on abort; `for await` calls the stream's
				// `.return()` on this throw, releasing the connection.
				params.signal?.throwIfAborted()
				if (!Array.isArray(chunk?.choices) && !chunk?.usage)
					throw providerStreamError('openai', chunk)
				try {
					const choice = chunk.choices?.[0]
					const delta = choice?.delta
					if (typeof delta?.refusal === 'string') refusalText += delta.refusal
					// Compatible endpoints can expose public reasoning under either
					// spelling. Structured or encrypted values are not public text.
					const extra = delta as { reasoning_content?: unknown; reasoning?: unknown } | undefined
					const emitted =
						typeof extra?.reasoning_content === 'string'
							? extra.reasoning_content
							: typeof extra?.reasoning === 'string'
								? extra.reasoning
								: undefined
					// Reasoning that arrives although none was asked for is dropped,
					// so a request for no thinking never shows or bills it as thought.
					const reasoning = reasoningOff ? undefined : emitted

					const toolCalls = delta?.tool_calls?.map((tc) => ({
						index: tc.index,
						id: tc.id,
						type: tc.type,
						function: tc.function
							? {
									name: tc.function.name,
									arguments: tc.function.arguments,
								}
							: undefined,
					}))

					const hasDelta =
						(delta?.content !== undefined && delta.content !== null) ||
						(reasoning !== undefined && reasoning.length > 0) ||
						(toolCalls && toolCalls.length > 0)
					const finishReason = choice?.finish_reason
						? refusalText
							? 'content_filter'
							: mapFinishReason(choice.finish_reason)
						: undefined
					const usage = chunk.usage
						? parseUsage(chunk.usage, servedTier, requestedSpeed)
						: undefined
					if (finishReason) finished = true

					if (!hasDelta && !finishReason && !usage) continue

					yield {
						id: chunk.id,
						delta: {
							content: delta?.content ?? undefined,
							...(reasoning
								? {
										reasoning: {
											index: 0,
											type: 'thinking' as const,
											text: reasoning,
										},
									}
								: {}),
							toolCalls,
						},
						finishReason,
						...(finishReason === 'content_filter'
							? { refusal: refusalText ? { explanation: refusalText } : {} }
							: {}),
						usage,
					}
				} catch (parseErr) {
					if (isProviderRequestError(parseErr)) throw parseErr
					throw new ProviderRequestError({
						kind: 'server',
						providerId: 'openai',
						detail: 'the provider stream returned malformed data',
					})
				}
			}
			params.signal?.throwIfAborted()
			if (!finished) {
				throw new ProviderRequestError({
					kind: 'network',
					providerId: 'openai',
					detail: 'the connection closed before the response finished',
				})
			}
		} catch (err) {
			params.signal?.throwIfAborted()
			if (isProviderRequestError(err)) throw err
			throw providerVendorError({ providerId: 'openai', error: err })
		}
	}

	/**
	 * Declared even though this driver's listing already fails correctly on a
	 * bad key. The check is a declared capability rather than something inferred
	 * from whether a menu happened to throw, so a driver that answers the
	 * question has to say so — otherwise it is reported unverifiable, which is
	 * the honest default and would be a regression here.
	 */
	async probeCredential(signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted()
		await this.client.models.list(signal ? { signal } : undefined)
		signal?.throwIfAborted()
	}

	async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
		signal?.throwIfAborted()
		const page = await this.client.models.list(signal ? { signal } : undefined)
		signal?.throwIfAborted()
		// OpenAI's own listing mixes in speech, image and embedding models; a compatible host's does not.
		const rows = this.compatibleHost ? page.data : chatModelsOnly(page.data)
		return rows.map((m) => ({
			id: m.id,
			name: m.id,
			supportsToolUse: true,
			supportsStreaming: true,
			...compatibleModelMetadata(m),
		}))
	}

	async healthCheck(): Promise<boolean> {
		try {
			await this.client.models.list()
			return true
		} catch {
			return false
		}
	}
}
