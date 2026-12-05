import type {
	ChatCompletionParams,
	ChatCompletionResponse,
	ImageAttachment,
	LLMProvider,
	ModelInfo,
	ModelInputModality,
	ProviderCapabilities,
	ProviderLimits,
	ProviderRoute,
	ReasoningBlock,
	ReasoningEffort,
	StreamChunk,
	ThinkingConfig,
	TokenUsage,
	ToolChoice,
	ToolResultContent,
} from '@namzu/sdk'
import {
	ProviderRequestError,
	attributionHeaders,
	isProviderRequestError,
	providerVendorError,
	toToolResultBlocks,
} from '@namzu/sdk'
import OpenAI from 'openai'
import { _iterSSEMessages } from 'openai/core/streaming'
import type {
	ChatCompletionMessageParam,
	ChatCompletionTool,
	ChatCompletionToolChoiceOption,
} from 'openai/resources/chat/completions'
import { eventStreamResponse } from './event-stream-check.js'
import { parseBalance } from './limits.js'
import type { DeepSeekConfig } from './types.js'

/**
 * What the vendor documents for every current model: a 1M-token context and a
 * 384K-token output cap (https://api-docs.deepseek.com/quick_start/pricing,
 * one row for `deepseek-flash` and `deepseek-v4-pro`; the retired
 * `deepseek-v4-flash` and `deepseek-v4-flash-vision-exp` names are served by
 * the Flash model at the same limits).
 */
const CONTEXT_WINDOW_TOKENS = 1_000_000
const MAX_OUTPUT_TOKENS = 384_000

/** Driver-level mapping capabilities; model input support is listed separately. */
export const DEEPSEEK_CAPABILITIES: ProviderCapabilities = {
	supportsTools: true,
	supportsStreaming: true,
	supportsFunctionCalling: true,
	supportsNativeStructuredOutput: true,
	supportsVision: true,
	supportsDocuments: false,
	supportsToolResultImages: true,
	supportsToolResultDocuments: false,
}

const DEFAULT_BASE_URL = 'https://api.deepseek.com'

/**
 * The documented 1M / 384K only describe the vendor's own service. A gateway
 * behind a custom `baseURL` may serve the same id at a smaller window, so
 * there the documented numbers are not offered and only what the listing
 * reports counts.
 */
function isVendorBaseUrl(baseURL: string | undefined): boolean {
	if (!baseURL) return true
	try {
		return new URL(baseURL).hostname === new URL(DEFAULT_BASE_URL).hostname
	} catch {
		return false
	}
}
/** The current Flash id; it accepts images (https://api-docs.deepseek.com/quick_start/pricing). */
const CURRENT_FLASH_MODEL = 'deepseek-flash'
/** A retired name the vendor still serves; it routes to the Flash model, images included. */
const VISION_MODEL = 'deepseek-v4-flash-vision-exp'
const IMAGE_MODELS: ReadonlySet<string> = new Set([CURRENT_FLASH_MODEL, VISION_MODEL])
const TEXT_MODALITIES = Object.freeze(['text'] as const)
const VISION_MODALITIES = Object.freeze(['text', 'image'] as const)
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const KNOWN_MODELS = Object.freeze([
	{ id: CURRENT_FLASH_MODEL, name: 'DeepSeek-V4.1-Flash', inputModalities: VISION_MODALITIES },
	{ id: 'deepseek-v4-flash', name: 'DeepSeek-V4-Flash', inputModalities: TEXT_MODALITIES },
	{ id: 'deepseek-v4-pro', name: 'DeepSeek-V4-Pro', inputModalities: TEXT_MODALITIES },
	{
		id: VISION_MODEL,
		name: 'DeepSeek-V4-Flash-Vision-Exp',
		inputModalities: VISION_MODALITIES,
	},
] as const)

type DeepSeekFinishReason =
	| 'stop'
	| 'length'
	| 'tool_calls'
	| 'content_filter'
	| 'insufficient_system_resource'

function mapFinishReason(
	reason: DeepSeekFinishReason | string | null | undefined,
): ChatCompletionResponse['finishReason'] {
	switch (reason) {
		case 'length':
			return 'length'
		case 'tool_calls':
			return 'tool_calls'
		case 'content_filter':
			return 'content_filter'
		// The server stopped generating for want of capacity. Reported as
		// 'stop', it read as a finished answer, and a tool call it cut off as
		// one the model had finished and got wrong. It is a failure.
		case 'insufficient_system_resource':
			throw new ProviderRequestError({
				kind: 'server',
				providerId: 'deepseek',
				detail: 'the server interrupted generation for lack of resources',
			})
		default:
			return 'stop'
	}
}

/**
 * Usage, including the two counts this vendor reports that OpenAI's shape does
 * not.
 *
 * `completion_tokens_details.reasoning_tokens` is billed as output and is not
 * separable from it after the fact, so it is surfaced rather than discarded —
 * a thinking-mode run whose reasoning dwarfs its answer looks like an
 * inexplicably expensive short reply otherwise.
 *
 * `prompt_cache_hit_tokens` is the vendor's own name for what
 * `prompt_tokens_details.cached_tokens` also reports. Both are read, the
 * details field first, because the flat one is the older spelling and a
 * gateway may forward only one.
 */
interface RawDeepSeekUsage {
	prompt_tokens?: number
	completion_tokens?: number
	total_tokens?: number
	prompt_tokens_details?: { cached_tokens?: number }
	prompt_cache_hit_tokens?: number
	completion_tokens_details?: { reasoning_tokens?: number }
}

