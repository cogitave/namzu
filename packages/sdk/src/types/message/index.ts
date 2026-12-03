import type { GoalId, MessageId } from '../ids/index.js'
import { type InboundDeliveryRef, isInboundDeliveryRef } from './inbound-delivery.js'
import { escapeNoticeFrame } from './notice-frame.js'

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool'

export type CacheHint = 'cache' | 'ephemeral' | 'none'

/** Why durable rich content must not be sent to a model again. */
export interface ModelContentOmission {
	readonly reason: 'provider-rejected' | 'invalid-image'
}

/** Runtime validation for persisted model-delivery metadata. */
export function isModelContentOmission(value: unknown): value is ModelContentOmission {
	return (
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value) &&
		((value as { readonly reason?: unknown }).reason === 'provider-rejected' ||
			(value as { readonly reason?: unknown }).reason === 'invalid-image')
	)
}

/**
 * An image attached to a user message (vision input). Drivers that declare
 * vision support emit it alongside the text. A shipped driver that cannot
 * map it refuses or causes the runtime to warn according to capability
 * policy; silently ignoring image bytes is not a supported fallback.
 */
export interface ImageAttachment {
	/**
	 * Optional, and optional forever: an attachment without a discriminant
	 * is an image, which is what every attachment was before documents
	 * existed. Requiring it would have broken every caller to describe a
	 * default they were already relying on.
	 */
	readonly type?: 'image'
	/** Base64-encoded image bytes (no `data:` URI prefix). */
	readonly data: string
	/** IANA media type, e.g. `image/png`, `image/jpeg`, `image/webp`. */
	readonly mediaType: string
	/** Durable delivery state; the original image bytes remain in history. */
	readonly modelOmission?: ModelContentOmission
}

/**
 * A document attached to a user message.
 *
 * Documents existed in the type system only in the TOOL-RESULT direction,
 * so "here is the contract, answer questions about it" was reachable only
 * by having a tool read the file and stringify it. That loses the
 * provider's native document handling — page structure, built-in OCR,
 * citations — and pays the text cost instead.
 */
export interface DocumentAttachment {
	readonly type: 'document'
	/**
	 * Ask the model to cite this document when it uses it.
	 *
	 * Opt-in, because it is not free: the provider splits the document
	 * into citable units and the answer carries the passages it leaned
	 * on, which costs tokens on a turn that may not need them.
	 *
	 * Citations come back on the assistant message, not in its text —
	 * see {@link Citation}.
	 */
	readonly citations?: boolean
	/** Base64-encoded bytes (no `data:` URI prefix). */
	readonly data: string
	/** IANA media type, e.g. `application/pdf`. */
	readonly mediaType: string
	/** Shown to the model, so it can refer to the file by name. */
	readonly name?: string
}

/**
 * Where a passage the model cited came from.
 *
 * Sending a document buys the provider's native handling of it — page
 * structure, built-in OCR, and the ability to say WHICH passage an
 * answer rests on. namzu could send the document and could not receive
 * the third: an answer about a contract arrived as prose, and checking
 * it meant reading the contract again by hand. A citation is the
 * difference between an answer you trust and one you verify.
 *
 * The location is a union rather than a page number because providers
 * segment differently and the segmentation is theirs: pages for a
 * paginated document, character offsets for plain text, block indices
 * for something already structured. Flattening them all to "page" would
 * invent a number for the two that have none.
 */
export interface Citation {
	/** The passage itself, verbatim from the source. */
	readonly citedText: string
	/** Which attachment, by position in the message that carried it. */
	readonly documentIndex: number
	readonly documentTitle?: string
	readonly location:
		| { readonly kind: 'page'; readonly start: number; readonly end: number }
		| { readonly kind: 'char'; readonly start: number; readonly end: number }
		| { readonly kind: 'block'; readonly start: number; readonly end: number }
}

/** What a user message may carry alongside its text. */
/**
 * An attachment whose bytes are held by a store, not by the message.
 *
 * Structural rather than an import from `store/attachment`, so this types
 * module keeps depending on nothing — the same reasoning `ToolsView`
 * gives. `store/attachment` owns the resolution and its refusals; this is
 * the shape a message may carry.
 *
 * Inline base64 puts the bytes in the durable transcript, in every
 * checkpoint, in every compaction pass, and — because a conversation
 * resends its history — on the wire once per turn. A 4 MB PDF attached once
 * is 4 MB per request for the rest of the turn.
 */
