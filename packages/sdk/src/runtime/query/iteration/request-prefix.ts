import { createHash } from 'node:crypto'

import type { RequestWireShape } from '../../../types/common/index.js'
import type { Message } from '../../../types/message/index.js'
import type { RequestPrefixDigest } from '../../../types/session/events.js'

/**
 * Where a conversation's prompt cache can break, readable from the log
 * without its content.
 *
 * A provider cache reads the start of a request: the model, the tools, the
 * system text, then each message in order. Each of those is reduced here to a
 * short hash, and each request is compared with the one before it for the same
 * conversation. When the cached share of a request falls, the record beside it
 * says whether the model, the tools or the system text moved, or the first
 * earlier message that was not repeated in place. Nothing of the content is
 * kept: a hash of a message says only whether it changed.
 */

/** What the next request of a conversation is compared with. */
interface Earlier {
	readonly model: string
	readonly tools: string
	readonly system: string
	readonly params: string
	/** Hash of the reported wire shape; empty when the driver reported none. */
	readonly wire: string
	readonly items: readonly string[]
	/** How many of the last items were request-only: the next request does not repeat them. */
	readonly tail: number
}

/** Conversations kept, oldest dropped first. A long-running host holds many, a turn needs one. */
const MAX_CONVERSATIONS = 64
const earlier = new Map<string, Earlier>()

const hex = (text: string, length: number): string =>
	createHash('sha256').update(text).digest('hex').slice(0, length)

/** The parts of a message the model is sent; bookkeeping (time, id, cache hints) is left out. */
function wireOf(message: Message): string {
	const { role, content } = message
	const extra = message as unknown as Record<string, unknown>
	return JSON.stringify([
		role,
		content,
		extra.toolCalls,
		extra.toolCallId,
		extra.textParts,
		extra.attachments,
		(extra.source as { replayState?: unknown } | undefined)?.replayState,
	])
}

/**
 * A message the next request does not repeat: a request-only note, or the step's own
 * guidance, a system message sent after the history (a system message that opens the
 * conversation is part of the system text instead).
 */
const isRequestOnly = (message: Message): boolean => {
	if (message.role === 'system') return true
	const source = (message as { source?: { type?: string; kind?: string } }).source
	return source?.type === 'runtime-context' && source.kind === 'step-context'
}

export interface RequestPrefixInput {
	readonly conversation: string
	readonly model: string
	readonly tools: readonly unknown[] | undefined
	readonly messages: readonly Message[]
	/**
	 * What the driver reports it sent (see `TokenUsage.requestShape`); undefined when it does
	 * not say. The digest is computed from the SDK-level request, before the driver builds the
	 * wire request, so this is the only record of what the driver then kept or dropped.
	 */
	readonly wire?: RequestWireShape
	/** The request's settings that are not part of its start but can still move a cache (effort, speed, choice). */
	readonly params: unknown
}

export function digestRequestPrefix(input: RequestPrefixInput): RequestPrefixDigest {
	let opening = 0
	while (input.messages[opening]?.role === 'system') opening++
	const system = hex(
		input.messages
			.slice(0, opening)
			.map((message) => String(message.content))
			.join('\n\n'),
		12,
	)
	const rest = input.messages.slice(opening)
	const items = rest.map((message) => hex(wireOf(message), 6))
	let tail = 0
	while (tail < rest.length && isRequestOnly(rest[rest.length - 1 - tail] as Message)) tail++
	const model = hex(input.model, 12)
	const tools = hex(JSON.stringify(input.tools ?? []), 12)
	const params = hex(JSON.stringify(input.params ?? null), 12)
	// Only these three move `wire`: a developer item appearing for the first time in a
	// healthy conversation is not a change of how the driver talks to the backend.
	const wire = input.wire
		? hex(
				JSON.stringify([
					input.wire.cacheKey,
					input.wire.sessionHeader,
					input.wire.developerRefused === true,
				]),
				12,
			)
		: ''

	const before = earlier.get(input.conversation)
	let changed: RequestPrefixDigest['changed']
	let firstChangedItem: number | undefined
	if (before) {
		const moved: NonNullable<RequestPrefixDigest['changed']> = []
		if (before.model !== model) moved.push('model')
		if (before.tools !== tools) moved.push('tools')
		if (before.system !== system) moved.push('system')
		if (before.params !== params) moved.push('params')
		if (before.wire !== wire && before.wire !== '' && wire !== '') moved.push('wire')
		changed = moved
		// Only what the earlier request kept for good can be rewritten: its own request-only
		// tail is gone from this one by design.
		const stable = before.items.length - before.tail
		for (let at = 0; at < stable; at++) {
			if (items[at] !== before.items[at]) {
				firstChangedItem = at
				break
			}
		}
	}
	earlier.delete(input.conversation)
	earlier.set(input.conversation, { model, tools, system, params, wire, items, tail })
	while (earlier.size > MAX_CONVERSATIONS) {
		const oldest = earlier.keys().next().value
		if (oldest === undefined) break
		earlier.delete(oldest)
	}

	return {
		model,
		tools,
		system,
		params,
		items: items.join(''),
		...(input.wire
			? {
					cacheKey: input.wire.cacheKey,
					sessionHeader: input.wire.sessionHeader,
					developerRefused: input.wire.developerRefused === true,
				}
			: {}),
		...(changed ? { changed } : {}),
		...(firstChangedItem !== undefined ? { firstChangedItem } : {}),
	}
}

/** Test seam: forget what earlier requests held. */
export function resetRequestPrefixDigests(): void {
	earlier.clear()
}