function parseUsage(raw?: RawDeepSeekUsage | null): TokenUsage {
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
	const reasoningTokens = raw.completion_tokens_details?.reasoning_tokens
	return {
		promptTokens,
		completionTokens,
		totalTokens: raw.total_tokens ?? promptTokens + completionTokens,
		cachedTokens: raw.prompt_tokens_details?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? 0,
		// The vendor has no write-side cache charge: a cache entry is created as
		// a side effect of a miss, at the ordinary input rate. Reporting a
		// fabricated number here would be worse than the zero.
		cacheWriteTokens: 0,
		...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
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
 * Why a forced tool choice never goes out in thinking mode.
 *
 * SOURCED: the vendor's chat completion reference
 * (https://api-docs.deepseek.com/api/create-chat-completion, `tool_choice`)
 * says `required` and named tool choices are not supported in thinking mode,
 * that the API answers 400, and to disable thinking first. Its thinking-mode
 * guide (https://api-docs.deepseek.com/guides/thinking_mode) lists only
 * `none` as a `tool_choice` it names, and says nothing about the other two.
 * `auto` and `none` are accepted in thinking mode.
 *
 * MEASURED, for one case only: a turn on `deepseek-flash` with thinking on by
 * default and the kernel's `required` came back
 * `400 invalid_request_error: Thinking mode does not support this tool_choice`.
 * The named-function case rests on the SOURCED sentence, not on a probe. The
 * documented exception (web tools declared make `required` act as `auto`) is
 * not reachable here: this driver declares no vendor web tools.
 */
function isForcedToolChoice(tc: ToolChoice | undefined): boolean {
	return tc === 'required' || (typeof tc === 'object' && tc !== null && tc.type === 'function')
}

/**
 * Whether the vendor takes a forced tool choice for a request with this
 * thinking setting and effort. Decided by {@link thinkingEnabled}, the rule the
 * request path sends by, so what is asked and what is sent cannot disagree.
 */
export function deepseekAcceptsForcedToolChoice(
	thinking: ThinkingConfig | undefined,
	effort?: ReasoningEffort,
): boolean {
	return !thinkingEnabled(thinking, effort)
}

/**
 * Refuse, before transport, a forced tool choice that thinking mode rejects.
 * The error is the `bad_request` the vendor's 400 would have become, with its
 * own code. `auto` is never sent in its place: a forced choice is a contract
 * that a tool is called.
 */
export function assertForcedToolChoiceAccepted(params: ChatCompletionParams): void {
	if (!isForcedToolChoice(params.toolChoice)) return
	if (deepseekAcceptsForcedToolChoice(params.thinking, params.effort)) return
	throw new ProviderRequestError({
		kind: 'bad_request',
		providerId: 'deepseek',
		providerCode: 'forced_tool_choice_unsupported',
		detail:
			'A forced tool choice (toolChoice "required" or a named function) is not supported in DeepSeek thinking mode, which is on for this request (it is on unless thinking is disabled or effort is "none"). Use toolChoice "auto" and say in the prompt which tool to call, or turn thinking off for this step.',
	})
}

/** The four the vendor accepts in thinking mode and applies none of. */
const SAMPLING_FIELDS = ['temperature', 'topP', 'frequencyPenalty', 'presencePenalty'] as const

/**
 * Is thinking on for this call?
 *
 * **Absent means ON.** That is the vendor's default, not a guess: a request
 * with no `thinking` key comes back carrying `reasoning_content`. Every rule
 * below that turns on "thinking is enabled" has to read it this way, or it
 * applies to explicit callers only and misses the common case entirely.
 */
export function thinkingEnabled(
	thinking: ThinkingConfig | undefined,
	effort?: ReasoningEffort,
): boolean {
	// `none` is thinking off, and the driver sends it as `thinking: disabled`.
	return thinking?.type !== 'disabled' && effort !== 'none'
}

/**
 * Refuse a sampling parameter that thinking mode will discard.
 *
 * Measured against the live API on 2026-08-17 rather than read off the
 * documentation, which says only that these are "not supported": all four are
 * accepted with HTTP 200 and applied to nothing. So a caller who pinned
 * `temperature: 0` for reproducibility gets sampling, no error, and no way to
 * find out — `refuse-do-not-degrade`, exactly.
 *
 * `samplingInThinkingMode: 'ignore'` opts out, for a host that keeps one
 * parameter set across several providers and would rather this one drop them
 * quietly than make it special.
 */
export function assertSamplingUsable(
	params: ChatCompletionParams,
	mode: 'refuse' | 'ignore',
): void {
	if (mode === 'ignore') return
	if (!thinkingEnabled(params.thinking, params.effort)) return
	const set = SAMPLING_FIELDS.filter((f) => params[f] !== undefined)
	if (set.length === 0) return
	throw new Error(
		`DeepSeekProvider: ${set.join(', ')} ${set.length === 1 ? 'is' : 'are'} ignored in thinking mode, which is on for this call — the vendor accepts them and applies none of them, so the call would silently sample when you asked it not to. Disable thinking for this call (\`thinking: { type: 'disabled' }\`) to have them honoured, drop them, or set \`samplingInThinkingMode: 'ignore'\` on the provider to send them anyway.`,
	)
}

/**
 * Refuse a reasoning effort this wire cannot carry.
 *
 * `thinking.effort` is accepted here and validated against nothing — measured:
 * `effort: 'bogus'` returns 200, and `effort: 'none'` still produces reasoning
 * tokens. Only `thinking.type` is validated (the vendor's own error names its
 * variants: `adaptive`, `enabled`, `disabled`). So an effort sent on this wire
 * is a parameter accepted and discarded, which is the one thing a driver must
 * not do quietly.
 *
 * The vendor's Anthropic-format endpoint does take `reasoning.effort`. A
 * driver built on that wire could honour this; this one is built on Chat
 * Completions and says so.
 *
 * @deprecated The driver now carries effort on `reasoning_effort`, the field
 * the vendor's Chat Completions reference documents (the field measured here
 * earlier was `thinking.effort`, which the vendor never defined). Nothing in
 * this package calls it any more; use {@link resolveDeepSeekEffort}.
 */
export function assertEffortUnsupported(params: ChatCompletionParams): void {
	if (params.effort === undefined) return
	throw new Error(
		`DeepSeekProvider: \`effort\` is not carried by this endpoint. The vendor's Chat Completions wire validates \`thinking.type\` and ignores any effort sent beside it, so passing one through would change nothing and report success. Use \`thinking: { type: 'adaptive' | 'enabled' | 'disabled' }\` to steer this driver.`,
	)
}

/** The effort levels the vendor's pages list, in the order they rank. */
const VENDOR_EFFORT_ORDER = ['low', 'high', 'max'] as const
type VendorEffort = (typeof VENDOR_EFFORT_ORDER)[number]

/** The menu used until the models endpoint says otherwise (levels low, high, max; default high). */
const DEFAULT_EFFORT_LEVELS: readonly VendorEffort[] = VENDOR_EFFORT_ORDER
const DEFAULT_EFFORT: VendorEffort = 'high'

/**
 * The vendor's own mapping of Namzu's wider vocabulary onto what it accepts
 * (https://api-docs.deepseek.com/guides/thinking_mode, "effort mapping").
 */
const VENDOR_EFFORT_ALIASES: Readonly<Record<Exclude<ReasoningEffort, 'none'>, VendorEffort>> = {
	minimal: 'low',
	low: 'low',
	medium: 'high',
	high: 'high',
	xhigh: 'high',
	max: 'max',
	ultra: 'max',
}

export interface DeepSeekEffortResolution {
	/** `none` turns thinking off; otherwise the level sent as `reasoning_effort`. */
	readonly level: VendorEffort | 'none'
	/** True when the level asked for is not the level sent. */
	readonly mapped: boolean
}

/**
 * Turn a requested effort into the one this model offers.
 *
 * `none` is thinking off. A level the model offers is sent as is. Any other
 * level goes through the vendor's documented mapping (`medium` and `xhigh`
 * to `high`, `minimal` to `low`, `ultra` to `max`); if the model's menu lacks
 * that target, the nearest offered level is used, the lower one on a tie, and
 * `mapped` says so. It never throws: a level this model does not offer must
 * degrade to its neighbour rather than fail a run that asked for more thought.
 */
export function resolveDeepSeekEffort(
	requested: ReasoningEffort,
	offered: readonly string[] = DEFAULT_EFFORT_LEVELS,
): DeepSeekEffortResolution {
	if (requested === 'none') return { level: 'none', mapped: false }
	const menu = VENDOR_EFFORT_ORDER.filter((level) => offered.includes(level))
	if (menu.length === 0) return { level: VENDOR_EFFORT_ALIASES[requested], mapped: true }
	if ((menu as readonly string[]).includes(requested)) {
		return { level: requested as VendorEffort, mapped: false }
	}
	const target = VENDOR_EFFORT_ALIASES[requested]
	const wanted = VENDOR_EFFORT_ORDER.indexOf(target)
	let best: VendorEffort = menu[0] as VendorEffort
	let bestDistance = Number.POSITIVE_INFINITY
	for (const level of menu) {
		const distance = Math.abs(VENDOR_EFFORT_ORDER.indexOf(level) - wanted)
		if (distance < bestDistance) {
			best = level
			bestDistance = distance
		}
	}
	return { level: best, mapped: true }
}

/**
 * Adapter-private state for one completed reasoning response.
 *
 * The route is repeated inside the opaque envelope rather than trusted from
 * `AssistantMessage.source`: durable content is authoritative, and native
 * metadata is used only after the two independent records agree.
 */
interface DeepSeekReplayState {
	readonly kind: 'namzu-deepseek-reasoning'
	readonly version: 1
	readonly route: ProviderRoute
	readonly reasoningContent: string
}

function sameRoute(left: ProviderRoute, right: ProviderRoute): boolean {
	return (
		left.providerId === right.providerId &&
		left.model === right.model &&
		left.chainIndex === right.chainIndex
	)
}

function resolveDeepSeekRoute(model: string, candidate: ProviderRoute | undefined): ProviderRoute {
	if (candidate === undefined) return { providerId: 'deepseek', model, chainIndex: 0 }
	if (
		candidate.providerId !== 'deepseek' ||
		candidate.model !== model ||
		!Number.isSafeInteger(candidate.chainIndex) ||
		candidate.chainIndex < 0
	) {
		throw new Error(
			'DeepSeekProvider: providerRoute must name this provider, the requested model, and a non-negative integer chainIndex.',
		)
	}
	return candidate
}

function isDeepSeekReplayState(value: unknown): value is DeepSeekReplayState {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const state = value as Record<string, unknown>
	const route = state.route
	return (
		state.kind === 'namzu-deepseek-reasoning' &&
		state.version === 1 &&
		typeof state.reasoningContent === 'string' &&
		state.reasoningContent.length > 0 &&
		typeof route === 'object' &&
		route !== null &&
		!Array.isArray(route) &&
		typeof (route as Record<string, unknown>).providerId === 'string' &&
		typeof (route as Record<string, unknown>).model === 'string' &&
		Number.isSafeInteger((route as Record<string, unknown>).chainIndex) &&
		((route as Record<string, unknown>).chainIndex as number) >= 0
	)
}

function durableDeepSeekReasoning(
	reasoning: readonly ReasoningBlock[] | undefined,
): string | undefined {
	if (!reasoning || reasoning.length === 0) return undefined
	if (
		reasoning.some(
			(block) =>
				block.type !== 'thinking' ||
				typeof block.text !== 'string' ||
				block.signature !== undefined ||
				block.encrypted !== undefined,
		)
	) {
		return undefined
	}
	const text = reasoning.map((block) => block.text as string).join('')
	return text.length > 0 ? text : undefined
}

/**
 * Restore `reasoning_content` only from a validated same-route envelope.
 *
 * The vendor's rule: with tool calls in play, an assistant turn's native
 * reasoning must be echoed on later turns. Matching provider/model names are
 * not enough: state can come from another chain member or another adapter
 * format, and legacy messages carry no proof at all.
 *
 * Measured note, because it matters to anyone debugging this: as of
 * 2026-08-17 omitting the replay does NOT produce the documented 400 on either
 * `deepseek-v4-flash` or `deepseek-v4-pro`. The rule is still followed, because
 * a contract the vendor states and does not currently enforce is a contract
 * that can start being enforced in any release.
 */
function replayReasoning(
	message: Extract<ChatCompletionParams['messages'][number], { role: 'assistant' }>,
	targetRoute: ProviderRoute,
): string | undefined {
	const source = message.source
	if (!source || source.type !== 'model' || !sameRoute(source, targetRoute)) return undefined
	const state = source.replayState
	if (!isDeepSeekReplayState(state) || !sameRoute(state.route, source)) return undefined
	const durable = durableDeepSeekReasoning(message.reasoning)
	return durable !== undefined && durable === state.reasoningContent ? durable : undefined
}

export function toDeepSeekMessages(
	messages: ChatCompletionParams['messages'],
	targetRoute: ProviderRoute,
): ChatCompletionMessageParam[] {
	assertDeepSeekRichContent(messages, targetRoute.model)

	type ImagePart = { type: 'image_url'; image_url: { url: string } }
	type UserPart = { type: 'text'; text: string } | ImagePart
	const imagePart = (image: ImageAttachment): ImagePart => ({
		type: 'image_url',
		image_url: { url: `data:${image.mediaType};base64,${image.data}` },
	})
	const wire: ChatCompletionMessageParam[] = []
	let pendingToolImages: ImagePart[] = []
	const flushToolImages = (): void => {
		if (pendingToolImages.length === 0) return
		wire.push({
			role: 'user',
			content: [
				{ type: 'text', text: 'Attached image(s) from tool result:' },
				...pendingToolImages,
			],
		})
		pendingToolImages = []
	}

	for (const msg of messages) {
		if (msg.role !== 'tool') flushToolImages()
		if (msg.role === 'system') {
			wire.push({ role: 'system', content: msg.content })
			continue
		}
		if (msg.role === 'user') {
			if (!msg.attachments || msg.attachments.length === 0) {
				wire.push({ role: 'user', content: msg.content })
				continue
			}
			const content: UserPart[] = []
			if (msg.content.length > 0) content.push({ type: 'text', text: msg.content })
			for (const attachment of msg.attachments) {
				// The preflight above proves these are inline images. This local check
				// keeps the narrowing explicit instead of casting a public union.
				if (attachment.type === 'stored' || attachment.type === 'document') continue
				content.push(imagePart(attachment))
			}
			wire.push({ role: 'user', content })
			continue
		}
		if (msg.role === 'tool') {
			const { text, images } = splitToolResult(msg.content)
			wire.push({
				role: 'tool',
				content: text || '(no output)',
				tool_call_id: msg.toolCallId,
			})
			pendingToolImages.push(...images.map(imagePart))
			continue
		}
		// The endpoint rejects an assistant message that has neither content nor
		// tool calls ("content or tool_calls must be set"), and `reasoning_content`
		// does not count. An empty reply (the model produced only reasoning, or
		// was cut off) has no wire form: leave it out rather than invent filler
		// text. Only a message with no tool calls can be skipped, so every tool
		// result still follows the assistant entry that made its call; the
		// stored history, reasoning included, is untouched.
		const hasToolCalls = 'toolCalls' in msg && msg.toolCalls && msg.toolCalls.length > 0
		if (!msg.content && !hasToolCalls) continue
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
		const replayed = replayReasoning(msg, targetRoute)
		if (replayed !== undefined) {
			;(assistant as { reasoning_content?: string }).reasoning_content = replayed
		}
		wire.push(assistant)
	}
	flushToolImages()
	return wire
}

function splitToolResult(content: ToolResultContent): {
	readonly text: string
	readonly images: readonly ImageAttachment[]
} {
	const text: string[] = []
	const images: ImageAttachment[] = []
	for (const block of toToolResultBlocks(content)) {
		if (block.type === 'text') text.push(block.text)
		else if (block.type === 'image') images.push(block)
	}
	return { text: text.join('\n'), images }
}

/**
 * Refuse every rich-content shape this exact model/wire cannot represent.
 *
 * This runs before the request object is built, so a text model never sees an
 * image data URL and a document never reaches a wire that would silently drop
 * it. Stored user refs should have been resolved by the SDK attachment store;
 * accepting one here would serialize a reference rather than its bytes.
 */
function assertDeepSeekRichContent(
	messages: ChatCompletionParams['messages'],
	model: string,
): void {
	let hasImage = false
	const acceptImage = (mediaType: string): void => {
		if (!IMAGE_MEDIA_TYPES.has(mediaType)) {
			throw new Error(
				`DeepSeekProvider: image type '${mediaType}' is not supported. Use image/png, image/jpeg, image/webp, or image/gif.`,
			)
		}
		hasImage = true
	}
	for (const message of messages) {
		if (message.role === 'user') {
			for (const attachment of message.attachments ?? []) {
				if (attachment.type === 'stored') {
					throw new Error(
						'DeepSeekProvider: an unresolved stored attachment reached the driver. Configure an AttachmentStore so Namzu can resolve its bytes before the model request.',
					)
				}
				if (attachment.type === 'document') {
					throw new Error(
						'DeepSeekProvider: this Chat Completions driver does not support document input. Route the turn to a document-capable provider.',
					)
				}
				acceptImage(attachment.mediaType)
			}
			continue
		}
		if (message.role !== 'tool') continue
		for (const block of toToolResultBlocks(message.content)) {
			if (block.type === 'document') {
				throw new Error(
					'DeepSeekProvider: this Chat Completions driver does not support document tool results. Route the turn to a document-capable provider.',
				)
			}
			if (block.type === 'image') acceptImage(block.mediaType)
		}
	}
	if (hasImage && !IMAGE_MODELS.has(model)) {
		throw new Error(
			`DeepSeekProvider: model '${model}' does not accept image input. Select '${CURRENT_FLASH_MODEL}' or remove the images.`,
		)
	}
}

interface VendorLimits {
	readonly contextWindow?: number
	readonly maxOutputTokens?: number
	/** `effort.supported_levels` and `effort.default_level` from the models endpoint. */
	readonly effortLevels?: readonly string[]
	readonly effortDefault?: string
}

const positiveInteger = (value: unknown): number | undefined =>
	typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined

/** `context_window` and `max_output_tokens` on a models-endpoint entry, when present and sane. */
function readVendorLimits(entries: readonly unknown[]): Map<string, VendorLimits> {
	const out = new Map<string, VendorLimits>()
	for (const entry of entries) {
		if (typeof entry !== 'object' || entry === null) continue
		const record = entry as Record<string, unknown>
		if (typeof record.id !== 'string') continue
		const contextWindow = positiveInteger(record.context_window)
		const maxOutputTokens = positiveInteger(record.max_output_tokens)
		const effort =
			typeof record.effort === 'object' && record.effort !== null
				? (record.effort as Record<string, unknown>)
				: undefined
		const effortLevels = Array.isArray(effort?.supported_levels)
			? (effort.supported_levels as unknown[]).filter(
					(level): level is string => typeof level === 'string',
				)
			: undefined
		const effortDefault =
			typeof effort?.default_level === 'string' ? effort.default_level : undefined
		if (
			contextWindow === undefined &&
			maxOutputTokens === undefined &&
			(effortLevels === undefined || effortLevels.length === 0)
		)
			continue
		out.set(record.id, {
			...(contextWindow !== undefined ? { contextWindow } : {}),
			...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
			...(effortLevels !== undefined && effortLevels.length > 0 ? { effortLevels } : {}),
			...(effortDefault !== undefined ? { effortDefault } : {}),
		})
	}
	return out
}

function isKnownModel(model: string): boolean {
	return KNOWN_MODELS.some((candidate) => candidate.id === model)
}

function inputModalitiesFor(model: string): readonly ModelInputModality[] | undefined {
	return KNOWN_MODELS.find((candidate) => candidate.id === model)?.inputModalities
}

export function toDeepSeekTools(params: ChatCompletionParams): ChatCompletionTool[] | undefined {
	if (!params.tools || params.tools.length === 0) return undefined
	// No `strict` branch: `enforceToolInputSchema` names tools whose schema
	// should be enforced rather than suggested, and this wire has no field for
	// it. Setting `strict: true` here would be accepted and ignored — the same
	// defect `assertEffortUnsupported` refuses above — so the flag is left to
	// the kernel's own post-call Zod validation, which runs either way.
	return params.tools.map((t) => ({
		type: 'function' as const,
		function: {
			name: t.function.name,
			description: t.function.description ?? '',
			parameters: (t.function.parameters ?? {}) as Record<string, unknown>,
		},
	}))
}

/**
 * Bound the silence between events. The vendor timeout clears once headers arrive, so a body
 * that stalls after the first delta would otherwise wait on the turn watchdog alone.
 */
async function* withStreamIdleTimeout<T>(
	source: AsyncIterable<T>,
	idleMs: number | undefined,
	abort: () => void,
): AsyncGenerator<T> {
	if (idleMs === undefined || !Number.isFinite(idleMs) || idleMs <= 0) {
		yield* source
		return
	}
	const iter = source[Symbol.asyncIterator]()
	try {
		for (;;) {
			let timer: ReturnType<typeof setTimeout> | undefined
			const idle = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					abort()
					reject(
						new ProviderRequestError({
							kind: 'network',
							providerId: 'deepseek',
							detail: `the stream was idle for ${Math.round(idleMs / 1000)}s, so the request was aborted`,
						}),
					)
				}, idleMs)
			})
			let result: IteratorResult<T>
			try {
				result = await Promise.race([iter.next(), idle])
			} finally {
				clearTimeout(timer)
			}
			if (result.done) return
			yield result.value
		}
	} finally {
		void iter.return?.()?.catch?.(() => undefined)
	}
}