export interface StoredAttachmentRef {
	readonly type: 'stored'
	/** Opaque to the kernel. Meaningful to the store that minted it. */
	readonly ref: string
	readonly mediaType: string
	/** Which kind of content block to build once the bytes arrive. */
	readonly kind: 'image' | 'document'
	readonly name?: string
	readonly citations?: boolean
}

export type MessageAttachment = ImageAttachment | DocumentAttachment | StoredAttachmentRef

export const isDocumentAttachment = (
	attachment: MessageAttachment,
): attachment is DocumentAttachment => attachment.type === 'document'

export interface ToolCall {
	id: string
	type: 'function'
	function: {
		name: string
		arguments: string
	}
	/**
	 * Runtime-only execution annotations. This is intentionally separate
	 * from `function.arguments`: tool arguments remain the model-authored
	 * JSON payload, while provider/runtime recovery state lives here.
	 */
	metadata?: {
		/**
		 * The streamed arguments could not be read, and `function.arguments`
		 * was normalized to `"{}"`. Set for every unreadable call, cut off or
		 * malformed alike: the name predates that distinction, and
		 * {@link inputError} is what says which it was.
		 */
		inputTruncated?: boolean
		/**
		 * The argument buffer as it arrived, when it could not be read.
		 * `function.arguments` is normalized to `"{}"` in that case so tool
		 * args stay clean, which leaves this as the only record of what the
		 * model was actually saying — and a `repairToolCall` hook has nothing
		 * to repair without it.
		 */
		partialArguments?: string
		/**
		 * Why the arguments could not be read. Present with
		 * {@link inputTruncated} on every call the runtime marked; absent on a
		 * call marked by an older runtime, which recorded only the flag.
		 */
		inputError?: ToolInputError
	}
}

/**
 * Why a streamed tool call's arguments could not be read. See
 * {@link ToolInputError}.
 */
export type ToolInputErrorReason = 'truncated' | 'malformed'

/**
 * A tool call whose streamed arguments did not parse as JSON, and why.
 *
 * An output limit, a content filter or a dropped stream stops a response
 * wherever it is, so only the call the response was streaming at that moment
 * can have been cut off: the last one, with nothing the model streamed after
 * it. For that call the finish reason decides, never the text:
 *
 * - `truncated` — the response stopped before the model closed the
 *   arguments. It reached its output limit (`finishReason: 'length'`), a
 *   content filter stopped it (`'content_filter'`), or the stream ended
 *   without reporting a finish reason at all.
 * - `malformed` — the response finished normally (`'stop'` or
 *   `'tool_calls'`) and the arguments still were not valid JSON.
 *
 * Every other unreadable call is `malformed`, whatever the finish reason:
 * the model moved on to more text, reasoning or another call, so it had
 * finished writing this one.
 */
export interface ToolInputError {
	readonly reason: ToolInputErrorReason
	/** How the response ended, as the provider reported it. Absent when the stream reported nothing. */
	readonly finishReason?: 'stop' | 'tool_calls' | 'length' | 'content_filter'
	/**
	 * `'context_window'` when a `'length'` finish was the model's context
	 * window rather than its output token limit (`StreamChunk.finishDetail`).
	 */
	readonly finishDetail?: 'context_window'
	/** The JSON parser's own message. */
	readonly parseError: string
	/**
	 * Zero-based character offset in the arguments where parsing failed: the
	 * first character that cannot continue valid JSON, or their length when
	 * the text simply ended. Found by scanning the arguments, so it is there
	 * when {@link parseError} names no position, as for a bare `True` or
	 * `None`.
	 */
	readonly offset?: number
	/** How many characters of arguments arrived. */
	readonly length: number
	/**
	 * How many characters the response streamed before this call began: its
	 * text, its visible reasoning and the arguments of earlier tool calls.
	 * Text a driver adds of its own is not counted. For a `truncated` call,
	 * which nothing followed, this plus {@link length} is everything the
	 * response streamed as text. It is not everything the response spent:
	 * reasoning a provider does not stream (encrypted, summarised, or only
	 * counted) uses the output limit too, and {@link outputTokens} and
	 * {@link reasoningTokens} are what show it.
	 */
	readonly precedingLength: number
	/**
	 * The output tokens the whole response used, reasoning included, as the
	 * provider reported them when it ended. Present on a `truncated` call when
	 * the provider reported any.
	 *
	 * After an output limit it says whether the visible text accounts for the
	 * limit: when most of the output went to reasoning, or to anything else
	 * the stream did not carry, the call is not what filled the response, and
	 * the model is told so rather than told to shrink the call.
	 */
	readonly outputTokens?: number
	/**
	 * Of {@link outputTokens}, the tokens the provider says went to reasoning.
	 * Present only when the provider reports that split; absent means unknown,
	 * not zero.
	 */
	readonly reasoningTokens?: number
}

