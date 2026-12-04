import type { Message, MessageAttachment, ToolResultBlock } from '../types/message/index.js'
import { findRetainedIndices } from './retention.js'
import {
	estimateMessagesTokensForModel,
	estimateRichContentTokens,
	estimateTextTokens,
} from './token-estimate.js'

const MAX_RETAINED_IMAGES = 16
const MAX_RETAINED_IMAGE_BYTES = 8 * 1024 * 1024

type RichBlock = MessageAttachment | Exclude<ToolResultBlock, { type: 'text' }>

function isImage(block: RichBlock): boolean {
	return block.type === 'stored' ? block.kind === 'image' : block.type !== 'document'
}

function label(text: string): string {
	return text.replace(/\s+/g, ' ').trim().slice(0, 100)
}

export function compactedImageMarker(block: RichBlock, source: string): string {
	const name = 'name' in block && block.name ? ` "${label(block.name)}"` : ''
	return `[image omitted by compaction: ${label(source)}${name} (${label(block.mediaType)})]`
}

/**
 * Fit images around the retained text and the summary. Keep a small recent
 * set, including when a single tool call returned a batch of images.
 * Replacements leave the producing call, caption and result ID in place.
 */
export function fitRetainedImages(
	messages: Message[],
	tokenLimit: number,
	model?: string,
	tail?: { readonly start: number; readonly tokens: number },
): Message[] {
	const items: {
		index: number
		itemIndex: number
		block: RichBlock
		tokens: number
		marker: string
		tool: boolean
	}[] = []
	const tools = new Map<string, string>()
	let newestUser = -1
	for (const [index, message] of messages.entries()) {
		if (message.role === 'user') newestUser = index
		if (message.role === 'assistant') {
			for (const call of message.toolCalls ?? []) tools.set(call.id, call.function.name)
		}
		const tool = message.role === 'tool'
		const blocks =
			message.role === 'user' ? message.attachments : tool ? message.content : undefined
		if (!Array.isArray(blocks)) continue
		for (const [itemIndex, block] of (
			blocks as readonly (RichBlock | { type: 'text' })[]
		).entries()) {
			if (block.type === 'text' || !isImage(block)) continue
			if ('modelOmission' in block && block.modelOmission) continue
			const source = tool ? (tools.get(message.toolCallId) ?? 'tool result') : 'user attachment'
			items.push({
				index,
				itemIndex,
				block,
				tokens: estimateRichContentTokens(block, model, tool),
				marker: compactedImageMarker(block, source),
				tool,
			})
		}
	}
	if (items.length === 0) return messages

	let promptTokens = estimateMessagesTokensForModel(messages, model)
	let tailTokens = tail ? estimateMessagesTokensForModel(messages.slice(tail.start), model) : 0
	let count = items.length
	let bytes = items.reduce((sum, { block }) => sum + ('data' in block ? block.data.length : 0), 0)
	const retained = findRetainedIndices(messages)
	const omitted = new Map<number, Map<number, string>>()
	// Old tool observations go first. Within the latest user turn, keep the
	// newest observations regardless of which role supplied them.
	const priority = (item: (typeof items)[number]) =>
		item.index >= newestUser ? 2 : item.tool ? 0 : 1
	for (const item of [...items].sort((a, b) => priority(a) - priority(b))) {
		if (retained.has(item.index)) continue
		const overTail = tail && tailTokens > tail.tokens
		const overPrompt =
			promptTokens > tokenLimit || count > MAX_RETAINED_IMAGES || bytes > MAX_RETAINED_IMAGE_BYTES
		if (!overPrompt && !overTail) break
		if (overTail && !overPrompt && item.index < tail.start) continue
		let blocks = omitted.get(item.index)
		if (!blocks) {
			blocks = new Map()
			omitted.set(item.index, blocks)
		}
		blocks.set(item.itemIndex, item.marker)
		const saved = item.tokens - estimateTextTokens(`\n${item.marker}`)
		promptTokens -= saved
		if (tail && item.index >= tail.start) tailTokens -= saved
		if ('data' in item.block) bytes -= item.block.data.length
		count--
	}
	if (omitted.size === 0) return messages

	return messages.map((message, index) => {
		const blocks = omitted.get(index)
		if (!blocks) return message
		if (message.role === 'tool' && typeof message.content !== 'string') {
			return {
				...message,
				content: message.content.map((block, itemIndex): ToolResultBlock => {
					const marker = blocks.get(itemIndex)
					return marker ? { type: 'text', text: marker } : block
				}),
			}
		}
		if (message.role === 'user') {
			const { attachments, ...rest } = message
			const kept = attachments?.filter((_, itemIndex) => !blocks.has(itemIndex)) ?? []
			const markers = attachments?.flatMap((_, itemIndex) => blocks.get(itemIndex) ?? []) ?? []
			return {
				...rest,
				content: [message.content, ...markers].filter(Boolean).join('\n'),
				...(kept.length > 0 ? { attachments: kept } : {}),
			}
		}
		return message
	})
}
