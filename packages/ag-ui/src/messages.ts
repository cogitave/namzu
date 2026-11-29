import type { Message as AGUIMessage, ContentPart } from '@ag-ui/core'
import { MessageSchema } from '@ag-ui/core/schemas'
import {
	type Message,
	type MessageAttachment,
	type ToolCall,
	type ToolResultBlock,
	type ToolResultContent,
	type UserMessage,
	plainTerminalText,
	toolResultToText,
} from '@namzu/sdk'
import { isCommandTool } from './command-tools.js'
import { AGUIRequestError } from './errors.js'

/**
 * `toNamzuMessages` does NOT read an inbound AG-UI message's `id` onto the
 * converted message's `BaseMessage.id`, even though it looks like the
 * obvious counterpart to `fromNamzuMessages` emitting one (below).
 *
 * The id a live AG-UI run's `TEXT_MESSAGE_START`/`CONTENT`/`END` events give
 * a client (`AGUITurnUI`, driven by the kernel's `message_started` /
 * `text_delta` stream events) is a STREAMING correlation id
 * (`stream-turn.ts`'s own `generateMessageId()` call, minted fresh per
 * request with no caller ever passing its `announceAs` parameter) —
 * DIFFERENT from the id `TurnRecorder` later stamps on the durable
 * `message` record for that same content (`BaseMessage.id`). A client that
 * dutifully round-trips the id it was actually given back through
 * `toNamzuMessages` would therefore hand `query()` an id its own session log
 * never recorded under, and every such turn would fail as
 * `stale_cached_history` (`'foreign'`) — confirmed empirically while
 * building this: a three-run AG-UI conversation that resent the assistant
 * message id `TEXT_MESSAGE_START` gave the client failed its second run
 * outright, because that id was never the durable one.
 *
 * `fromNamzuMessages` still emits the REAL durable id when its input came
 * from a fold read (`foldSessionMessages`/`log.messages()`), because that id
 * IS correct there — the mismatch is specific to the live per-message
 * streaming path, not to `BaseMessage.id` itself. Accepting an inbound id
 * back into `toNamzuMessages` needs the two id-minting paths unified first
 * (`stream-turn.ts` reusing the record's own id rather than minting its
 * own); until then this stays a one-way, display-only capability.
 */
export interface AGUIMessageOptions {
	/** Admit trusted system/developer messages; both become Namzu system messages. Default false. */
	readonly allowSystemMessages?: boolean
}