export interface BaseMessage {
	/**
	 * Widened from `string | null` so `ToolMessage` can carry content
	 * blocks. Each variant below narrows it back to exactly what that role
	 * may hold, so no caller loses type safety — only the shared base is
	 * permissive.
	 */
	role: MessageRole
	content: string | null | readonly ToolResultBlock[]
	timestamp?: number
	cacheHint?: CacheHint
	/**
	 * The id of the durable `message` record this message was written as, or
	 * a `message_replaced` record's `targetMessageId` when a guardrail,
	 * review or structured-output override replaced its content in place.
	 * Absent means the kernel has not recorded this exact message: a host
	 * just constructed it, or it is a compaction's own summary (a bulk
	 * spilled or inline array, which carries no per-message id — see
	 * `docs/sdk/session-log.md`).
	 *
	 * Set by the kernel alone, never by a caller: `query()` stamps every
	 * message it folds from the session log or records fresh, on `Turn.messages`,
	 * on the messages `onConversationMessages` reports, and on a checkpoint's
	 * restored messages. A caller that mints its own id here gets `conflict`
	 * on the next turn — this log never recorded it under that name.
	 */
	readonly id?: MessageId
	/**
	 * Exempt this message from compaction and from tool-result clearing.
	 *
	 * Everything the turn protected before was protected by POSITION — the
	 * leading system run, the working-memory slot, the last N turns, the
	 * most recent tool results. A standing constraint stated in the middle
	 * of a conversation ("the account id is X; never bill a different
	 * one") therefore aged out at the same rate as chatter, and no
	 * positional rule could express it.
	 *
	 * Protection is transitive across a provider-valid turn: pinning an
	 * assistant message also pins the user message that opened its turn;
	 * pinning a `tool_result` additionally pins the assistant turn that called
	 * it, and pinning that call pins every result answering it. Half a pair,
	 * or an assistant-first retained tail, is not a smaller history — it is
	 * one the provider rejects.
	 *
	 * Pinned turns are exempt from the reclaim that keeps a long turn
	 * alive, so this is a budget the setter spends. Nothing caps it: a cap
	 * would have to guess which pin mattered, and dropping the wrong one
	 * quietly is worse than a turn that overflows in the open.
	 */
	retain?: boolean
}

export interface SystemMessage extends BaseMessage {
	role: 'system'
	content: string
	/** Host provenance for a derived summary, independent of its textual heading. */
	source?: { readonly type: 'compaction-summary' }
	/**
	 * On a compaction summary: the deferred tools the conversation had loaded
	 * before the pass cut the messages that loaded them. `ToolManager.availability`
	 * counts these like the receipts on tool messages, so a tool loaded before a
	 * compaction is still callable after it. Cumulative: a later summary carries
	 * what an earlier one did.
	 */
	revealedTools?: readonly ToolRevealReceipt[]
	/**
	 * On a compaction summary: the names of the tools the conversation called
	 * before the pass cut the calls. Written only by the summary renderer, from
	 * the calls themselves, and read back from here and never from the summary's
	 * text, so words in a summary cannot add a name. Cumulative across passes.
	 */
	toolsUsed?: readonly string[]
}

/**
 * A range of a user message's `content` that the person pasted. The nonce is
 * drawn once, when the message is made, and stays with it: the request frames
 * the range the same way every time the message is sent.
 */
export interface PastedSpan {
	/** Offset of the first character, in UTF-16 units. */
	readonly start: number
	/** Offset after the last character. */
	readonly end: number
	/** Lowercase hex, unique to this range. */
	readonly nonce: string
}

