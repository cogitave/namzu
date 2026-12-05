import { execFileSync } from 'node:child_process'
import Anthropic from '@anthropic-ai/sdk'
import { Stream } from '@anthropic-ai/sdk/core/streaming'
import type {
	ChatCompletionParams,
	ChatCompletionResponse,
	Citation,
	LLMProvider,
	ModelInfo,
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
	assertStrictSchema,
	isProviderRequestError,
	modelVersionAtLeast,
	providerVendorError,
	toSchemaDialect,
	toolResultToText,
} from '@namzu/sdk'
import { attributionHeaders } from '@namzu/sdk'
import { assertFastModeAccepted, fastModeBeta } from './fast-mode.js'
import { parseUnifiedLimits } from './limits.js'
import { refusalFallbackFromList } from './refusal-fallback.js'
import { SearchBlocks, restoreSearch } from './search-replay.js'
import {
	COMPATIBLE_ENDPOINT,
	MODEL_ID_GRAMMAR,
	resolveEffort,
	resolveThinkingBody,
	resolveThinkingCapability,
} from './thinking-capability.js'
import { assertForcedToolChoiceAccepted, forcedToolChoiceAccepted } from './tool-choice.js'
import type { AnthropicConfig } from './types.js'

// Floor for `max_tokens` when neither the request nor the provider
// config supplied one. Anthropic's API requires the field, so we cannot
// truly omit it — but 4096 (the original SDK example default) is far
// below what Sonnet 4.6 / Opus 4.7 natively emit, and would silently
// clip 20k-word documents. 64k is the canonical "long output" budget
// these models advertise; the model still stops at its own native
// ceiling, so passing 64k just means "don't bound below the model".
const DEFAULT_MAX_TOKENS = 64_000
const DEFAULT_TIMEOUT_MS = 120_000
/**
 * How many times one turn is resumed after the service pauses a server tool,
 * before it is reported unfinished. The service's own limit per request is ten
 * sampling iterations, so five resumptions is generous and still bounded.
 */
const MAX_PAUSE_CONTINUATIONS = 5

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 0

// Claude Code OAuth tokens are scoped to Claude Code usage. Anthropic
// authorizes them only when three signals are all present, else 401:
//   1. the OAuth beta headers,
//   2. a `claude-code/<version>` user-agent (version validated server-side),
//   3. the CLI application marker,
//   4. a system prompt whose first block is the Claude Code identity line.
const OAUTH_BETAS = 'claude-code-20250219,oauth-2025-04-20'
const CLAUDE_CODE_SYSTEM_PREFIX = "You are Claude Code, Anthropic's official CLI for Claude."
const CLAUDE_CODE_VERSION_FALLBACK = '2.1.74'

/**
 * Is this the vendor's own endpoint? An absent `baseURL` is. The subscription
 * identity (beta flags, tool user-agent, identity system block) only means
 * anything there. A caller that points the driver at a compatible third-party
 * service says so with `compatibleEndpoint`; this is the hostname test it can
 * use to decide.
 */
export function isVendorEndpoint(baseURL: string | undefined): boolean {
	if (!baseURL) return true
	try {
		return new URL(baseURL).hostname === 'api.anthropic.com'
	} catch {
		return false
	}
}

let claudeCodeVersionCache: string | null = null
function detectClaudeCodeVersion(): string {
	if (claudeCodeVersionCache !== null) return claudeCodeVersionCache
	for (const bin of ['claude', 'claude-code']) {
		try {
			const out = execFileSync(/* turbopackIgnore: true */ bin, ['--version'], {
				encoding: 'utf8',
				timeout: 5_000,
				stdio: ['ignore', 'pipe', 'ignore'],
			})
				.trim()
				.split(/\s+/)[0]
			if (out && /^\d/.test(out)) {
				claudeCodeVersionCache = out
				return out
			}
		} catch {
			// try next binary
		}
	}
	claudeCodeVersionCache = CLAUDE_CODE_VERSION_FALLBACK
	return CLAUDE_CODE_VERSION_FALLBACK
}

// --------------------------------------------------------------------------------------
// Message translation: @namzu/sdk → Anthropic Messages API
// --------------------------------------------------------------------------------------

/**
 * Anthropic prompt-cache breakpoint marker. A `cache_control` on a block
 * caches everything up to and including that block in the fixed render
 * order tools → system → messages (max 4 breakpoints per request).
 */
interface AnthropicCacheControl {
	type: 'ephemeral'
	/** Omitted for the service default (5 minutes). */
	ttl?: '1h'
}

/** The marker for one breakpoint. One lifetime is applied across the request. */
function cacheMarker(ttl: '5m' | '1h' | undefined): AnthropicCacheControl {
	return ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' }
}

const FIVE_MINUTES_MS = 300_000
const ONE_HOUR_MS = 3_600_000

interface AnthropicTextBlock {
	type: 'text'
	text: string
	cache_control?: AnthropicCacheControl
}

interface AnthropicToolUseBlock {
	type: 'tool_use'
	id: string
	name: string
	input: unknown
	cache_control?: AnthropicCacheControl
}

interface AnthropicToolResultBlock {
	type: 'tool_result'
	tool_use_id: string
	/** Text, or the blocks this wire accepts inside a tool result. */
	content: string | Array<AnthropicTextBlock | AnthropicImageBlock>
	cache_control?: AnthropicCacheControl
}

interface AnthropicImageBlock {
	type: 'image'
	source: { type: 'base64'; media_type: string; data: string }
	cache_control?: AnthropicCacheControl
}

interface AnthropicToolParam {
	name: string
	description: string
	input_schema: unknown
	strict?: boolean
	cache_control?: AnthropicCacheControl
}

/** Shape of an SDK `MessageAttachment` (read structurally to avoid coupling). */
/**
 * The attachment shape this driver reads, structurally.
 *
 * The `stored` member is not decoration. `msg` is CAST to a shape carrying
 * these, so widening `MessageAttachment` in the SDK does not reach this
 * file — the compiler checked the cast, not the source. Without the member
 * below, a stored attachment arriving here has `data: undefined`, and the
 * driver sends `data: undefined` to the API in a block it built happily.
 * The sibling OpenAI driver reads the real SDK type and was caught by the
 * type system; this one was not, and that difference is why the member is
 * spelled out rather than assumed.
 */
type AttachmentLike =
	| {
			readonly type?: 'image' | 'document'
			readonly data: string
			readonly mediaType: string
			readonly name?: string
			readonly citations?: boolean
	  }
	| {
			readonly type: 'stored'
			readonly ref: string
			readonly mediaType: string
			readonly name?: string
			readonly citations?: boolean
	  }

/**
 * A reasoning block in this provider's native history shape.
 *
 * The signature is cryptographic and verified upstream: a block echoed
 * back with its text edited, its signature dropped, or its order changed
 * is rejected, which fails the whole conversation rather than one block.
 * So this is a passthrough, never a re-render.
 */
interface AnthropicThinkingBlock {
	type: 'thinking' | 'redacted_thinking'
	thinking?: string
	signature?: string
	data?: string
	cache_control?: AnthropicCacheControl
}

type AnthropicReplayBlock =
	| { type: 'thinking'; thinking: string; signature: string }
	| { type: 'redacted_thinking'; data: string }

interface AnthropicReplayState {
	readonly kind: 'namzu-anthropic-reasoning'
	readonly version: 1
	readonly route: ProviderRoute
	readonly blocks: readonly AnthropicReplayBlock[]
}

interface AnthropicDocumentBlock {
	type: 'document'
	source: { type: 'base64'; media_type: string; data: string }
	title?: string
	citations?: { enabled: true }
	/** A document is the block most worth a breakpoint, being the largest. */
	cache_control?: AnthropicCacheControl
}

type AnthropicContentBlock =
	| AnthropicTextBlock
	| AnthropicToolUseBlock
	| AnthropicToolResultBlock
	| AnthropicImageBlock
	| AnthropicDocumentBlock
	| AnthropicThinkingBlock

interface AnthropicMessageParam {
	role: 'user' | 'assistant'
	content: string | AnthropicContentBlock[]
}

/**
 * System messages become a block array (one block per SystemMessage) so the
 * runtime's `cacheHint` segment boundaries survive into the request: the
 * PromptBuilder tags the static segment `'cache'` and the per-run dynamic
 * segment `'ephemeral'`. When caching is enabled, the LAST `'cache'`-tagged
 * block carries the `cache_control` breakpoint — everything up to it
 * (tools + static system) is cached; dynamic blocks after it are not.
 */
function extractSystem(
	messages: ChatCompletionParams['messages'],
	cachingEnabled: boolean,
	ttl?: '5m' | '1h',
): AnthropicTextBlock[] | undefined {
	const blocks: AnthropicTextBlock[] = []
	let lastCacheTagged: AnthropicTextBlock | undefined
	for (const msg of messages) {
		if (msg.role === 'system' && typeof msg.content === 'string' && msg.content.length > 0) {
			const block: AnthropicTextBlock = { type: 'text', text: msg.content }
			blocks.push(block)
			if (msg.cacheHint === 'cache') lastCacheTagged = block
		}
	}
	if (blocks.length === 0) return undefined
	if (cachingEnabled && lastCacheTagged) {
		lastCacheTagged.cache_control = cacheMarker(ttl)
	}
	return blocks
}

/**
 * Resolve the exact target member for this adapter call.
 */
function resolveAnthropicRoute(model: string, candidate: ProviderRoute | undefined): ProviderRoute {
	if (candidate === undefined) return { providerId: 'anthropic', model, chainIndex: 0 }
	if (
		candidate.providerId !== 'anthropic' ||
		candidate.model !== model ||
		!Number.isSafeInteger(candidate.chainIndex) ||
		candidate.chainIndex < 0
	) {
		throw new Error(
			'AnthropicProvider: providerRoute must name this provider, the requested model, and a non-negative integer chainIndex.',
		)
	}
	return candidate
}

function sameRoute(left: ProviderRoute, right: ProviderRoute): boolean {
	return (
		left.providerId === right.providerId &&
		left.model === right.model &&
		left.chainIndex === right.chainIndex
	)
}