export class DeepSeekProvider implements LLMProvider {
	readonly id = 'deepseek'
	readonly name = 'DeepSeek'
	readonly capabilities = DEEPSEEK_CAPABILITIES

	private client: OpenAI
	private readonly apiKey: string
	private readonly baseURL: string | undefined
	private defaultModel?: string
	private samplingMode: 'refuse' | 'ignore'
	private vendorLimits: Promise<Map<string, VendorLimits>> | undefined
	private readonly documentedLimits: boolean

	constructor(config: DeepSeekConfig) {
		if (!config.apiKey) {
			throw new Error('DeepSeek API key is required. Set DEEPSEEK_API_KEY env variable.')
		}
		const clientOptions: ConstructorParameters<typeof OpenAI>[0] = {
			apiKey: config.apiKey,
			baseURL: config.baseURL ?? DEFAULT_BASE_URL,
		}
		if (config.timeout !== undefined) clientOptions.timeout = config.timeout
		if (config.maxRetries !== undefined) clientOptions.maxRetries = config.maxRetries
		clientOptions.defaultHeaders = {
			...attributionHeaders(),
			...(config.defaultHeaders ?? {}),
		}

		this.client = new OpenAI(clientOptions)
		this.apiKey = config.apiKey
		this.baseURL = config.baseURL
		this.defaultModel = config.model
		this.documentedLimits = isVendorBaseUrl(config.baseURL)
		this.samplingMode = config.samplingInThinkingMode ?? 'refuse'
	}