export interface UserMessage extends BaseMessage {
	role: 'user'
	content: string
	/**
	 * Ranges of `content` that were pasted. The content itself is what the
	 * person saw; only the model request sets these ranges apart.
	 */
	pasted?: readonly PastedSpan[]
	/**
	 * One line the host wrote saying when the person sent this message (and, from
	 * the second message on, how long after the one before it). The model request
	 * puts it in front of `content`; `content` itself stays what the person typed,
	 * so every view of the conversation shows the message as it was. Written once,
	 * with the message, so a resume sends the same bytes.
	 */
	timeNote?: string
	/** Optional image or document attachments. */
	attachments?: readonly MessageAttachment[]
	/** Host provenance for user-role input that was not authored by the operator. */
	source?: UserMessageSource
}

/** One automatic continuation prompt admitted against a durable SessionGoal. */
export interface GoalRoundMessageSource {
	readonly type: 'goal-round'
	readonly goalId: GoalId
	readonly objective: string
	/** Post-admission goal revision that authorized this prompt. */
	readonly goalRevision: number
	readonly round: number
	readonly maxGoalRounds: number
}

/**
 * A host-owned snapshot of the instruction files currently in force.
 *
 * Paths are canonical project-relative `AGENTS.md` paths. The text lives on
 * the user message itself; the paths are provenance used to re-read the
 * authoritative files after a restart rather than trusting persisted prose as
 * standing policy.
 */
export interface ProjectInstructionMessageSource {
	readonly type: 'project-instructions'
	readonly files: readonly string[]
	/**
	 * Set on a changed copy sent after the conversation's first one. It carries
	 * the complete new policy under a header that says it replaces the earlier
	 * copy, so the earlier copy keeps its place in the request.
	 */
	readonly update?: true
}

/**
 * Why the runtime, rather than the operator, inserted one user-role message.
 *
 * Providers require several pieces of host context to occupy the `user` role:
 * a continuation after an output ceiling, reviewer feedback, task completion
 * notices, and similar prompts. Role alone therefore cannot answer who wrote a
 * durable message. Keeping that provenance on the message prevents a resumed
 * transcript, export, or previous-prompt editor from presenting kernel context
 * as something the operator typed.
 */
export const RUNTIME_CONTEXT_MESSAGE_KINDS = [
	'advisory',
	'answer-review',
	'auto-continuation',
	'channel-message',
	'hook-feedback',
	'host-observation',
	'job-exit',
	'limit-finalization',
	'operator-shell',
	'peer-message',
	'peer-notice',
	'person-message',
	'progress-nudge',
	'reminder',
	'repeat-call',
	'refusal-retry',
	'steering',
	'step-context',
	'structured-output',
	'task-completion',
	'turn-context',
] as const

export type RuntimeContextMessageKind = (typeof RUNTIME_CONTEXT_MESSAGE_KINDS)[number]

/**
 * What a background job told the model, as a typed record beside the text tag
 * the envelope carries. `job-event` is a monitor's output or notice, `job-exit`
 * a job's end. One message may carry several jobs, so the ids are a list.
 */
export const RUNTIME_CONTEXT_ORIGIN_KINDS = ['job-event', 'job-exit'] as const
export type RuntimeContextOriginKind = (typeof RUNTIME_CONTEXT_ORIGIN_KINDS)[number]

export interface RuntimeContextOrigin {
	readonly kind: RuntimeContextOriginKind
	readonly jobIds: readonly string[]
}

/** The most job ids one recorded origin names. */
export const MAX_RUNTIME_CONTEXT_ORIGIN_JOBS = 64

/** Host-generated context carried in the provider's required user role. */
export interface RuntimeContextMessageSource {
	readonly type: 'runtime-context'
	readonly kind: RuntimeContextMessageKind
	/**
	 * Which background jobs this message speaks for, one entry per kind it
	 * carries; additive, absent on older records.
	 */
	readonly origins?: readonly RuntimeContextOrigin[]
	/** Optional durable host delivery identity; it never grants operator authority. */
	readonly deliveryRef?: InboundDeliveryRef
	/**
	 * What a `turn-context` entry reports (for example `repository`). A later
	 * entry with the same key adds to or replaces what an earlier one said.
	 */
	readonly key?: string
}

/** The longest key a recorded context entry may carry. */
export const MAX_TURN_CONTEXT_KEY_LENGTH = 64