function isAnthropicReplayState(value: unknown): value is AnthropicReplayState {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const state = value as Record<string, unknown>
	const route = state.route
	if (
		state.kind !== 'namzu-anthropic-reasoning' ||
		state.version !== 1 ||
		typeof route !== 'object' ||
		route === null ||
		Array.isArray(route) ||
		typeof (route as Record<string, unknown>).providerId !== 'string' ||
		typeof (route as Record<string, unknown>).model !== 'string' ||
		!Number.isSafeInteger((route as Record<string, unknown>).chainIndex) ||
		((route as Record<string, unknown>).chainIndex as number) < 0 ||
		!Array.isArray(state.blocks)
	) {
		return false
	}
	return state.blocks.every((value) => {
		if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
		const block = value as Record<string, unknown>
		return block.type === 'thinking'
			? typeof block.thinking === 'string' && typeof block.signature === 'string'
			: block.type === 'redacted_thinking' && typeof block.data === 'string'
	})
}

function durableAnthropicReasoning(
	reasoning: readonly ReasoningBlock[] | undefined,
): readonly AnthropicReplayBlock[] | undefined {
	if (!reasoning || reasoning.length === 0) return undefined
	const blocks: AnthropicReplayBlock[] = []
	for (const block of reasoning) {
		if (block.type === 'thinking') {
			if (
				typeof block.text !== 'string' ||
				typeof block.signature !== 'string' ||
				block.signature.length === 0 ||
				block.encrypted !== undefined
			) {
				return undefined
			}
			blocks.push({
				type: 'thinking',
				thinking: block.text,
				signature: block.signature,
			})
			continue
		}
		if (
			typeof block.encrypted !== 'string' ||
			block.encrypted.length === 0 ||
			block.text !== undefined ||
			block.signature !== undefined
		) {
			return undefined
		}
		blocks.push({ type: 'redacted_thinking', data: block.encrypted })
	}
	return blocks
}

function replayBlocksEqual(
	left: readonly AnthropicReplayBlock[],
	right: readonly AnthropicReplayBlock[],
): boolean {
	return (
		left.length === right.length &&
		left.every((block, index) => {
			const other = right[index]
			if (!other || block.type !== other.type) return false
			return block.type === 'thinking' && other.type === 'thinking'
				? block.thinking === other.thinking && block.signature === other.signature
				: block.type === 'redacted_thinking' &&
						other.type === 'redacted_thinking' &&
						block.data === other.data
		})
	)
}

/**
 * The reasoning blocks an assistant message may restore in native wire form.
 *
 * Durable reasoning alone is not authority to emit signed provider metadata.
 * The adapter-private envelope must be well-formed, agree with that durable
 * content, and belong to the exact target route. Otherwise the assistant text
 * and tool calls remain usable while native thinking is omitted.
 */
function replayReasoning(
	msg: Extract<ChatCompletionParams['messages'][number], { role: 'assistant' }>,
	targetRoute: ProviderRoute,
): AnthropicThinkingBlock[] {
	const source = msg.source
	if (!source || source.type !== 'model' || !sameRoute(source, targetRoute)) return []
	const state = source.replayState
	if (!isAnthropicReplayState(state) || !sameRoute(state.route, source)) return []
	const durable = durableAnthropicReasoning(msg.reasoning)
	if (!durable || !replayBlocksEqual(durable, state.blocks)) return []
	return state.blocks.map((block) => ({ ...block }))
}

/**
 * A tool result, in the richest form this wire accepts.
 *
 * The blocks used to be `JSON.stringify`d, so a screenshot reached the
 * model as a wall of quoted base64 — the one thing the SDK's own degrade
 * helper exists to avoid, and pure cost besides: the model paid for every
 * character and could read none of them. This wire carries image blocks in
 * a tool result natively, so they are sent as images.
 *
 * A document block still degrades to the named placeholder: tool results
 * on this wire take text and images, not documents, and inventing an image
 * block around a PDF would fail the request instead of the block.
 */
function toolResultContent(
	content: ToolResultContent | undefined,
): string | Array<AnthropicTextBlock | AnthropicImageBlock> {
	if (content === undefined) return ''
	if (typeof content === 'string') return content

	const blocks: Array<AnthropicTextBlock | AnthropicImageBlock> = []
	for (const block of content) {
		if (block.type === 'image') {
			blocks.push({
				type: 'image',
				source: {
					type: 'base64',
					media_type: block.mediaType,
					data: block.data,
				},
			})
			continue
		}
		const text = toolResultToText([block])
		if (text.length > 0) blocks.push({ type: 'text', text })
	}
	// An empty array is rejected upstream; an empty string is not.
	return blocks.length > 0 ? blocks : ''
}

function toAnthropicMessages(
	messages: ChatCompletionParams['messages'],
	targetRoute: ProviderRoute,
): { messages: AnthropicMessageParam[]; cacheEnd: number } {
	const out: AnthropicMessageParam[] = []
	let cacheEnd: number | undefined
	let pendingToolResults: AnthropicToolResultBlock[] = []

	const flushToolResults = () => {
		if (pendingToolResults.length > 0) {
			out.push({ role: 'user', content: pendingToolResults })
			pendingToolResults = []
		}
	}

	for (const msg of messages) {
		if (msg.role === 'system') continue
		if (
			msg.role === 'user' &&
			msg.source?.type === 'runtime-context' &&
			msg.source.kind === 'step-context'
		) {
			flushToolResults()
			cacheEnd ??= out.length
		}

		if (msg.role === 'assistant') {
			const restored = restoreSearch(msg, targetRoute)
			if (restored) {
				flushToolResults()
				out.push({
					role: 'assistant',
					content: restored as unknown as AnthropicContentBlock[],
				})
				continue
			}
		}
		if (msg.role === 'tool') {
			const toolMsg = msg as {
				toolCallId?: string
				content?: ToolResultContent
			}
			pendingToolResults.push({
				type: 'tool_result',
				tool_use_id: toolMsg.toolCallId ?? 'unknown',
				content: toolResultContent(toolMsg.content),
			})
			continue
		}

		flushToolResults()

		if (msg.role === 'assistant' && 'toolCalls' in msg && msg.toolCalls) {
			const blocks: AnthropicContentBlock[] = [...replayReasoning(msg, targetRoute)]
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
			// A turn with no text, no reasoning and no call has nothing to send.
			if (blocks.length > 0) out.push({ role: 'assistant', content: blocks })
			continue
		}

		// An assistant turn that reasoned replays those blocks even when it
		// called no tool: dropping them invalidates the turn upstream.
		const replayed = msg.role === 'assistant' ? replayReasoning(msg, targetRoute) : []
		// An empty assistant entry (a refused or interrupted reply) has no wire
		// form. It used to be serialised with `JSON.stringify(null)` and sent as
		// the literal text "null". Skip it rather than invent filler text; the
		// source history is untouched.
		if (
			msg.role === 'assistant' &&
			replayed.length === 0 &&
			(msg.content === null || msg.content === undefined || msg.content === '')
		)
			continue
		const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
		if (replayed.length > 0) {
			const trailing: AnthropicContentBlock[] =
				content.length > 0 ? [{ type: 'text', text: content }] : []
			out.push({ role: 'assistant', content: [...replayed, ...trailing] })
			continue
		}
		// User message with image attachments → multimodal content blocks
		// (text first, then each image as a base64 image block).
		const attachments = (msg as { attachments?: readonly AttachmentLike[] }).attachments
		if (msg.role === 'user' && attachments && attachments.length > 0) {
			const blocks: AnthropicContentBlock[] = []
			if (content.length > 0) blocks.push({ type: 'text', text: content })
			for (const att of attachments) {
				// A document is not an image with a different media type. It
				// used to be mapped as one, so a PDF went up as an image block
				// the API rejects — while the capability set claimed documents
				// were supported. The native block buys page structure, OCR,
				// and the citations the SDK contract already has a slot for.
				if (att.type === 'document') {
					blocks.push({
						type: 'document',
						source: {
							type: 'base64',
							media_type: att.mediaType,
							data: att.data,
						},
						...(att.name ? { title: att.name } : {}),
						// Opt-in: citations cost tokens, so they are requested
						// only when the caller asked to be able to check the
						// answer.
						...(att.citations ? { citations: { enabled: true as const } } : {}),
					})
					continue
				}
				if (att.type === 'stored') {
					// Unreachable through `query`, which resolves stored
					// attachments before a driver sees them. REFUSED rather than
					// skipped: a user message that silently lost its image has
					// the model answering about a picture it never saw, and
					// nothing in the transcript says why.
					throw new Error(
						`A stored attachment ("${att.ref}") reached the driver unresolved. Resolve it against the run's attachment store before sending.`,
					)
				}
				blocks.push({
					type: 'image',
					source: { type: 'base64', media_type: att.mediaType, data: att.data },
				})
			}
			out.push({ role: 'user', content: blocks })
			continue
		}
		out.push({
			role: msg.role === 'assistant' ? 'assistant' : 'user',
			content,
		})
	}

	flushToolResults()
	return { messages: out, cacheEnd: cacheEnd ?? out.length }
}