	private resolveModel(params: ChatCompletionParams): string {
		const model = params.model || this.defaultModel
		if (!model) {
			throw new Error(
				'DeepSeekProvider: model is required. Pass `model` in config or on the chat call.',
			)
		}
		return model
	}

	/** Last models-endpoint answer, once a turn has fetched it; the sync menus read this. */
	private vendorSnapshot: Map<string, VendorLimits> | undefined

	/** Only the models this driver sends images to read them; the rest are text-only. */
	supportsImageInputFor(model: string): boolean {
		return IMAGE_MODELS.has(model)
	}

	/** The model to select when `model` reads text only. */
	imageModelFor(model: string): string | undefined {
		return IMAGE_MODELS.has(model) ? undefined : CURRENT_FLASH_MODEL
	}

	/**
	 * `none` (thinking off) plus the levels the models endpoint lists for the
	 * model, or the vendor's documented low, high and max until it has been read.
	 */
	reasoningEffortLevelsFor(model: string): readonly ReasoningEffort[] {
		const listed = this.vendorSnapshot?.get(model)?.effortLevels
		const levels = VENDOR_EFFORT_ORDER.filter((level) =>
			(listed ?? DEFAULT_EFFORT_LEVELS).includes(level),
		)
		return ['none', ...(levels.length > 0 ? levels : DEFAULT_EFFORT_LEVELS)]
	}