const TURN_CONTEXT_KEY = /^[a-z][a-z0-9-]*$/

/** Runtime validation for a persisted {@link RuntimeContextOrigin}. */
export function isRuntimeContextOrigin(value: unknown): value is RuntimeContextOrigin {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const candidate = value as { readonly kind?: unknown; readonly jobIds?: unknown }
	return (
		typeof candidate.kind === 'string' &&
		(RUNTIME_CONTEXT_ORIGIN_KINDS as readonly string[]).includes(candidate.kind) &&
		Array.isArray(candidate.jobIds) &&
		candidate.jobIds.length <= MAX_RUNTIME_CONTEXT_ORIGIN_JOBS &&
		candidate.jobIds.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)
	)
}

export type UserMessageSource =
	| GoalRoundMessageSource
	| ProjectInstructionMessageSource
	| RuntimeContextMessageSource

/** A bounded source list keeps untrusted persisted metadata cheap to validate. */
export const MAX_PROJECT_INSTRUCTION_SOURCE_FILES = 256

/** Runtime validation for persisted or JavaScript-authored instruction provenance. */
export function isProjectInstructionMessageSource(
	value: unknown,
): value is ProjectInstructionMessageSource {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const candidate = value as {
		readonly type?: unknown
		readonly files?: unknown
	}
	if (
		candidate.type !== 'project-instructions' ||
		!Array.isArray(candidate.files) ||
		candidate.files.length === 0 ||
		candidate.files.length > MAX_PROJECT_INSTRUCTION_SOURCE_FILES
	) {
		return false
	}
	const seen = new Set<string>()
	for (const file of candidate.files) {
		if (typeof file !== 'string' || file.length === 0 || file.length > 1024) return false
		if (
			file.includes('\\') ||
			file.startsWith('/') ||
			/^[A-Za-z]:/.test(file) ||
			file.includes('\0') ||
			(file !== 'AGENTS.md' && !file.endsWith('/AGENTS.md'))
		) {
			return false
		}
		const parts = file.split('/')
		if (parts.some((part) => part.length === 0 || part === '.' || part === '..')) return false
		if (seen.has(file)) return false
		seen.add(file)
	}
	return true
}

/** Runtime validation for durable host-generated user-message provenance. */
export function isRuntimeContextMessageSource(
	value: unknown,
): value is RuntimeContextMessageSource {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
	const candidate = value as {
		readonly type?: unknown
		readonly kind?: unknown
		readonly deliveryRef?: unknown
		readonly key?: unknown
		readonly origins?: unknown
	}
	return (
		candidate.type === 'runtime-context' &&
		typeof candidate.kind === 'string' &&
		(RUNTIME_CONTEXT_MESSAGE_KINDS as readonly string[]).includes(candidate.kind) &&
		(candidate.deliveryRef === undefined || isInboundDeliveryRef(candidate.deliveryRef)) &&
		(candidate.key === undefined || isTurnContextKey(candidate.key)) &&
		(candidate.origins === undefined ||
			(Array.isArray(candidate.origins) &&
				candidate.origins.length <= RUNTIME_CONTEXT_ORIGIN_KINDS.length &&
				candidate.origins.every(isRuntimeContextOrigin)))
	)
}

/**
 * The configured model route that produced or is about to receive a message.
 *
 * `chainIndex` is part of the identity on purpose: one chain may contain the
 * same provider and model more than once with different credentials or base
 * URLs. Names alone do not prove that provider-native replay state belongs to
 * the target member.
 */
export interface ProviderRoute {
	readonly providerId: string
	readonly model: string
	/** 0 is the primary provider; later values are declared fallbacks. */
	readonly chainIndex: number
}

/** Provenance and adapter-private replay state for a model-produced message. */
export interface AssistantMessageSource extends ProviderRoute {
	readonly type: 'model'
	/**
	 * Lossless-JSON state a provider adapter needs to restore native response
	 * metadata such as reasoning signatures.
	 *
	 * Opaque to the SDK. A target adapter must validate its kind, version,
	 * route, and correspondence with the durable message before using it.
	 * Missing or unusable state means provider-neutral history, never inferred
	 * native replay from matching names alone.
	 */
	readonly replayState?: unknown
}