function toAnthropicTools(
	params: ChatCompletionParams,
	cachingEnabled: boolean,
	strictToolUseEnabled: boolean,
	ttl?: '5m' | '1h',
): AnthropicToolParam[] | undefined {
	if (!params.tools || params.tools.length === 0) return undefined
	const enforcedNames = new Set(params.enforceToolInputSchema ?? [])
	const tools: AnthropicToolParam[] = params.tools.map((t) => {
		const strict = strictToolUseEnabled && enforcedNames.has(t.function.name)
		const inputSchema = toSchemaDialect(
			objectToolInputSchema(t.function.name, t.function.parameters),
			'2020-12',
		)
		// Checked exactly where the pairing is made, because this is the only
		// place both facts are in hand: that this schema is going out, and that
		// this driver is about to vouch for it. A schema outside the strict
		// subset is not degraded by the vendor — the whole request is rejected,
		// so one unexpressible field takes down every other tool with it.
		if (strict) assertStrictSchema(t.function.name, inputSchema)
		return {
			name: t.function.name,
			description: t.function.description ?? '',
			// This wire parses draft 2020-12, and the renderer emits draft-07.
			// The two disagree about tuples — draft-07 puts the positional
			// schemas in `items`, 2020-12 in `prefixItems` — and the wire
			// rejects the WHOLE request for it, not the one field. Converting
			// here rather than in the renderer keeps the dialect where the
			// knowledge is: only this file knows which wire it is talking to.
			input_schema: inputSchema,
			...(strict ? { strict: true } : {}),
		}
	})
	if (cachingEnabled) {
		// Breakpoint on the tools-array tail: tools render at position 0 of
		// the cache prefix, so this caches every tool schema even when the
		// system/message breakpoints downstream get invalidated.
		const tail = tools[tools.length - 1]
		if (tail) tail.cache_control = cacheMarker(ttl)
	}
	return tools
}

const EMPTY_OBJECT_TOOL_SCHEMA = Object.freeze({ type: 'object' as const })
const ROOTED_OBJECT_TOOL_SCHEMAS = new WeakMap<object, Record<string, unknown>>()

/**
 * The Messages wire requires a custom tool's input schema to carry a root
 * `type: "object"` and rejects `anyOf`, `oneOf`, or `allOf` at that root.
 * Adding `type` beside a rendered discriminated union does not make the union
 * acceptable: the wire rejects the whole request before the model runs.
 *
 * Tool authors that need a conditional runtime shape provide a flat
 * `modelInputSchema` and keep branch-specific validation in `inputSchema`.
 * Refuse an unrepresentable root locally with the tool name rather than
 * paying for a provider 400 or silently changing the tool contract.
 */
function objectToolInputSchema(toolName: string, schema: unknown): Record<string, unknown> {
	if (schema === undefined) return EMPTY_OBJECT_TOOL_SCHEMA
	if (!isSchemaObject(schema)) {
		throw new Error(`Tool "${toolName}" input schema must be a JSON object schema.`)
	}
	for (const keyword of ['anyOf', 'oneOf', 'allOf'] as const) {
		if (Object.hasOwn(schema, keyword)) {
			throw new Error(
				`Tool "${toolName}" model-facing input schema cannot use root keyword "${keyword}" on Anthropic. Define a flat object in ToolDefinition.modelInputSchema and validate conditional branch requirements when the tool executes.`,
			)
		}
	}
	if (schema.type === 'object') return schema
	if (schema.type !== undefined) {
		throw new Error(
			`Tool "${toolName}" input schema must describe an object; received root type ${JSON.stringify(schema.type)}.`,
		)
	}

	const cached = ROOTED_OBJECT_TOOL_SCHEMAS.get(schema)
	if (cached) return cached
	// `type` comes last deliberately: a caller-owned `{ type: undefined }`
	// cannot override the required wire value through object spread.
	const rooted = Object.freeze({ ...schema, type: 'object' as const })
	ROOTED_OBJECT_TOOL_SCHEMAS.set(schema, rooted)
	return rooted
}

function isSchemaObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function shouldUseStrictToolInputs(
	model: string,
	mode: AnthropicConfig['strictToolUse'] = 'auto',
): boolean {
	if (mode === 'on') return true
	if (mode === 'off') return false

	const normalized = model.toLowerCase()
	if (/^(?:anthropic\/)?claude-mythos-preview$/.test(normalized)) return true
	// Shared matcher. The copy that stood here read the 8-digit date suffix as
	// the minor version, so `claude-sonnet-4-20250514` compared as 4.20250514
	// and cleared this 4.5 gate — strict tool inputs were enabled for a model
	// below the threshold.
	return modelVersionAtLeast(normalized, MODEL_ID_GRAMMAR, 4, 5)
}

function toAnthropicToolChoice(tc?: ToolChoice, parallelToolCalls?: boolean): unknown {
	// Anthropic expresses "no parallel tool calls" as a field ON tool_choice,
	// not a top-level param. Only auto/any/tool accept it ('none' fires no
	// tools, so the field is meaningless there).
	const disable = parallelToolCalls === false ? { disable_parallel_tool_use: true } : undefined
	if (tc === undefined) {
		return disable ? { type: 'auto', ...disable } : undefined
	}
	if (tc === 'auto') return { type: 'auto', ...disable }
	if (tc === 'required') return { type: 'any', ...disable }
	// 'none' is first-class on the Messages API ("prevents Claude from using
	// any tools"). Mapping it this way — instead of omitting the tools param —
	// keeps the tools+system cache prefix intact and avoids a 400 when the
	// conversation history still carries tool_use/tool_result blocks.
	if (tc === 'none') return { type: 'none' }
	if (typeof tc === 'object' && tc.type === 'function') {
		return { type: 'tool', name: tc.function.name, ...disable }
	}
	return undefined
}

/**
 * Final cache breakpoint: the last non-empty block before request-only step
 * context, or the last message when no such context is present. A breakpoint
 * after changing context would include a suffix the next request replaces.
 */
function applyMessageCacheBreakpoint(
	messages: AnthropicMessageParam[],
	cacheEnd: number,
	ttl?: '5m' | '1h',
): void {
	for (let i = cacheEnd - 1; i >= 0; i--) {
		const msg = messages[i]
		if (!msg) continue
		if (typeof msg.content === 'string') {
			if (msg.content.length === 0) continue
			msg.content = [
				{
					type: 'text',
					text: msg.content,
					cache_control: cacheMarker(ttl),
				},
			]
			return
		}
		if (msg.content.length > 0) {
			const last = msg.content[msg.content.length - 1]
			if (last) last.cache_control = cacheMarker(ttl)
			return
		}
	}
}

// --------------------------------------------------------------------------------------
// Usage parsing
// --------------------------------------------------------------------------------------

interface RawAnthropicUsage {
	input_tokens?: number
	output_tokens?: number
	cache_read_input_tokens?: number | null
	speed?: string | null
	service_tier?: string | null
	inference_geo?: string | null
	/** Hosted-tool request counts, billed per request. */
	server_tool_use?: { web_search_requests?: number | null } | null
	cache_creation_input_tokens?: number | null
	/** Cache-write tokens by lifetime, when the service breaks them down. */
	cache_creation?: {
		ephemeral_5m_input_tokens?: number | null
		ephemeral_1h_input_tokens?: number | null
	} | null
	/**
	 * Reasoning share of the output, when the vendor reports it.
	 *
	 * Counted INSIDE `output_tokens`, so it is carried as a breakdown rather
	 * than added to the total. When streaming, this arrives only on the final
	 * `message_delta` — earlier events carry no breakdown at all, which is why
	 * an absent value has to mean "not reported" and not "zero".
	 */
	output_tokens_details?: { thinking_tokens?: number } | null
}

/**
 * The `diagnostics` object on a response: `null`, `{ cache_miss_reason: null }`
 * (not decided yet) or `{ cache_miss_reason: { type, cache_missed_input_tokens? } }`.
 */
type CacheMiss = NonNullable<TokenUsage['cacheMiss']>

interface RawCacheDiagnostics {
	cache_miss_reason?: { type?: string; cache_missed_input_tokens?: number | null } | null
}

/** The miss the service explained, or nothing: a hit and a pending answer say no miss. */
function parseCacheMiss(raw: RawCacheDiagnostics | null | undefined): CacheMiss | undefined {
	const reason = raw?.cache_miss_reason
	if (!reason || typeof reason.type !== 'string' || reason.type.length === 0) return undefined
	return {
		reason: reason.type,
		...(typeof reason.cache_missed_input_tokens === 'number'
			? { missedTokens: reason.cache_missed_input_tokens }
			: {}),
	}
}

/** Frames of one request are cumulative: the larger of each count is the request's own. */
function highWater(current: TokenUsage | undefined, next: TokenUsage): TokenUsage {
	if (!current) return next
	const cachedTokens = Math.max(current.cachedTokens, next.cachedTokens)
	const cacheWriteTokens = Math.max(current.cacheWriteTokens, next.cacheWriteTokens)
	const freshTokens = Math.max(
		current.promptTokens - current.cachedTokens - current.cacheWriteTokens,
		next.promptTokens - next.cachedTokens - next.cacheWriteTokens,
	)
	const promptTokens = freshTokens + cachedTokens + cacheWriteTokens
	const completionTokens = Math.max(current.completionTokens, next.completionTokens)
	const reasoning = Math.max(current.reasoningTokens ?? 0, next.reasoningTokens ?? 0)
	const searches = Math.max(current.webSearchRequests ?? 0, next.webSearchRequests ?? 0)
	return {
		...current,
		...next,
		promptTokens,
		completionTokens,
		totalTokens: promptTokens + completionTokens,
		cachedTokens,
		cacheWriteTokens,
		cacheTokensInPrompt: cachedTokens + cacheWriteTokens,
		...(current.reasoningTokens !== undefined || next.reasoningTokens !== undefined
			? { reasoningTokens: reasoning }
			: {}),
		...(current.webSearchRequests !== undefined || next.webSearchRequests !== undefined
			? { webSearchRequests: searches }
			: {}),
		...(next.cacheMiss === undefined && current.cacheMiss !== undefined
			? { cacheMiss: current.cacheMiss }
			: {}),
	}
}