	/** The level a request without one runs at: the endpoint's `default_level`, else `high`. */
	reasoningEffortDefaultFor(model: string): ReasoningEffort {
		const stated = this.vendorSnapshot?.get(model)?.effortDefault
		return stated !== undefined && (VENDOR_EFFORT_ORDER as readonly string[]).includes(stated)
			? (stated as ReasoningEffort)
			: DEFAULT_EFFORT
	}

	/**
	 * Whether a forced tool choice would be taken: only with thinking off.
	 * Uses the request path's own rule (see {@link deepseekAcceptsForcedToolChoice}).
	 */
	acceptsForcedToolChoiceFor(
		_model: string,
		thinking?: ThinkingConfig,
		effort?: ReasoningEffort,
	): boolean {
		return deepseekAcceptsForcedToolChoice(thinking, effort)
	}

	async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
		params.signal?.throwIfAborted()
		const model = this.resolveModel(params)
		const providerRoute = resolveDeepSeekRoute(model, params.providerRoute)
		assertSamplingUsable(params, this.samplingMode)
		assertForcedToolChoiceAccepted(params)
		const thinkingOn = thinkingEnabled(params.thinking, params.effort)

		const sampling = thinkingOn
			? {}
			: {
					temperature: params.temperature,
					top_p: params.topP,
					frequency_penalty: params.frequencyPenalty,
					presence_penalty: params.presencePenalty,
				}