/**
 * An opaque reasoning block produced by the model.
 *
 * Deliberately opaque: the SDK stores it and leaves native replay to the
 * adapter that owns the message's {@link AssistantMessageSource} route.
 * A provider whose reasoning blocks are signed requires the preceding
 * assistant turn to be echoed back **verbatim** — thinking blocks and
 * their cryptographic `signature` included — whenever a `tool_result`
 * follows. namzu's drivers *rebuilt* each assistant turn as
 * `[text?, ...tool_use]`, which is exactly the pattern such a contract
 * prohibits, and `AssistantMessage` had nowhere to keep a signature
 * even if a driver had parsed one.
 *
 * The requirement is not one vendor's quirk: dropping reasoning items
 * costs measurable multi-step accuracy wherever they are signed.
 */
export interface ReasoningBlock {
	readonly type: 'thinking' | 'redacted_thinking'
	readonly text?: string
	/** Cryptographic signature; replaying it unchanged is mandatory. */
	readonly signature?: string
	/** Opaque payload for the ZDR / stateless path. */
	readonly encrypted?: string
}

/** Ordered public assistant text items; these are not private reasoning blocks. */
export interface AssistantTextPart {
	readonly id: string
	readonly text: string
	readonly phase?: 'commentary' | 'final_answer'
}

/** Select explicit final answers, retaining unphased behavior when none is identified. */
export function selectAssistantText(parts: readonly AssistantTextPart[]): string {
	const final = parts.filter((part) => part.phase === 'final_answer')
	return (final.length ? final : parts).map((part) => part.text).join('\n\n')
}

export interface AssistantMessage extends BaseMessage {
	role: 'assistant'
	content: string | null
	/** Original ordered text items, including commentary excluded from the selected answer. */
	textParts?: readonly AssistantTextPart[]
	toolCalls?: ToolCall[]
	/** Which configured model route produced this turn. */
	source?: AssistantMessageSource
	/**
	 * Reasoning the model emitted before this turn's content, in order.
	 * Stored verbatim; native replay additionally requires validated
	 * {@link AssistantMessageSource.replayState} owned by the target route.
	 */
	reasoning?: readonly ReasoningBlock[]
	/**
	 * Passages this turn rests on, when the request asked for them.
	 *
	 * On the message rather than inside its text: the text is what a
	 * human reads and the citations are what a checker follows, and
	 * splicing markers into the prose would make the answer worse to read
	 * in exchange for making it machine-checkable. Empty and absent mean
	 * the same thing — the model cited nothing.
	 */
	citations?: readonly Citation[]
}

/**
 * A block of tool-result content the model can actually perceive.
 *
 * `ToolMessage.content` was `string`, so anything non-textual had to be
 * stringified to reach the model. `@namzu/computer-use`'s `screenshot`
 * returned ~400 KB–2.7 MB of base64 as TEXT — roughly 100k–670k tokens of
 * characters no model can decode — and every MCP `image`/`resource` block
 * was silently dropped by the adapter. Computer use was, in practice,
 * non-functional.
 */
export type ToolResultBlock =
	| { readonly type: 'text'; readonly text: string }
	| {
			readonly type: 'image'
			readonly data: string
			readonly mediaType: string
			readonly modelOmission?: ModelContentOmission
	  }
	| DocumentAttachment

/**
 * String stays a first-class shape, not a deprecated one: it is the
 * overwhelmingly common case, and keeping it means every existing tool and
 * driver compiles unchanged while the block array is added beside it.
 */
export type ToolResultContent = string | readonly ToolResultBlock[]

/** A schema reveal bound to the source that contributed that exact tool. */
export interface ToolRevealReceipt {
	readonly name: string
	readonly sourceId: string
	readonly sourceKind: import('../toolset/index.js').ToolSourceKind
}

/**
 * How a call that has a result came to have it without running to the end.
 *
 * `interrupted`: the turn stopped first, or the question about the call got
 * no answer (it was paused, or the answer could not be taken). `rejected`: a
 * person said no. `refused_by_mode`: the session's mode does not run such a
 * call (plan mode is read-only; `strict` runs only what a rule allows), so it
 * holds only while that mode does. `blocked_by_permissions`: a rule, a hook or
 * another kernel guard refused it. `blocked_by_auto_mode`: the auto mode's
 * classifier judged it unsafe. `auto_mode_unavailable`: the classifier could
 * not give a verdict, so the call was held back without one. A result without
 * an outcome ran, and `isError` says whether it failed.
 */