const fail = (message: string): never => {
	throw new AGUIRequestError(
		`Cannot convert AG-UI history: ${message}`,
		422,
		'INVALID_MESSAGE_HISTORY',
	)
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasToolErrorMetadata(metadata: unknown): boolean {
	if (!isObject(metadata) || !Object.hasOwn(metadata, 'namzu')) return false
	const namzu = metadata.namzu
	return isObject(namzu) && Object.hasOwn(namzu, 'isError') && namzu.isError === true
}

function inlineAttachment(
	kind: 'image' | 'document',
	data: string,
	mediaType: string,
	name?: string,
): MessageAttachment {
	if (!/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(mediaType)) {
		return fail('inline content requires a valid media type')
	}
	if (kind === 'image' && !mediaType.startsWith('image/')) {
		return fail('image content requires an image media type')
	}
	// Buffer.from is deliberately not the validator: it silently accepts malformed base64.
	if (!data || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
		return fail('inline content requires non-empty base64 bytes without a data URL prefix')
	}
	return {
		type: kind,
		data,
		mediaType,
		...(kind === 'document' && name !== undefined ? { name } : {}),
	}
}

function attachment(part: Exclude<ContentPart, { type: 'text' }>): MessageAttachment {
	switch (part.type) {
		case 'image':
		case 'document':
			if (part.source.type !== 'data') {
				return fail('URL and file-handle content is unsupported; supply inline base64 data')
			}
			return inlineAttachment(part.type, part.source.value, part.source.mimeType)
		case 'audio':
		case 'video':
			return fail(`${part.type} content is unsupported by Namzu messages`)
	}
}

/**
 * A tool message's content: plain text stays a string; parts become the SDK's
 * result blocks (text, inline image, inline document), in order. Anything that
 * cannot be carried (a URL or file handle, audio, video) is refused, never dropped.
 */
function toolContent(content: string | readonly ContentPart[]): ToolResultContent {
	if (typeof content === 'string') return content
	if (content.every((part) => part.type === 'text')) {
		return content.map((part) => (part.type === 'text' ? part.text : '')).join('')
	}
	return content.map((part): ToolResultBlock => {
		if (part.type === 'text') return { type: 'text', text: part.text }
		const attached = attachment(part)
		if (attached.type === 'image') {
			return { type: 'image', data: attached.data, mediaType: attached.mediaType }
		}
		if (attached.type === 'document') return attached
		return fail('unsupported tool result content')
	})
}

/** A part the 0.x protocol allowed (`binary`) and 1.0 removed: say so rather than "invalid". */
function hasLegacyBinaryPart(raw: unknown): boolean {
	if (!isObject(raw) || !Array.isArray(raw.content)) return false
	return raw.content.some((part) => isObject(part) && part.type === 'binary')
}

function userMessage(content: Extract<AGUIMessage, { role: 'user' }>['content']): UserMessage {
	if (typeof content === 'string') return { role: 'user', content }
	const text: string[] = []
	const attachments: MessageAttachment[] = []
	for (const part of content) {
		if (part.type === 'text') text.push(part.text)
		else attachments.push(attachment(part))
	}
	return {
		role: 'user',
		content: text.join('\n'),
		...(attachments.length > 0 ? { attachments } : {}),
	}
}

/**
 * Explicitly admit client history selected by the host; the adapter never calls this automatically.
 *
 * Activity and reasoning messages are display-only and are omitted, including encrypted reasoning.
 * Transport IDs, names and metadata are not prompt content or Namzu provider replay state. Encrypted
 * content on conversational messages/tool calls is refused because it cannot be faithfully restored.
 * The sole metadata projection is a tool's `namzu.isError === true` failure verdict, preserving
 * failures returned through the official AG-UI client. It never conveys execution authority.
 * User text parts are joined with newlines; attachments keep their relative order in the SDK's
 * separate attachment channel. URL/reference resolution and audio/video are unsupported.
 *
 * Every tool round must be complete, contiguous (apart from display-only messages), and unambiguous.
 * This converts historical results; it cannot approve or resume a pending client tool execution.
 * Admission failures throw AGUIRequestError with status 422 and code INVALID_MESSAGE_HISTORY.
 */
export function toNamzuMessages(
	messages: readonly AGUIMessage[],
	options: AGUIMessageOptions = {},
): Message[] {
	const result: Message[] = []
	const messageIds = new Set<string>()
	const callIds = new Set<string>()
	const pending = new Set<string>()
	const answered = new Set<string>()
	for (const [index, raw] of messages.entries()) {
		const parsed = MessageSchema.safeParse(raw)
		if (!parsed.success) {
			if (hasLegacyBinaryPart(raw)) {
				return fail(
					`binary content at message index ${index} is not part of AG-UI 1.0; send an image or document part with an inline data source`,
				)
			}
			return fail(`invalid message at index ${index}`)
		}
		const message = parsed.data
		if (!message.id) return fail(`empty message ID at index ${index}`)
		if (messageIds.has(message.id)) return fail(`duplicate message ID at index ${index}`)
		messageIds.add(message.id)
		if (message.role === 'activity' || message.role === 'reasoning') continue
		if (message.encryptedValue !== undefined) {
			return fail(`encrypted ${message.role} content is unsupported`)
		}
		if (pending.size > 0 && message.role !== 'tool') {
			return fail('unresolved tool calls must be answered before another conversational message')
		}
		switch (message.role) {
			case 'system':
			case 'developer':
				if (options.allowSystemMessages !== true) {
					return fail(`${message.role} messages require allowSystemMessages: true`)
				}
				result.push({ role: 'system', content: message.content })
				break
			case 'user':
				result.push(userMessage(message.content))
				break
			case 'assistant': {
				const toolCalls: ToolCall[] = []
				for (const call of message.toolCalls ?? []) {
					if (!call.id || !call.function.name) return fail('tool calls require an ID and name')
					if (callIds.has(call.id)) return fail('duplicate tool call ID')
					if (call.encryptedValue !== undefined) return fail('encrypted tool calls are unsupported')
					try {
						JSON.parse(call.function.arguments)
					} catch {
						return fail('tool call has invalid JSON arguments')
					}
					callIds.add(call.id)
					pending.add(call.id)
					toolCalls.push({
						id: call.id,
						type: 'function',
						function: { name: call.function.name, arguments: call.function.arguments },
					})
				}
				result.push({
					role: 'assistant',
					content: message.content ?? null,
					...(toolCalls.length > 0 ? { toolCalls } : {}),
				})
				break
			}
			case 'tool':
				if (answered.has(message.toolCallId)) {
					return fail('duplicate tool result')
				}
				if (!pending.delete(message.toolCallId)) {
					return fail('unmatched tool result')
				}
				answered.add(message.toolCallId)
				result.push({
					role: 'tool',
					toolCallId: message.toolCallId,
					content: toolContent(message.content),
					...(message.error !== undefined || hasToolErrorMetadata(message.metadata)
						? { isError: true }
						: {}),
				})
				break
		}
	}
	if (pending.size > 0) return fail('history ends with unresolved tool calls')
	return result
}

export interface FromNamzuMessagesOptions {
	/**
	 * AG-UI requires a unique non-empty id per message. A namzu message that
	 * came from the session's own fold carries `id` (`BaseMessage.id`, the
	 * durable record it was read back from) and that is used directly, so a
	 * client that round-trips the id unmodified through `toNamzuMessages` on
	 * its next call reconciles by id rather than by value. `${idPrefix}${index}`
	 * is the fallback for a message with none (one a caller constructed
	 * itself, never recorded). Default prefix `namzu-message-`.
	 */
	readonly idPrefix?: string
}

/**
 * A namzu conversation as AG-UI display history, for `ui.setInitialMessages`.
 *
 * Feed it the session's fold (`foldSessionMessages`), which applies every
 * `message_replaced`: an answer a guardrail blocked or rewrote, a review
 * replaced, or structured output overrode is shown as the turn settled it,
 * never as the model first wrote it. Text only: tool-result blocks are
 * flattened to text with a placeholder for anything that is not, reasoning
 * and attachments are not display history here, and system messages are
 * omitted.
 */
export function fromNamzuMessages(
	messages: readonly Message[],
	options: FromNamzuMessagesOptions = {},
): AGUIMessage[] {
	const prefix = options.idPrefix ?? 'namzu-message-'
	const result: AGUIMessage[] = []
	// Calls to a command tool: only their results are terminal output.
	const commandCalls = new Set<string>()
	for (const [index, message] of messages.entries()) {
		const id = message.id ?? `${prefix}${index}`
		switch (message.role) {
			case 'system':
				break
			case 'user':
				result.push({ id, role: 'user', content: message.content })
				break
			case 'assistant':
				for (const c of message.toolCalls ?? []) {
					if (isCommandTool(c.function.name)) commandCalls.add(c.id)
				}
				result.push({
					id,
					role: 'assistant',
					...(message.content !== null ? { content: message.content } : {}),
					...(message.toolCalls?.length
						? {
								toolCalls: message.toolCalls.map((call) => ({
									id: call.id,
									type: 'function' as const,
									function: { name: call.function.name, arguments: call.function.arguments },
								})),
							}
						: {}),
				})
				break
			case 'tool':
				result.push({
					id,
					role: 'tool',
					toolCallId: message.toolCallId,
					content: commandCalls.has(message.toolCallId)
						? plainTerminalText(toolResultToText(message.content))
						: toolResultToText(message.content),
					...(message.isError === true ? { metadata: { namzu: { isError: true } } } : {}),
				})
				break
		}
	}
	return result
}