		// Built as its own object so `stream: true` keeps its literal type and the
		// SDK's streaming overload is the one selected. Casting the whole
		// argument — the obvious way to smuggle `thinking` past a type that does
		// not know about it — widens `stream` to `boolean` and the call resolves
		// to the non-streaming overload, whose result has no async iterator.
		const body = {
			model,
			messages: toDeepSeekMessages(params.messages, providerRoute),
			stream: true as const,
			stream_options: { include_usage: true },
			tools: toDeepSeekTools(params),
			tool_choice: formatToolChoice(params.toolChoice),
			max_tokens: params.maxTokens,
			stop: params.stop,
			response_format: params.responseFormat,
			...sampling,
		}

		// Sent only when the caller said something. Absent means the vendor's own
		// default, which is thinking ON — see `thinkingEnabled`. The three
		// variants are the vendor's, and they are the same three the SDK's
		// `ThinkingConfig` declares, so this is a rename and not a mapping.
		//
		// Cast back to `typeof body` rather than to the SDK's parameter type: the
		// extra key rides along at runtime, and the literal `stream: true`
		// survives, which is what keeps the streaming overload selected.
		//
		// Effort rides on `reasoning_effort`, a sibling of `thinking`. An explicit
		// `thinking.type` wins at the vendor, so `disabled` sends no level, and
		// `none` is sent as `thinking: disabled` so the switch does not depend on
		// that precedence. A level the model does not offer is mapped before it
		// is sent (see `resolveDeepSeekEffort`).
		const offered = this.vendorSnapshot?.get(model)?.effortLevels
		const resolved =
			params.effort !== undefined ? resolveDeepSeekEffort(params.effort, offered) : undefined
		const thinkingField =
			params.thinking?.type === 'disabled' || resolved?.level === 'none'
				? { type: 'disabled' as const }
				: params.thinking
					? { type: params.thinking.type }
					: undefined
		const effortField =
			resolved !== undefined && resolved.level !== 'none' && thinkingField?.type !== 'disabled'
				? { reasoning_effort: resolved.level }
				: {}
		const withThinking = {
			...body,
			...(thinkingField ? { thinking: thinkingField } : {}),
			...effortField,
		} as typeof body