/** What a paused turn's earlier requests already spent, added under the one now running. */
function addUsage(base: TokenUsage | undefined, request: TokenUsage): TokenUsage {
	if (!base) return request
	const earlierTtl = base.cacheWriteTtlTokens
	const currentTtl = request.cacheWriteTtlTokens
	return {
		...request,
		promptTokens: base.promptTokens + request.promptTokens,
		completionTokens: base.completionTokens + request.completionTokens,
		totalTokens: base.totalTokens + request.totalTokens,
		cachedTokens: base.cachedTokens + request.cachedTokens,
		cacheWriteTokens: base.cacheWriteTokens + request.cacheWriteTokens,
		cacheTokensInPrompt: (base.cacheTokensInPrompt ?? 0) + (request.cacheTokensInPrompt ?? 0),
		...(earlierTtl || currentTtl
			? {
					cacheWriteTtlTokens: {
						...(earlierTtl?.fiveMin !== undefined || currentTtl?.fiveMin !== undefined
							? { fiveMin: (earlierTtl?.fiveMin ?? 0) + (currentTtl?.fiveMin ?? 0) }
							: {}),
						...(earlierTtl?.oneHour !== undefined || currentTtl?.oneHour !== undefined
							? { oneHour: (earlierTtl?.oneHour ?? 0) + (currentTtl?.oneHour ?? 0) }
							: {}),
					},
				}
			: { cacheWriteTtlTokens: { oneHour: oneHourWrites(base) + oneHourWrites(request) } }),
		...(base.reasoningTokens !== undefined || request.reasoningTokens !== undefined
			? { reasoningTokens: (base.reasoningTokens ?? 0) + (request.reasoningTokens ?? 0) }
			: {}),
		...(base.webSearchRequests !== undefined || request.webSearchRequests !== undefined
			? { webSearchRequests: (base.webSearchRequests ?? 0) + (request.webSearchRequests ?? 0) }
			: {}),
	}
}