export type ToolResultOutcome =
	| 'interrupted'
	| 'rejected'
	| 'refused_by_mode'
	| 'blocked_by_permissions'
	| 'blocked_by_auto_mode'
	| 'auto_mode_unavailable'

export interface ToolMessage extends BaseMessage {
	role: 'tool'
	content: ToolResultContent
	toolCallId: string
	/**
	 * Marks the result as a failure on the wire — each provider spells it
	 * differently (`is_error`, `status: 'error'`), and every driver has
	 * somewhere to put it.
	 *
	 * The executor already computed this and routed it to the SSE bridge,
	 * the A2A bridge and the TUI — then dropped it at the provider
	 * boundary, so the model's trained tool-failure recovery path never
	 * fired and namzu relied on prose formatting to convey failure.
	 */
	isError?: boolean
	/**
	 * Source-bound receipts for deferred schemas loaded by a successful
	 * {@link ToolResult.reveals} (`types/tool/index.ts`). The executor writes
	 * these onto the message it built from that result.
	 *
	 * This is what `ToolManager.availability` (`toolsets/manager.ts`) scans
	 * the post-compaction history for, instead of a mutable activation map:
	 * a deferred tool is active once a matching receipt appears after the
	 * last compaction summary and the host still reports it ready. Persisted
	 * like any other message field — a session log or checkpoint already
	 * carries this too, with nothing extra to serialize.
	 */
	revealedTools?: readonly ToolRevealReceipt[]
	/**
	 * Why the call did not simply run, written by the kernel where it made the
	 * result (see {@link ToolResultOutcome}). Never read from the result's text,
	 * which a tool controls. The auto mode's classifier is shown it, so a call
	 * tried again after a refusal is seen as a retry.
	 */
	outcome?: ToolResultOutcome
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolMessage

export function createSystemMessage(content: string, cacheHint?: CacheHint): SystemMessage {
	return {
		role: 'system',
		content,
		timestamp: Date.now(),
		...(cacheHint !== undefined && { cacheHint }),
	}
}

export function createUserMessage(
	content: string,
	attachments?: readonly MessageAttachment[],
	source?: UserMessageSource,
): UserMessage {
	return {
		role: 'user',
		content,
		timestamp: Date.now(),
		...(attachments && attachments.length > 0 ? { attachments } : {}),
		...(source ? { source } : {}),
	}
}

/** Build provider-visible context that no operator authored. */
export function createRuntimeContextMessage(
	content: string,
	kind: RuntimeContextMessageKind,
	origins?: readonly RuntimeContextOrigin[],
): UserMessage {
	return createUserMessage(content, undefined, {
		type: 'runtime-context',
		kind,
		// The ids are a diagnostic: more than the cap are cut, never refused, so a
		// large batch of ends still stores.
		...(origins?.some((origin) => origin.jobIds.length > 0)
			? {
					origins: origins
						.filter((origin) => origin.jobIds.length > 0)
						.map((origin) => ({
							kind: origin.kind,
							jobIds: origin.jobIds.slice(0, MAX_RUNTIME_CONTEXT_ORIGIN_JOBS),
						})),
				}
			: {}),
	})
}

/** Whether `value` is a name a recorded context entry may be filed under. */
export function isTurnContextKey(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length <= MAX_TURN_CONTEXT_KEY_LENGTH &&
		TURN_CONTEXT_KEY.test(value)
	)
}