		let stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>
		try {
			const pending = this.client.chat.completions.create(withThinking, {
				signal: params.signal,
			})
			if (typeof pending.withResponse === 'function') {
				const { data, response } = await pending.withResponse()
				const checked = await eventStreamResponse(response, 'deepseek')
				// Read raw SSE events because the vendor JSON parser can log the frame.
				stream = withStreamIdleTimeout(
					decodeJsonEventStream<OpenAI.Chat.Completions.ChatCompletionChunk>(
						_iterSSEMessages(checked, data.controller),
						'deepseek',
					),
					this.client.timeout,
					() => data.controller.abort(),
				)
			} else {
				stream = await pending
			}
		} catch (err) {
			params.signal?.throwIfAborted()
			if (isProviderRequestError(err)) throw err
			throw providerVendorError({ providerId: 'deepseek', error: err })
		}

		// One reasoning block per turn on this wire: the vendor streams
		// `reasoning_content` as a flat run of deltas with no index and no
		// block boundaries, so index 0 is the whole of it rather than a guess.
		let reasoningOpen = false
		let reasoningContent = ''
		let replayStateEmitted = false
		// A choice reported why it stopped; a stream that closes without one was
		// cut by the connection.
		let finished = false

		try {
			for await (const chunk of stream) {
				params.signal?.throwIfAborted()
				if (!Array.isArray(chunk?.choices) && !chunk?.usage)
					throw providerStreamError('deepseek', chunk)
				try {
					const choice = chunk.choices?.[0]
					const delta = choice?.delta as
						| {
								content?: string | null
								reasoning_content?: string | null
								tool_calls?: unknown[]
						  }
						| undefined

					const toolCalls = (
						delta?.tool_calls as
							| Array<{
									index: number
									id?: string
									type?: 'function'
									function?: { name?: string; arguments?: string }
							  }>
							| undefined
					)?.map((tc) => ({
						index: tc.index,
						id: tc.id,
						type: tc.type,
						function: tc.function
							? { name: tc.function.name, arguments: tc.function.arguments }
							: undefined,
					}))

					const reasoningText = delta?.reasoning_content
					const finishReason = choice?.finish_reason
						? mapFinishReason(choice.finish_reason)
						: undefined
					const usage = chunk.usage ? parseUsage(chunk.usage as RawDeepSeekUsage) : undefined
					if (finishReason) finished = true

					if (reasoningText) {
						reasoningOpen = true
						reasoningContent += reasoningText
						yield {
							id: chunk.id,
							delta: {
								reasoning: { index: 0, type: 'thinking', text: reasoningText },
							},
						}
					}

					// The block closes when content or a tool call starts, which is
					// the only boundary this wire gives. Without it a consumer's
					// reasoning pane never receives `done` and stays open for the
					// life of the run.
					const contentStarting =
						(delta?.content !== undefined && delta.content !== null) ||
						(toolCalls !== undefined && toolCalls.length > 0)
					if (reasoningOpen && contentStarting) {
						reasoningOpen = false
						yield {
							id: chunk.id,
							delta: { reasoning: { index: 0, done: true } },
						}
					}

					const hasDelta =
						(delta?.content !== undefined && delta.content !== null) ||
						(toolCalls !== undefined && toolCalls.length > 0)
					if (!hasDelta && !finishReason && !usage) continue

					const replayState =
						!replayStateEmitted && finishReason && reasoningContent.length > 0
							? ({
									kind: 'namzu-deepseek-reasoning',
									version: 1,
									route: providerRoute,
									reasoningContent,
								} satisfies DeepSeekReplayState)
							: undefined
					if (replayState !== undefined) replayStateEmitted = true

					yield {
						id: chunk.id,
						...(replayState !== undefined ? { replayState } : {}),
						delta: { content: delta?.content ?? undefined, toolCalls },
						finishReason,
						...(finishReason === 'content_filter' ? { refusal: {} } : {}),
						usage,
					}
				} catch (parseErr) {
					if (isProviderRequestError(parseErr)) throw parseErr
					throw new ProviderRequestError({
						kind: 'server',
						providerId: 'deepseek',
						detail: 'the provider stream returned malformed data',
					})
				}
			}
			params.signal?.throwIfAborted()
			if (!finished) {
				throw new ProviderRequestError({
					kind: 'network',
					providerId: 'deepseek',
					detail: 'the connection closed before the response finished',
				})
			}
			// A turn that was all reasoning and no content — the model thought
			// and then stopped — still has to close its block.
			if (reasoningOpen) {
				yield {
					id: 'deepseek-reasoning-close',
					delta: { reasoning: { index: 0, done: true } },
				}
			}
		} catch (err) {
			params.signal?.throwIfAborted()
			if (isProviderRequestError(err)) throw err
			throw providerVendorError({ providerId: 'deepseek', error: err })
		}
	}

	/**
	 * What the vendor's models endpoint says about each model it lists. The
	 * endpoint may leave `context_window` and `max_output_tokens` out (both are
	 * optional there), so an absent field is simply not an answer. A failed
	 * request is not cached: the next turn asks again.
	 */
	private fetchVendorLimits(signal?: AbortSignal): Promise<Map<string, VendorLimits>> {
		if (this.vendorLimits) return this.vendorLimits
		const request = this.client.models.list(signal ? { signal } : undefined).then((page) => {
			const limits = readVendorLimits(page.data)
			this.vendorSnapshot = limits
			return limits
		})
		this.vendorLimits = request
		request.catch(() => {
			if (this.vendorLimits === request) this.vendorLimits = undefined
		})
		return request
	}

	/**
	 * The window the runtime measures compaction against: what the vendor's
	 * models endpoint reports for the id when it reports one, else the
	 * documented limit of a model this driver lists, else `undefined` rather
	 * than a guess, which leaves the SDK's table to answer for it. The vendor
	 * answers first and the built-in table is only the fallback.
	 */
	async resolveContextWindow(model: string, signal?: AbortSignal): Promise<number | undefined> {
		signal?.throwIfAborted()
		let reported: number | undefined
		try {
			reported = (await this.fetchVendorLimits(signal)).get(model)?.contextWindow
		} catch {
			// The listing is a refinement; a turn must not fail because it is down.
			signal?.throwIfAborted()
		}
		return (
			reported ?? (this.documentedLimits && isKnownModel(model) ? CONTEXT_WINDOW_TOKENS : undefined)
		)
	}

	/**
	 * The account balance, from one GET of the vendor's balance endpoint. Asked only of the vendor's
	 * own host (the key is never sent elsewhere), and any failure or unexpected body is "not
	 * reported", never a zero.
	 */
	async readLimits(signal?: AbortSignal): Promise<ProviderLimits | undefined> {
		if (!isVendorBaseUrl(this.baseURL)) return undefined
		try {
			const response = await fetch(new URL('/user/balance', this.baseURL ?? DEFAULT_BASE_URL), {
				headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
				...(signal ? { signal } : {}),
			})
			if (!response.ok) return undefined
			return parseBalance(await response.json(), Date.now())
		} catch {
			return undefined
		}
	}

	async probeCredential(signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted()
		await this.client.models.list(signal ? { signal } : undefined)
		signal?.throwIfAborted()
	}

	async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
		signal?.throwIfAborted()
		const page = await this.client.models.list(signal ? { signal } : undefined)
		signal?.throwIfAborted()
		const models = new Map<string, { id: string; name: string }>()
		for (const model of page.data) models.set(model.id, { id: model.id, name: model.id })
		const vendor = readVendorLimits(page.data)
		// The preview model is part of the source adapter's verified default
		// catalogue but may lag the account listing endpoint. A successful list
		// therefore augments rather than erases the known selectable catalogue.
		for (const model of KNOWN_MODELS) {
			models.set(model.id, { id: model.id, name: model.name })
		}
		return [...models.values()].map((model) => {
			const inputModalities = inputModalitiesFor(model.id)
			const known = this.documentedLimits && isKnownModel(model.id)
			const reported = vendor.get(model.id)
			const contextWindow = reported?.contextWindow ?? (known ? CONTEXT_WINDOW_TOKENS : undefined)
			const maxOutputTokens = reported?.maxOutputTokens ?? (known ? MAX_OUTPUT_TOKENS : undefined)
			return {
				...model,
				...(contextWindow !== undefined ? { contextWindow } : {}),
				...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
				...(inputModalities !== undefined ? { inputModalities } : {}),
				supportsToolUse: true,
				supportsStreaming: true,
			}
		})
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