function oneHourWrites(usage: TokenUsage): number {
	if (usage.cacheWriteTtlTokens) return usage.cacheWriteTtlTokens.oneHour ?? 0
	return usage.cacheTtlMs === ONE_HOUR_MS ? usage.cacheWriteTokens : 0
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

/**
 * `requestedTtl` is the lifetime this request asked for; it stands in only when
 * the response carries no per-lifetime breakdown. The breakdown wins because
 * the service may write a shorter-lived entry than the one asked for.
 */
function parseUsage(
	raw?: RawAnthropicUsage,
	requestedTtl?: '5m' | '1h',
	requestedSpeed?: 'fast',
	diagnostics?: RawCacheDiagnostics | null,
): TokenUsage {
	if (!raw) return emptyUsage()
	const written5m = raw.cache_creation?.ephemeral_5m_input_tokens ?? 0
	const written1h = raw.cache_creation?.ephemeral_1h_input_tokens ?? 0
	const cacheTtlMs =
		written1h > 0
			? ONE_HOUR_MS
			: written5m > 0
				? FIVE_MINUTES_MS
				: requestedTtl === undefined
					? undefined
					: requestedTtl === '1h'
						? ONE_HOUR_MS
						: FIVE_MINUTES_MS
	const cached = raw.cache_read_input_tokens ?? 0
	const written = raw.cache_creation_input_tokens ?? 0
	const input = (raw.input_tokens ?? 0) + cached + written
	const output = raw.output_tokens ?? 0
	const thinking = raw.output_tokens_details?.thinking_tokens
	return {
		promptTokens: input,
		completionTokens: output,
		totalTokens: input + output,
		cachedTokens: cached,
		cacheWriteTokens: written,
		cacheTokensInPrompt: cached + written,
		// Only when reported. Defaulting to 0 would say "this turn did no
		// thinking" about every turn on every driver that stays silent, and
		// about every streamed event before the last one.
		...(thinking !== undefined ? { reasoningTokens: thinking } : {}),
		...(cacheTtlMs !== undefined ? { cacheTtlMs } : {}),
		// What the response says served the call; when it says nothing, what was
		// asked for, because fast is the expensive answer and an unreported
		// speed must not price as standard.
		...(raw.speed === 'fast' || raw.speed === 'standard'
			? { speed: raw.speed }
			: requestedSpeed !== undefined
				? { speed: requestedSpeed }
				: {}),
		...(typeof raw.server_tool_use?.web_search_requests === 'number'
			? { webSearchRequests: raw.server_tool_use.web_search_requests }
			: {}),
		...(typeof raw.service_tier === 'string' && raw.service_tier.length > 0
			? { serviceTier: raw.service_tier }
			: {}),
		...(typeof raw.inference_geo === 'string' && raw.inference_geo.length > 0
			? { inferenceGeo: raw.inference_geo }
			: {}),
		...(parseCacheMiss(diagnostics) ? { cacheMiss: parseCacheMiss(diagnostics) } : {}),
		...(raw.cache_creation
			? {
					cacheWriteTtlTokens: {
						...(written5m > 0 ? { fiveMin: written5m } : {}),
						...(written1h > 0 ? { oneHour: written1h } : {}),
					},
				}
			: {}),
	}
}

// --------------------------------------------------------------------------------------
// Finish reason mapping
// --------------------------------------------------------------------------------------

type NamzuFinishReason = ChatCompletionResponse['finishReason']

/**
 * What the service says about a refusal: `stop_details` on the final message
 * delta. Every field can be null (and the whole object absent on an older
 * service), so what is not a string is left out, and a refusal with no detail
 * is still an object: the finish was a refusal either way.
 */
function refusalDetails(
	reason: string | null | undefined,
	details: RawStopDetails | null | undefined,
): Pick<StreamChunk, 'refusal'> {
	if (reason !== 'refusal') return {}
	const text = (value: unknown) =>
		typeof value === 'string' && value.trim().length > 0 ? value : undefined
	const category = text(details?.category)
	const explanation = text(details?.explanation)
	const recommendedModel = text(details?.recommended_model)
	return {
		refusal: {
			...(category ? { category } : {}),
			...(explanation ? { explanation } : {}),
			...(recommendedModel ? { recommendedModel } : {}),
		},
	}
}

/**
 * Which limit a `'length'` finish reached, when it was the context window
 * rather than `max_tokens`: after the one the turn loop continues a reply it
 * cut off, and after the other there is no room to continue into.
 */
function finishDetail(reason?: string | null): Pick<StreamChunk, 'finishDetail'> {
	return reason === 'model_context_window_exceeded' ? { finishDetail: 'context_window' } : {}
}

function mapStopReason(reason?: string | null): NamzuFinishReason {
	switch (reason) {
		case 'end_turn':
		case 'stop_sequence':
			return 'stop'
		case 'tool_use':
			return 'tool_calls'
		// Both stop the output where it stands. `model_context_window_exceeded`
		// is the context window rather than `max_tokens`, and fell to 'stop':
		// a tool call it cut off mid-JSON then read as one the model finished
		// and got wrong.
		case 'max_tokens':
		case 'model_context_window_exceeded':
			return 'length'
		// A refusal can end the response inside a tool_use block. As 'stop' it
		// read as a finished turn, and the unfinished call as malformed.
		case 'refusal':
			return 'content_filter'
		default:
			return 'stop'
	}
}

// --------------------------------------------------------------------------------------
// Stream event types
// --------------------------------------------------------------------------------------

/** `stop_details` as it arrives on the wire. */
interface RawStopDetails {
	type?: string
	category?: string | null
	explanation?: string | null
	recommended_model?: string | null
}

/**
 * A cited passage as it arrives on the wire.
 *
 * The location is reported three different ways depending on how the
 * provider segmented the source, which is why the SDK's `Citation` keeps
 * a discriminated union rather than flattening everything to a page
 * number: two of the three shapes have no page to report.
 */
interface RawAnthropicCitation {
	type?: string
	cited_text?: string
	document_index?: number
	document_title?: string | null
	start_page_number?: number
	end_page_number?: number
	start_char_index?: number
	end_char_index?: number
	start_block_index?: number
	end_block_index?: number
}

/**
 * Map a wire citation onto the SDK's shape.
 *
 * Returns undefined rather than inventing a location: a citation whose
 * source segment cannot be named is worse than none, because it looks
 * checkable and is not.
 */
function toCitation(raw: RawAnthropicCitation, index: number): Citation | undefined {
	const citedText = raw.cited_text
	if (!citedText) return undefined

	const location = (():
		| { kind: 'page'; start: number; end: number }
		| { kind: 'char'; start: number; end: number }
		| { kind: 'block'; start: number; end: number }
		| undefined => {
		if (raw.start_page_number !== undefined && raw.end_page_number !== undefined) {
			return {
				kind: 'page',
				start: raw.start_page_number,
				end: raw.end_page_number,
			}
		}
		if (raw.start_char_index !== undefined && raw.end_char_index !== undefined) {
			return {
				kind: 'char',
				start: raw.start_char_index,
				end: raw.end_char_index,
			}
		}
		if (raw.start_block_index !== undefined && raw.end_block_index !== undefined) {
			return {
				kind: 'block',
				start: raw.start_block_index,
				end: raw.end_block_index,
			}
		}
		return undefined
	})()
	if (!location) return undefined

	return {
		citedText,
		documentIndex: raw.document_index ?? index,
		...(raw.document_title ? { documentTitle: raw.document_title } : {}),
		location,
	}
}

interface StreamEvent {
	type: string
	message?: { id?: string; usage?: RawAnthropicUsage; diagnostics?: RawCacheDiagnostics | null }
	index?: number
	content_block?: {
		type?: string
		id?: string
		name?: string
		data?: string
		thinking?: string
		signature?: string
	}
	delta?: {
		type?: string
		text?: string
		partial_json?: string
		stop_reason?: string | null
		stop_details?: RawStopDetails | null
		citation?: RawAnthropicCitation
		thinking?: string
		signature?: string
	}
	usage?: RawAnthropicUsage
	stop_details?: RawStopDetails | null
}

// --------------------------------------------------------------------------------------
// AnthropicProvider
// --------------------------------------------------------------------------------------

/**
 * Full capability set — this driver maps tools (`toAnthropicTools`),
 * streams natively, and maps user-message image `attachments` into
 * base64 image content blocks (`toAnthropicMessages`).
 */
export const ANTHROPIC_CAPABILITIES: ProviderCapabilities = {
	supportsNativeStructuredOutput: true,
	supportsHostedWebSearch: true,
	supportsTools: true,
	supportsStreaming: true,
	supportsFunctionCalling: true,
	supportsVision: true,
	supportsDocuments: true,
	supportsToolResultImages: true,
	supportsToolResultDocuments: false,
	cacheTtl: ['5m', '1h'],
	// The first-party Messages limit is 128 MB (raised from 32 MB on 2026-10-28;
	// https://platform.claude.com/docs/en/api/overview). 100 MiB of base64
	// leaves headroom for the JSON envelope, text and tool schemas. A driver
	// pointed anywhere else does not claim it: see the constructor.
	maxRequestRichContentBytes: 100 * 1024 * 1024,
}

/** The request rich-content budget only the vendor's own endpoint is known to take. */
function capabilitiesFor(config: AnthropicConfig): ProviderCapabilities {
	if (config.compatibleEndpoint !== true && isVendorEndpoint(config.baseURL)) {
		return ANTHROPIC_CAPABILITIES
	}
	// A gateway, proxy or partner platform (Bedrock accepts 20 MB, Google-managed
	// 30 MB, https://platform.claude.com/docs/en/api/overview) has its own limit
	// this driver cannot read from a base URL, so it keeps the kernel default.
	const { maxRequestRichContentBytes: _first, ...rest } = ANTHROPIC_CAPABILITIES
	return rest
}

export class AnthropicProvider implements LLMProvider {
	readonly id = 'anthropic'
	readonly name = 'Anthropic'
	readonly capabilities: ProviderCapabilities

	private client: Anthropic
	private config: AnthropicConfig
	/** The newest usage windows a response carried. Account data: kept in memory, never logged. */
	private lastLimits: ProviderLimits | undefined

	constructor(config: AnthropicConfig) {
		if (!config.apiKey && !config.authToken) {
			throw new Error('AnthropicProvider: either `apiKey` or `authToken` is required')
		}
		if (
			config.maxRetries !== undefined &&
			(!Number.isSafeInteger(config.maxRetries) || config.maxRetries < 0)
		)
			throw new Error('maxRetries must be a nonnegative integer.')
		this.config = config
		this.capabilities = capabilitiesFor(config)

		const clientOpts: Record<string, unknown> = {
			timeout: config.timeout ?? DEFAULT_TIMEOUT_MS,
			maxRetries: config.maxRetries ?? 0,
			logLevel: 'off',
		}
		if (config.authToken && config.compatibleEndpoint === true) {
			// A compatible third-party endpoint: the token is a plain bearer
			// credential. None of the subscription identity below is sent there.
			clientOpts.authToken = config.authToken
			clientOpts.defaultHeaders = {
				...attributionHeaders(),
				...(config.defaultHeaders ?? {}),
			}
		} else if (config.authToken) {
			clientOpts.authToken = config.authToken
			// OAuth routes require both beta flags + a Claude Code user-agent;
			// without that identity the Messages endpoint does not admit the token
			// as Claude Code subscription traffic. The system-prompt identity block
			// is added per request in buildCreateParams.
			const headers: Record<string, string> = {
				'anthropic-beta': OAUTH_BETAS,
				'user-agent': `claude-code/${detectClaudeCodeVersion()} (external, cli)`,
				'x-app': 'cli',
				...(config.defaultHeaders ?? {}),
			}
			clientOpts.defaultHeaders = headers
		} else {
			clientOpts.apiKey = config.apiKey
			// This branch ONLY. The OAuth branch above sends a Claude Code
			// user-agent because subscription inference requires it — that is
			// load-bearing impersonation, and merging attribution
			// into it would break authentication, not improve labelling.
			clientOpts.defaultHeaders = {
				...attributionHeaders(),
				...(config.defaultHeaders ?? {}),
			}
		}
		if (config.baseURL) clientOpts.baseURL = config.baseURL

		this.client = new Anthropic(clientOpts)
	}

	private resolveModel(params: ChatCompletionParams): string {
		const model = params.model || this.config.model
		if (!model) {
			throw new Error(
				'AnthropicProvider: no model specified. Pass `model` on the chat params or set a default via config.',
			)
		}
		return model
	}

	supportsHostedWebSearchFor(model: string, mode: 'live' | 'cached'): boolean {
		return (
			mode === 'live' &&
			/^claude-(?:(?:opus|sonnet|haiku|fable)-[45](?:-|$)|3-5-(?:sonnet|haiku)(?:-|$)|3-7-sonnet(?:-|$)|mythos-)/.test(
				model,
			) &&
			(!this.config.baseURL ||
				this.config.baseURL.replace(/\/$/, '') === 'https://api.anthropic.com')
		)
	}

	/**
	 * The lifetime this request asks the cache for: the call's own choice, else
	 * the configured default, else none (the service's 5 minutes). Undefined when
	 * the call does not cache at all, so no lifetime is claimed for it.
	 */
	private cacheTtlFor(params: ChatCompletionParams): '5m' | '1h' | undefined {
		if (params.cacheControl === undefined) return undefined
		return params.cacheControl.ttl ?? this.config.promptCacheTtl ?? '5m'
	}

	/**
	 * The last response id per conversation, so the next request can name it.
	 * A conversation is told apart by its first message with cache markers
	 * removed; this driver instance also serves compaction and review calls,
	 * and naming another conversation's response would report a miss that never
	 * happened. Bounded, oldest dropped.
	 */
	private readonly lastResponses = new Map<string, string>()

	private conversationKey(messages: readonly unknown[]): string {
		return JSON.stringify(messages[0] ?? null, (key, value) =>
			key === 'cache_control' ? undefined : value,
		)
	}

	private previousMessageFor(messages: readonly unknown[]): string | undefined {
		return this.lastResponses.get(this.conversationKey(messages))
	}

	private rememberResponse(messages: readonly unknown[], id: string): void {
		const key = this.conversationKey(messages)
		this.lastResponses.delete(key)
		this.lastResponses.set(key, id)
		if (this.lastResponses.size > 32) {
			const oldest = this.lastResponses.keys().next().value
			if (oldest !== undefined) this.lastResponses.delete(oldest)
		}
	}

	private buildCreateParams(
		params: ChatCompletionParams,
		stream: boolean,
	): Record<string, unknown> {
		// The runtime requests caching via `params.cacheControl` on every
		// iteration. Honoring it costs three of the four allowed breakpoints:
		// tools tail + static-system tail + last message block (render order
		// is tools → system → messages, so each later breakpoint covers all
		// earlier sections too).
		const cachingEnabled = params.cacheControl !== undefined
		const cacheTtl = this.cacheTtlFor(params)
		const model = this.resolveModel(params)
		const providerRoute = resolveAnthropicRoute(model, params.providerRoute)
		const system = extractSystem(params.messages, cachingEnabled, cacheTtl)
		const { messages, cacheEnd } = toAnthropicMessages(params.messages, providerRoute)
		if (cachingEnabled) applyMessageCacheBreakpoint(messages, cacheEnd, cacheTtl)
		const tools = toAnthropicTools(
			params,
			cachingEnabled,
			shouldUseStrictToolInputs(model, this.config.strictToolUse),
			cacheTtl,
		)
		const toolChoice = toAnthropicToolChoice(params.toolChoice, params.parallelToolCalls)

		const body: Record<string, unknown> = {
			model,
			messages,
			max_tokens: params.maxTokens ?? this.config.maxTokens ?? DEFAULT_MAX_TOKENS,
			stream,
		}

		if (this.config.authToken && this.config.compatibleEndpoint !== true) {
			// OAuth: the first system block must be the Claude Code identity
			// line or Anthropic rejects the request. Emit the block-array form
			// with the identity prefix first; cache breakpoints (if any) stay
			// on the tagged blocks behind it, so the ordering survives.
			const ccBlock: AnthropicTextBlock = {
				type: 'text',
				text: CLAUDE_CODE_SYSTEM_PREFIX,
			}
			body.system = system ? [ccBlock, ...system] : [ccBlock]
		} else if (system) {
			body.system = system
		}
		if (
			params.webSearch &&
			(params.responseFormat || !this.supportsHostedWebSearchFor(model, params.webSearch.mode))
		)
			throw new Error(
				'Anthropic native search requires a supported Claude API model and live mode.',
			)
		if (tools || params.webSearch)
			body.tools = [
				...(tools ?? []),
				...(params.webSearch ? [{ type: 'web_search_20250305', name: 'web_search' }] : []),
			]
		// tool_choice is only legal alongside tools (the API rejects it
		// otherwise) — this also drops a parallelToolCalls-derived choice on
		// tool-less requests.
		if (tools && toolChoice) body.tool_choice = toolChoice
		// Resolved against the model rather than sent verbatim. This used to
		// map `enabled` straight through and everything else to `disabled`,
		// which fails outright on current models: `thinking.type.enabled` is
		// rejected with a 400 from 4.7 onward, `adaptive` is rejected on 4.5
		// and earlier, and the always-on models reject `disabled`. One body
		// for every model is not a compromise here, it is a failed request.
		//
		// `display` is carried through now too. It defaults to `omitted` on
		// newer models, so a caller who wanted to show reasoning and never
		// serialized the field received thinking blocks with empty text and
		// nothing to explain why.
		const capability = this.capabilityFor(model)
		const thinkingBody = resolveThinkingBody(params.thinking, capability)
		if (thinkingBody) body.thinking = thinkingBody
		// Checked against the thinking body actually going out, and only when
		// a tool_choice does: some models refuse a forced choice outright, and
		// manual thinking refuses it on every model that has it.
		if (body.tool_choice !== undefined) {
			assertForcedToolChoiceAccepted(params.toolChoice, thinkingBody, model)
		}

		// A sibling of `thinking`, not a field inside it — and gated on the
		// model, since only some accept it at all.
		const effort = resolveEffort(params.effort, thinkingBody, capability, model)
		// Effort and the native JSON format share the same envelope.
		const outputConfig: Record<string, unknown> = {}
		if (effort) outputConfig.effort = effort
		if (params.responseFormat) {
			if (params.responseFormat.type !== 'json_schema')
				throw new ProviderRequestError({
					kind: 'bad_request',
					providerId: 'anthropic',
					detail:
						'Anthropic responseFormat requires json_schema; schema-free json_object is unsupported.',
				})
			if (params.responseFormat.json_schema.strict === false)
				throw new ProviderRequestError({
					kind: 'bad_request',
					providerId: 'anthropic',
					detail:
						'Anthropic native JSON output cannot disable schema enforcement; omit strict or set it to true.',
				})
			outputConfig.format = {
				type: 'json_schema',
				schema: params.responseFormat.json_schema.schema,
			}
		}
		if (Object.keys(outputConfig).length) body.output_config = outputConfig

		// Only 'fast' is a wire value: 'standard' is what an absent field means,
		// and 'ultrafast' has no Anthropic counterpart, so it is refused above.
		// Admission is decided locally, before transport, because the vendor
		// either errors (removed or unsupported models) or, on Opus 4.6, quietly
		// serves standard speed while the caller believes otherwise.
		if (params.speed === 'ultrafast') {
			throw new ProviderRequestError({
				kind: 'bad_request',
				providerId: 'anthropic',
				providerCode: 'fast_mode_unsupported',
				detail:
					'Ultrafast is not an Anthropic mode. Use fast mode on a model that offers it, or omit speed.',
			})
		}
		if (params.speed === 'fast') {
			assertFastModeAccepted(
				model,
				(this.config.clock ?? Date.now)(),
				this.config.compatibleEndpoint !== true && isVendorEndpoint(this.config.baseURL),
			)
			body.speed = 'fast'
		}

		// Cache diagnostics ask the service to say why a prefix it had stopped
		// being served from cache. First-party only: the field is documented for
		// the Claude API, not for Bedrock, Vertex or a compatible server, which
		// may reject an unknown field. `null` opts in on a conversation's first
		// request, and later ones name the response they continue.
		if (this.config.compatibleEndpoint !== true && isVendorEndpoint(this.config.baseURL)) {
			body.diagnostics = { previous_message_id: this.previousMessageFor(messages) ?? null }
		}

		if (params.temperature !== undefined) body.temperature = params.temperature
		if (params.topP !== undefined) body.top_p = params.topP
		if (params.topK !== undefined) body.top_k = params.topK
		if (params.stop) body.stop_sequences = params.stop

		return body
	}

	/**
	 * The SDK's `messages.create` is overloaded on the `stream` flag. We build
	 * the request as an untyped object bag and narrow the response shape ourselves.
	 * Casting via `unknown` keeps us out of `any` territory while acknowledging
	 * that the translation layer bridges two type worlds.
	 */
	private createRaw(
		body: Record<string, unknown>,
		opts?: { signal?: AbortSignal },
	): Promise<unknown> {
		const create = this.client.messages.create as unknown as (
			body: Record<string, unknown>,
			options?: { signal?: AbortSignal; headers?: Record<string, string> },
		) => Promise<unknown>
		const beta = this.betaHeaderFor(body)
		// Pass the caller AbortSignal as the SDK's per-request RequestOptions so
		// aborting it tears down the in-flight HTTP/2 SSE request (rejects with
		// APIUserAbortError). A non-aborted signal is identical to omitting it.
		const pending = create.call(this.client.messages, body, {
			signal: opts?.signal,
			...(beta ? { headers: { 'anthropic-beta': beta } } : {}),
		}) as Promise<unknown> & {
			withResponse?: () => Promise<{ data: unknown; response: Response }>
		}
		// The usage windows ride on the response headers of the request already being made.
		if (typeof pending.withResponse !== 'function') return pending
		return pending.withResponse().then(({ data, response }) => {
			const seen = parseUnifiedLimits(response.headers, Date.now())
			if (seen) this.lastLimits = seen
			if (body.stream === true) {
				const mediaType = response.headers
					.get('content-type')
					?.split(';', 1)[0]
					?.trim()
					.toLowerCase()
				if (mediaType !== 'text/event-stream') {
					void response.body?.cancel().catch(() => undefined)
					throw new ProviderRequestError({
						kind: 'bad_request',
						providerId: 'anthropic',
						shouldRetry: false,
						detail: 'the endpoint did not return an event stream. Check the base URL or gateway',
					})
				}
				// The default parser constructs the stream without the client and
				// therefore uses console logging for malformed frames.
				return Stream.fromSSEResponse(
					response,
					(data as Stream<StreamEvent>).controller,
					this.client,
				)
			}
			return data
		})
	}

	/**
	 * The subscription windows the last response carried, with no request of its own. `undefined`
	 * until a response has reported them, which is the case for an API key.
	 */
	async readLimits(): Promise<ProviderLimits | undefined> {
		return this.lastLimits
	}

	/**
	 * The `anthropic-beta` value for this request when it needs one beyond the
	 * client's defaults. A per-request header REPLACES the default of the same
	 * name, so the defaults (the subscription betas, or the caller's own) are
	 * carried into it.
	 */
	private betaHeaderFor(body: Record<string, unknown>): string | undefined {
		if (body.speed !== 'fast') return undefined
		const extra = fastModeBeta(String(body.model))
		if (extra === undefined) return undefined
		const configured = Object.entries(this.config.defaultHeaders ?? {}).find(
			([name]) => name.toLowerCase() === 'anthropic-beta',
		)?.[1]
		const base =
			this.config.authToken && this.config.compatibleEndpoint !== true
				? (configured ?? OAUTH_BETAS)
				: configured
		return [base, extra].filter(Boolean).join(',')
	}

	async *chatStream(params: ChatCompletionParams): AsyncIterable<StreamChunk> {
		params.signal?.throwIfAborted()
		const providerRoute = resolveAnthropicRoute(this.resolveModel(params), params.providerRoute)
		const createParams = this.buildCreateParams(params, true)
		const requestedSpeed = createParams.speed === 'fast' ? ('fast' as const) : undefined
		const signal = params.signal

		type MessageStream = AsyncIterable<StreamEvent> & { controller?: AbortController }
		const open = async (body: Record<string, unknown>): Promise<MessageStream> => {
			try {
				return (await this.createRaw(body, {
					signal,
				})) as MessageStream
			} catch (err) {
				// The vendor SDK builds its error message FROM the response body, so a
				// credential the upstream echoed back is already inside `err.message`
				// before this code runs (proven with a planted fake token). Classify from
				// the status and drop the vendor error entirely — no re-throw, no
				// `cause`, because a `cause` is exactly what a structured logger walks.
				signal?.throwIfAborted()
				if (isProviderRequestError(err)) throw err
				throw providerVendorError({ providerId: 'anthropic', error: err })
			}
		}
		let stream = await open(createParams)

		// A server tool (hosted search) can stop a response with `pause_turn`
		// before the answer exists. The documented way on is to send what came
		// back, unchanged, as the last assistant message and ask again. The
		// continuations are part of one turn to the caller: indices keep
		// counting up, usage adds up, and the finish arrives once.
		let paused = false
		let pauses = 0
		let indexOffset = 0
		let maxIndex = -1
		let spent: TokenUsage | undefined
		let current: TokenUsage | undefined
		const usageOf = (
			raw: RawAnthropicUsage,
			ttl?: '5m' | '1h',
			diagnostics?: RawCacheDiagnostics | null,
		): TokenUsage => {
			current = highWater(current, parseUsage(raw, ttl, requestedSpeed, diagnostics))
			const usage = addUsage(spent, current)
			const direct =
				this.config.compatibleEndpoint !== true && isVendorEndpoint(this.config.baseURL)
			if (direct) {
				return { ...usage, billingRoute: this.config.authToken ? 'subscription' : 'api' }
			}
			const { inferenceGeo: _geo, ...managed } = usage
			return managed
		}
		let messageId = ''
		let responseId = ''
		// Track active tool-use blocks by content_block index so input_json_delta
		// fragments can reference the right tool call.
		const activeTools = new Map<number, { id: string; name: string }>()
		const searchBlocks = new SearchBlocks()
		let searchReplayEmitted = false
		const serverTools = new Map<number, string>()
		// A hosted search's input arrives as JSON fragments on its own block;
		// the query is read once the block closes and named on its result.
		const serverToolInput = new Map<number, string>()
		const serverQueries = new Map<string, string>()
		const activeReasoning = new Set<number>()
		const nativeReasoning = new Map<number, AnthropicReplayBlock>()
		let replayStateEmitted = false
		const completedReplayState = (): AnthropicReplayState | undefined => {
			if (replayStateEmitted || activeReasoning.size > 0 || nativeReasoning.size === 0) {
				return undefined
			}
			const blocks = [...nativeReasoning.entries()]
				.sort(([left], [right]) => left - right)
				.map(([, block]) => ({ ...block }))
			if (
				blocks.some((block) =>
					block.type === 'thinking' ? block.signature.length === 0 : block.data.length === 0,
				)
			) {
				return undefined
			}
			replayStateEmitted = true
			return {
				kind: 'namzu-anthropic-reasoning',
				version: 1,
				route: providerRoute,
				blocks,
			}
		}

		// Anthropic Messages API streams over SSE. Do not impose a
		// provider-local 90s idle cutoff by default: long reasoning or
		// long tool-argument generation can legitimately pause between
		// SSE events, and cutting it here turns a healthy Messages API
		// run into a false "tool input truncated" failure. Deployments
		// that still need a per-event watchdog can opt in via
		// `streamIdleTimeoutMs`; otherwise the request timeout and caller
		// AbortSignal own lifecycle cancellation.
		const streamIdleTimeoutMs = this.config.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS
		let iter = stream[Symbol.asyncIterator]()
		const nextWithIdleTimeout = async (): Promise<IteratorResult<StreamEvent>> => {
			if (!Number.isFinite(streamIdleTimeoutMs) || streamIdleTimeoutMs <= 0) {
				return iter.next()
			}
			let timer: ReturnType<typeof setTimeout> | undefined
			try {
				return await Promise.race([
					iter.next(),
					new Promise<IteratorResult<StreamEvent>>((_, reject) => {
						timer = setTimeout(() => {
							reject(
								new ProviderRequestError({
									kind: 'network',
									providerId: 'anthropic',
									detail: `stream idle for ${Math.round(streamIdleTimeoutMs / 1000)}s — aborting so the turn lifecycle can emit turn_failed`,
								}),
							)
							stream.controller?.abort()
						}, streamIdleTimeoutMs)
					}),
				])
			} finally {
				if (timer !== undefined) clearTimeout(timer)
			}
		}

		try {
			for (;;) {
				// Cheap between-chunk abort check: if a Stop fired, stop pulling
				// (the runtime also races this, and the SDK request is aborted).
				signal?.throwIfAborted()
				const result = await nextWithIdleTimeout()
				signal?.throwIfAborted()
				if (result.done) break
				const event =
					indexOffset > 0 && typeof result.value.index === 'number'
						? { ...result.value, index: result.value.index + indexOffset }
						: result.value
				if (typeof event.index === 'number') maxIndex = Math.max(maxIndex, event.index)
				try {
					switch (event.type) {
						case 'message_start': {
							if (event.message?.id) {
								if (!messageId) messageId = event.message.id
								responseId = event.message.id
							}
							if (event.message?.usage) {
								yield {
									id: messageId,
									delta: {},
									usage: usageOf(
										event.message.usage,
										this.cacheTtlFor(params),
										event.message.diagnostics,
									),
								}
							}
							break
						}
						case 'content_block_start': {
							const idx = event.index ?? 0
							const block = event.content_block
							if (block) searchBlocks.start(idx, block as Record<string, unknown>)
							if (block?.type === 'server_tool_use') {
								if (block.name !== 'web_search')
									throw new Error('Unexpected hosted tool in Anthropic search response.')
								const serverId = block.id ?? `search-${idx}`
								serverTools.set(idx, serverId)
								yield {
									id: messageId,
									delta: {
										hostedTool: {
											id: serverId,
											name: 'web_search',
											status: 'running',
										},
									},
								}
								break
							}
							if (block?.type === 'web_search_tool_result') {
								const result = block as unknown as {
									tool_use_id: string
									content: unknown
								}
								const failed = !Array.isArray(result.content)
								const query = serverQueries.get(result.tool_use_id)
								yield {
									id: messageId,
									delta: {
										hostedTool: {
											id: result.tool_use_id,
											name: 'web_search',
											status: failed ? 'failed' : 'completed',
											...(query ? { query } : {}),
											...(Array.isArray(result.content) ? { results: result.content.length } : {}),
										},
									},
								}
								break
							}
							if (block?.type === 'thinking' || block?.type === 'redacted_thinking') {
								activeReasoning.add(idx)
								if (block.type === 'thinking') {
									nativeReasoning.set(idx, {
										type: 'thinking',
										thinking: block.thinking ?? '',
										signature: block.signature ?? '',
									})
								} else {
									nativeReasoning.set(idx, {
										type: 'redacted_thinking',
										data: block.data ?? '',
									})
								}
								yield {
									id: messageId,
									delta: {
										reasoning: {
											index: idx,
											type: block.type,
											...(block.data ? { encrypted: block.data } : {}),
										},
									},
								}
								break
							}
							if (block?.type === 'tool_use') {
								const toolId = block.id ?? `tool-${Date.now()}`
								activeTools.set(idx, { id: toolId, name: block.name ?? '' })
								yield {
									id: messageId,
									delta: {
										toolCalls: [
											{
												index: idx,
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
							if (delta) searchBlocks.delta(idx, delta)
							if (serverTools.has(idx)) {
								if (delta?.type === 'input_json_delta' && delta.partial_json !== undefined)
									serverToolInput.set(idx, (serverToolInput.get(idx) ?? '') + delta.partial_json)
								break
							}
							if (delta?.type === 'text_delta' && delta.text) {
								yield { id: messageId, delta: { content: delta.text } }
							} else if (delta?.type === 'thinking_delta' && delta.thinking !== undefined) {
								const native = nativeReasoning.get(idx)
								if (native?.type === 'thinking') native.thinking += delta.thinking
								yield {
									id: messageId,
									delta: { reasoning: { index: idx, text: delta.thinking } },
								}
							} else if (delta?.type === 'signature_delta' && delta.signature !== undefined) {
								const native = nativeReasoning.get(idx)
								if (native?.type === 'thinking') native.signature += delta.signature
								// Arrives once, at the end of the block, and has to
								// reach the next request unmodified.
								yield {
									id: messageId,
									delta: {
										reasoning: { index: idx, signature: delta.signature },
									},
								}
							} else if (delta?.type === 'citations_delta' && delta.citation) {
								// Not text: a citation lands on the assistant
								// message beside the prose, which is where the
								// runtime's stream aggregator already puts it.
								const citation = toCitation(delta.citation, idx)
								if (citation) yield { id: messageId, delta: { citation } }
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
						case 'content_block_stop': {
							searchBlocks.stop(event.index ?? 0)
							const serverId = serverTools.get(event.index ?? 0)
							if (serverId !== undefined) {
								const query = hostedSearchQuery(serverToolInput.get(event.index ?? 0))
								if (query) serverQueries.set(serverId, query)
								serverToolInput.delete(event.index ?? 0)
								serverTools.delete(event.index ?? 0)
								break
							}
							// For tool_use blocks we MUST emit a `toolCallEnd`
							// signal so the consumer-side aggregator (sdk
							// runtime/query/iteration) can flush the buffered
							// `argsBuf` and JSON.parse it into the tool input.
							// Without this signal the executor sees an empty
							// `arguments` string and rejects the call with
							// `Error: Invalid JSON in tool arguments for "<tool>"`
							// — exactly the failure a live end-to-end run
							// surfaced (Bash + Write both blank-input failed).
							const idx = event.index ?? 0
							if (activeReasoning.delete(idx)) {
								// Closes the block, exactly as toolCallEnd closes a
								// tool call: without it the aggregator cannot know
								// the signature has finished arriving.
								yield {
									id: messageId,
									delta: { reasoning: { index: idx, done: true } },
								}
								break
							}
							const active = activeTools.get(idx)
							if (active) {
								yield {
									id: messageId,
									delta: {
										toolCallEnd: { index: idx, id: active.id },
									},
								}
								activeTools.delete(idx)
							}
							break
						}
						case 'message_delta': {
							if (event.delta?.stop_reason) {
								if (event.delta.stop_reason === 'pause_turn') {
									if (pauses >= MAX_PAUSE_CONTINUATIONS)
										throw new ProviderRequestError({
											kind: 'server',
											providerId: 'anthropic',
											detail: `the hosted search was still paused after ${MAX_PAUSE_CONTINUATIONS} continuations, so the answer is unfinished`,
										})
									paused = true
									if (event.usage) {
										yield { id: messageId, delta: {}, usage: usageOf(event.usage) }
									}
									break
								}
								const search = searchBlocks.complete(providerRoute)
								// The sources list is the driver's text, not the model's: it
								// must not read as the model moving on from a tool call the
								// output limit cut off.
								if (search?.appendix)
									yield {
										id: messageId,
										delta: { content: search.appendix, contentOrigin: 'driver' },
									}
								searchReplayEmitted = Boolean(search)
								const replayState = search?.replay ?? completedReplayState()
								yield {
									id: messageId,
									...(replayState !== undefined ? { replayState } : {}),
									delta: {},
									finishReason: mapStopReason(event.delta.stop_reason),
									...finishDetail(event.delta.stop_reason),
									...refusalDetails(
										event.delta.stop_reason,
										event.delta.stop_details ?? event.stop_details,
									),
									usage: event.usage ? usageOf(event.usage) : undefined,
								}
							} else if (event.usage) {
								yield {
									id: messageId,
									delta: {},
									usage: usageOf(event.usage),
								}
							}
							break
						}
						case 'message_stop': {
							if (paused) {
								paused = false
								pauses++
								if (current) spent = addUsage(spent, current)
								current = undefined
								indexOffset = maxIndex + 1
								const next: Record<string, unknown> = {
									...createParams,
									messages: [
										...(createParams.messages as unknown[]),
										{ role: 'assistant', content: searchBlocks.content() },
									],
								}
								if (next.diagnostics !== undefined) {
									next.diagnostics = { previous_message_id: responseId || null }
								}
								void iter.return?.().catch(() => undefined)
								stream = await open(next)
								iter = stream[Symbol.asyncIterator]()
								break
							}
							// Only a whole, final response is named by the next request;
							// an aborted or failed one never reaches this point.
							if (responseId) this.rememberResponse(createParams.messages as unknown[], responseId)
							if (searchReplayEmitted) return
							const search = searchBlocks.complete(providerRoute)
							if (search) {
								if (search.appendix)
									yield {
										id: messageId,
										delta: { content: search.appendix, contentOrigin: 'driver' },
									}
								yield { id: messageId, delta: {}, replayState: search.replay }
								return
							}
							const replayState = completedReplayState()
							if (replayState !== undefined) {
								yield { id: messageId, delta: {}, replayState }
							}
							return
						}
						default:
							// Ignore unknown / ping / opaque events.
							break
					}
				} catch (parseErr) {
					if (isProviderRequestError(parseErr)) throw parseErr
					throw new ProviderRequestError({
						kind: 'server',
						providerId: 'anthropic',
						detail: 'the provider stream returned malformed data',
					})
				}
			}
			// The loop above returns at `message_stop`; reaching here means the
			// connection closed without it, so what arrived is not a whole response.
			throw new ProviderRequestError({
				kind: 'network',
				providerId: 'anthropic',
				detail: 'the connection closed before the response finished',
			})
		} catch (err) {
			// A mid-stream failure arrives AFTER a 200, so the create-call wrap above
			// never sees it: the vendor SDK's SSE reader throws its own APIError for
			// an `event: error` frame, with the frame body as the message. Same
			// treatment — classify, then drop.
			//
			// An abort is NOT a provider failure: restore the caller's signal.reason
			// even when the SDK replaced it with its own APIUserAbortError object.
			signal?.throwIfAborted()
			if (isProviderRequestError(err)) throw err
			if (err instanceof SyntaxError) {
				throw new ProviderRequestError({
					kind: 'server',
					providerId: 'anthropic',
					detail: 'the provider stream returned malformed JSON',
				})
			}
			if (err instanceof Anthropic.APIError && err.status === undefined && err.headers) {
				const body = err.error as { error?: unknown } | null
				throw providerStreamError('anthropic', body?.error)
			}
			throw providerVendorError({ providerId: 'anthropic', error: err })
		} finally {
			// A stalled next() can keep return() queued indefinitely. Let cleanup
			// proceed independently so the consumer receives the timeout error.
			void iter.return?.().catch(() => undefined)
		}
	}

	async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
		signal?.throwIfAborted()
		try {
			const models = await this.listModelsStrict(signal)
			return models.length ? models : this.knownModels()
		} catch {
			if (signal?.aborted) throw signal.reason
			return this.knownModels()
		}
	}

	/** Actual Models API rows and errors, without the legacy offline menu fallback. */
	async listModelsStrict(signal?: AbortSignal): Promise<ModelInfo[]> {
		signal?.throwIfAborted()
		type ModelPage = {
			data?: Array<{ id?: string; display_name?: string; type?: string }>
			hasNextPage?: () => boolean
			getNextPage?: () => Promise<ModelPage>
		}
		const clientLike = this.client as unknown as {
			models?: {
				list?: (opts: { limit: number }, request?: { signal?: AbortSignal }) => Promise<unknown>
			}
		}
		const models = clientLike.models
		if (typeof models?.list !== 'function')
			throw new Error('This SDK version cannot publish an actual model catalogue.')
		try {
			// Keep the namespace receiver. SDK pages carry the original request options,
			// including this signal, into getNextPage; rebuilding the request loses them.
			let page = (await models.list({ limit: 100 }, signal ? { signal } : undefined)) as ModelPage
			const catalogue: ModelInfo[] = []
			let rows = 0
			for (let pages = 1; ; pages++) {
				signal?.throwIfAborted()
				const data = page?.data ?? []
				rows += data.length
				if (rows > 10_000) throw new Error('The actual model catalogue exceeded its row limit.')
				for (const model of data) {
					if (typeof model.id !== 'string' || !model.id.length) continue
					catalogue.push({
						id: model.id,
						name: model.display_name || model.id,
						supportsToolUse: true,
						supportsStreaming: true,
					})
				}
				if (!page?.hasNextPage?.()) return catalogue
				if (pages >= 100) throw new Error('The actual model catalogue exceeded its page limit.')
				if (typeof page.getNextPage !== 'function')
					throw new Error('This SDK version cannot read the next actual model catalogue page.')
				signal?.throwIfAborted()
				page = await page.getNextPage()
			}
		} catch (error) {
			// The vendor SDK replaces an aborted HTTP request with its own error.
			// Preserve the caller's reason even when cancellation happens on a later page.
			if (signal?.aborted) throw signal.reason
			throw error
		}
	}

	/**
	 * Ask the API whether this credential works, and let the answer through.
	 *
	 * The same call `listModels` makes, without the `catch` that turns a real
	 * `401` into a hardcoded catalogue. That fallback is right for a menu and
	 * fatal for a probe: it reported an invalid key as working, because the
	 * failure it swallowed was the entire answer.
	 *
	 * An SDK too old to expose `models.list` throws rather than passing, so the
	 * caller reports unverifiable — nothing was asked, so nothing is known.
	 */
	async probeCredential(signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted()
		const clientLike = this.client as unknown as {
			models?: {
				list?: (opts: { limit: number }, request?: { signal?: AbortSignal }) => Promise<unknown>
			}
		}
		const models = clientLike.models
		if (typeof models?.list !== 'function') {
			throw new Error('This SDK version cannot list models, so the key cannot be checked here.')
		}
		// Called ON the namespace. Pulling the method into a bare variable and
		// invoking it loses `this`, and the SDK reads `this._client` — which is
		// how the sibling `listModels` came to never execute at all.
		await models.list({ limit: 1 }, signal ? { signal } : undefined)
		signal?.throwIfAborted()
	}

	private knownModels(): ModelInfo[] {
		// The offline menu names the vendor's own models, which a third-party
		// endpoint does not serve.
		if (this.config.compatibleEndpoint === true) return []
		// Copied, not handed out: the constant is shared and a caller that
		// sorted or spliced the returned array would edit the driver's menu.
		return [...OFFLINE_MODEL_CATALOGUE]
	}

	async healthCheck(): Promise<boolean> {
		// The client constructor validates the apiKey shape lazily. A no-op
		// check is sufficient here — a real request costs tokens. Callers that
		// want network-level verification should call `chat()` directly.
		return Boolean(this.client) && Boolean(this.config.apiKey)
	}

	/**
	 * The levels this model will accept, under the thinking configuration the
	 * caller intends to send.
	 *
	 * Deliberately built from the SAME two functions the request path uses —
	 * `resolveThinkingCapability` then `resolveThinkingBody` — rather than
	 * reading `capability.effort` directly. Reading the field would answer the
	 * question for adaptive thinking and silently give the wrong answer while
	 * thinking is disabled, which is precisely the trap this method exists to
	 * remove. Sharing the resolution means a caller's picker and the request
	 * it produces cannot disagree: if they ever do, they do so together, and
	 * the capability tests catch it.
	 */
	private capabilityFor(model: string) {
		return this.config.compatibleEndpoint === true && !/claude/i.test(model)
			? COMPATIBLE_ENDPOINT
			: resolveThinkingCapability(model)
	}

	effortLevelsFor(model: string, thinking?: ThinkingConfig): readonly ReasoningEffort[] {
		const capability = this.capabilityFor(model)
		const body = resolveThinkingBody(thinking, capability)
		return body?.type === 'disabled' ? capability.effortWhenDisabled : capability.effort
	}

	reasoningEffortLevelsFor(model: string, thinking?: ThinkingConfig): readonly ReasoningEffort[] {
		return this.effortLevelsFor(model, thinking)
	}

	/**
	 * Whether a forced tool choice would be accepted, by the rule the request
	 * path refuses by ({@link assertForcedToolChoiceAccepted}): not on the
	 * models that refuse it, and not with manual extended thinking.
	 */
	acceptsForcedToolChoiceFor(model: string, thinking?: ThinkingConfig): boolean {
		return forcedToolChoiceAccepted(model, resolveThinkingBody(thinking, this.capabilityFor(model)))
	}

	/**
	 * Where to re-run a request `model` declined: the model the service
	 * recommends in `stop_details` when this credential's own model list has it,
	 * otherwise the next family of the same generation (see
	 * {@link refusalFallbackFromList}). Nothing the list does not confirm is
	 * returned, and a list that cannot be read answers `undefined` — the request
	 * then stays where it was refused, which is better than a 404 on a guess.
	 */
	async refusalFallbackFor(
		model: string,
		refusal: { recommendedModel?: string },
		signal?: AbortSignal,
	): Promise<string | undefined> {
		if (this.config.compatibleEndpoint === true) return undefined
		let listed: string[]
		try {
			listed = (await this.listModelsStrict(signal)).map((entry) => entry.id)
		} catch {
			if (signal?.aborted) throw signal.reason
			return undefined
		}
		const recommended = refusal.recommendedModel
		if (recommended && recommended !== model && listed.includes(recommended)) return recommended
		return refusalFallbackFromList(model, listed)
	}
}

/**
 * The menu this driver offers when the network cannot supply one.
 *
 * Module-level and exported so it can be READ without a client and without a
 * request. It was a literal inside a private method, which made the one
 * question worth asking of it unanswerable offline: does every model this
 * driver offers to an operator have a rate in `@namzu/sdk`'s price catalogue?
 *
 * It did not. Two of these three normalised to ids the catalogue had no row
 * for, so an operator who picked one off this menu got a run reporting its
 * cost as unknown — and, with a `costLimitUsd` set, a run refused outright.
 * That is a LOOKUP-KEY mismatch, and it is the failure the price catalogue's
 * own regeneration gate is structurally blind to: `--check` proves the
 * generated module is what its source produces, which says nothing about
 * whether the keys in it match what a driver actually reports. Only a test
 * that feeds real driver output through the real lookup can see it, and
 * `__tests__/pricing-conformance.test.ts` is that test.
 *
 * A model the vendor has retired is not offered here, and one it has
 * announced for retirement is not recommended: it still works until the
 * vendor says otherwise, and an operator who names it keeps it.
 */
export const OFFLINE_MODEL_CATALOGUE: readonly ModelInfo[] = [
	{
		id: 'claude-sonnet-5-5',
		name: 'Claude Sonnet 5.5',
		contextWindow: 1_000_000,
		inputPrice: 2.0,
		outputPrice: 10.0,
		supportsToolUse: true,
		supportsStreaming: true,
	},
	{
		id: 'claude-opus-4-8',
		name: 'Claude Opus 4.8',
		contextWindow: 1_000_000,
		inputPrice: 5.0,
		outputPrice: 25.0,
		supportsToolUse: true,
		supportsStreaming: true,
	},
	{
		id: 'claude-haiku-5-5',
		name: 'Claude Haiku 5.5',
		contextWindow: 1_000_000,
		maxOutputTokens: 128_000,
		inputPrice: 0.1,
		outputPrice: 0.5,
		supportsToolUse: true,
		supportsStreaming: true,
	},
	{
		id: 'claude-haiku-4-5-20251001',
		name: 'Claude Haiku 4.5',
		contextWindow: 200_000,
		maxOutputTokens: 64_000,
		inputPrice: 1.0,
		outputPrice: 5.0,
		supportsToolUse: true,
		supportsStreaming: true,
	},
]

/** The `query` a hosted search block's streamed input names, or `undefined`. */
function hostedSearchQuery(json: string | undefined): string | undefined {
	if (!json) return undefined
	try {
		const input = JSON.parse(json) as { query?: unknown }
		return typeof input.query === 'string' && input.query.trim().length > 0
			? input.query.trim()
			: undefined
	} catch {
		return undefined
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