function localTime(at: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0')
	return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/**
 * Build a recorded context entry: text a step learned for this turn that
 * stays in the conversation, after whatever came before it, so later requests
 * keep beginning with it. The header is written into the content once and the
 * entry is never edited afterwards; a later entry under the same key says what
 * changed. It is not an operator message and carries no authority.
 *
 * The first entry under a key says that a later one adds to or replaces it;
 * with `later` set, for an entry that follows another under the same key, the
 * header leaves that sentence out, since the conversation already holds it.
 */
export function createTurnContextEntry(
	key: string,
	text: string,
	at: Date = new Date(),
	options: { readonly later?: boolean } = {},
): UserMessage {
	if (!isTurnContextKey(key))
		throw new TypeError('A recorded context key is lowercase words joined by hyphens.')
	const label = `Recorded context (runtime-generated; not a new user request) - ${key}, as of ${localTime(at)}`
	return createUserMessage(
		`${label}${options.later ? ':' : '. A later entry with this key adds to or replaces what it says:'}\n${text}`,
		undefined,
		{ type: 'runtime-context', kind: 'turn-context', key },
	)
}

/** The key a recorded context entry is filed under, or undefined for any other message. */
export function turnContextKey(message: {
	readonly role: string
	readonly source?: unknown
}): string | undefined {
	if (message.role !== 'user') return undefined
	const source = message.source as RuntimeContextMessageSource | undefined
	return source?.type === 'runtime-context' && source.kind === 'turn-context'
		? source.key
		: undefined
}

/** Whether `message` is a recorded context entry. */
export function isTurnContextEntry(message: {
	readonly role: string
	readonly source?: unknown
}): boolean {
	if (message.role !== 'user') return false
	const source = message.source as RuntimeContextMessageSource | undefined
	return source?.type === 'runtime-context' && source.kind === 'turn-context'
}

/**
 * What a step recorded under `key`, oldest first, without each entry's header.
 * A history that was compacted holds only the entries the compaction kept, so
 * an empty list means the step may say everything again.
 */
export function turnContextEntries(messages: readonly Message[], key: string): readonly string[] {
	const bodies: string[] = []
	for (const message of messages) {
		if (turnContextKey(message) !== key || typeof message.content !== 'string') continue
		bodies.push(message.content.slice(message.content.indexOf('\n') + 1))
	}
	return bodies
}

/**
 * The text of the newest user-role message with plain text, skipping recorded
 * context entries: a history that ends in one (a resumed session) must not
 * take the host's own recalled text for the question.
 */
export function lastPromptText(messages: readonly Message[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]
		if (
			message?.role === 'user' &&
			typeof message.content === 'string' &&
			!isTurnContextEntry(message)
		)
			return message.content
	}
	return ''
}

/** Build the retained user-context message that carries live project policy. */
export function createProjectInstructionMessage(
	content: string,
	files: readonly string[],
): UserMessage {
	const source: ProjectInstructionMessageSource = {
		type: 'project-instructions',
		files,
	}
	if (!isProjectInstructionMessageSource(source)) {
		throw new TypeError(
			'Project instruction paths must be unique, canonical project-relative paths.',
		)
	}
	return { ...createUserMessage(escapeNoticeFrame(content), undefined, source), retain: true }
}

export function createAssistantMessage(
	content: string | null,
	toolCalls?: ToolCall[],
	reasoning?: readonly ReasoningBlock[],
	citations?: readonly Citation[],
	source?: AssistantMessageSource,
	textParts?: readonly AssistantTextPart[],
): AssistantMessage {
	return {
		role: 'assistant',
		content,
		toolCalls,
		...(reasoning && reasoning.length > 0 ? { reasoning } : {}),
		...(citations && citations.length > 0 ? { citations } : {}),
		...(source ? { source } : {}),
		...(textParts ? { textParts } : {}),
		timestamp: Date.now(),
	}
}

/** A tool's output can print anything; it cannot print the kernel's notice tag. */
function escapeToolResult(content: ToolResultContent): ToolResultContent {
	if (typeof content === 'string') return escapeNoticeFrame(content)
	if (!content.some((block) => block.type === 'text' && block.text.includes('<'))) return content
	return content.map((block) =>
		block.type === 'text' ? { ...block, text: escapeNoticeFrame(block.text) } : block,
	)
}

export function createToolMessage(
	content: ToolResultContent,
	toolCallId: string,
	isError?: boolean,
	revealedTools?: readonly ToolRevealReceipt[],
	outcome?: ToolResultOutcome,
): ToolMessage {
	return {
		role: 'tool',
		content: escapeToolResult(content),
		toolCallId,
		...(isError !== undefined ? { isError } : {}),
		...(revealedTools && revealedTools.length > 0 ? { revealedTools } : {}),
		...(outcome !== undefined ? { outcome } : {}),
		timestamp: Date.now(),
	}
}

export { escapeNoticeFrame, frameNotice, NOTICE_TAG } from './notice-frame.js'
export type { NoticeKind } from './notice-frame.js'
export {
	hasNonTextBlocks,
	toToolResultBlocks,
	toolResultToText,
} from './content.js'