/** Classify an SSE error using structured fields without attaching its payload. */
function providerStreamError(providerId: string, payload: unknown): ProviderRequestError {
	const fields = payload as { code?: unknown; status?: unknown; type?: unknown } | null
	const throttled = [fields?.code, fields?.status, fields?.type].some(
		(value) =>
			value === 429 ||
			value === '429' ||
			value === 'rate_limit_error' ||
			value === 'rate_limit_exceeded',
	)
	return new ProviderRequestError({ kind: throttled ? 'throttle' : 'server', providerId })
}

/** Decode JSON SSE frames without logging parser errors or keeping the raw payload. */
async function* decodeJsonEventStream<T>(
	events: AsyncIterable<{ event: string | null; data: string }>,
	providerId: string,
): AsyncGenerator<T> {
	for await (const { event, data } of events) {
		if (data === '[DONE]') return
		let parsed: unknown
		try {
			parsed = JSON.parse(data)
		} catch {
			throw new ProviderRequestError({
				kind: 'server',
				providerId,
				detail: 'the provider stream returned malformed JSON',
			})
		}
		const payload = parsed as { error?: unknown } | null
		if (payload?.error || event === 'error') {
			throw providerStreamError(providerId, payload?.error ?? payload)
		}
		yield parsed as T
	}
}
