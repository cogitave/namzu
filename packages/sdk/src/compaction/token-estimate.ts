import { Buffer } from 'node:buffer'
import { CHARS_PER_TOKEN } from '../constants/limits.js'
import {
	pngSize,
	screenshotLimitsForModel,
	screenshotTargetSize,
} from '../tools/builtins/computer-use-image.js'
import type { Message, MessageAttachment, ToolResultBlock } from '../types/message/index.js'

// Heuristic allowances, not provider billing formulas or upper bounds. Encoded
// byte length depends on compression, not the number of visual tokens. The
// provider's measured prompt usage replaces these guesses after the next call.
const IMAGE_TOKENS = 1_024
const DOCUMENT_TOKENS = 4_096
const OMITTED_IMAGE_TOKENS = 64

export function estimateRichContentTokens(
	block: Exclude<ToolResultBlock, { type: 'text' }> | MessageAttachment,
	model = '',
	toolResult = false,
): number {
	const id = model.toLowerCase().split('/').at(-1) ?? ''
	const limits = screenshotLimitsForModel(model)
	const gemini = /^gemini-[34](?:[.-]|$)/.test(id)
	const modernPatches = /^(?:gpt-6-astra|gpt-5\.[456])(?:[.-]|$)/.test(id)
	const widePatches = /^gpt-5\.2(?:-|$)/.test(id)
	let tileCost = 0
	if (/^gpt-5(?:\.1)?(?:-20|$)/.test(id)) tileCost = 140
	if (/^gpt-4o-mini(?:-|$)/.test(id)) tileCost = 5667
	if (/^gpt-4(?:o|\.1)(?:-20|$)/.test(id)) tileCost = 170

	let visualLimit = IMAGE_TOKENS
	if (id.startsWith('claude-')) visualLimit = limits.maxTiles
	if (gemini) visualLimit = 1120
	if (modernPatches) visualLimit = 3000
	if (widePatches) visualLimit = 7373
	if (tileCost) visualLimit = Math.ceil(4.5 * tileCost)
	if (block.type === 'stored') return block.kind === 'image' ? visualLimit : DOCUMENT_TOKENS
	if (block.type === 'document') return DOCUMENT_TOKENS
	if (block.modelOmission) return OMITTED_IMAGE_TOKENS
	// Read just the PNG header. Other raster formats use the model allowance.
	if (
		gemini ||
		block.mediaType !== 'image/png' ||
		block.data.length < 32 ||
		!block.data.startsWith('iVBORw0KGgo')
	)
		return visualLimit
	const header = Buffer.from(block.data.slice(0, 32), 'base64')
	if (header.length < 24 || header.toString('ascii', 12, 16) !== 'IHDR') return visualLimit
	const { width, height } = pngSize(header)
	if (!width || !height) return visualLimit
	if (modernPatches || widePatches) {
		let edge = 2048
		let patchLimit = widePatches ? 6144 : 2500
		// Tool observations use high detail. Recent families can use original
		// resolution by default for pasted images.
		if (!toolResult && /^gpt-5\.5(?:-|$)/.test(id)) {
			edge = 6000
			patchLimit = 10_000
		}
		if (!toolResult && /^(?:gpt-6-astra|gpt-5\.6)(?:-|$)/.test(id)) {
			edge = 65_535
			patchLimit = 30_000
		}
		const scale = Math.min(1, edge / Math.max(width, height))
		const patches = Math.ceil((width * scale) / 32) * Math.ceil((height * scale) / 32)
		return Math.ceil(1.2 * Math.min(patchLimit, patches))
	}
	if (tileCost) {
		const scale = Math.min(1, 2048 / Math.max(width, height), 768 / Math.min(width, height))
		return (
			Math.floor(tileCost / 2) +
			tileCost * Math.ceil((width * scale) / 512) * Math.ceil((height * scale) / 512)
		)
	}
	const sized = screenshotTargetSize(width, height, limits)
	return Math.ceil(sized.width / 28) * Math.ceil(sized.height / 28)
}

/**
 * Provider-neutral prompt estimate shared by triggers, retention and eviction.
 *
 * Text and tool inputs use the existing characters-per-token approximation.
 * Images and documents have an explicit allowance independent of compression
 * and fall back to an allowance for legacy stored images and formats without
 * cheaply available dimensions. Exact costs depend on the serving model. In
 * particular, serialized base64 is never treated as model-visible prose.
 */
export function estimateMessageTokens(message: Message): number {
	return estimateMessageTokensForModel(message)
}

export function estimateMessageTokensForModel(message: Message, model?: string): number {
	let chars = 0
	let rich = 0
	if (typeof message.content === 'string') chars += message.content.length
	else if (message.content) {
		for (const block of message.content) {
			if (block.type === 'text') chars += block.text.length
			else {
				rich += estimateRichContentTokens(block, model, message.role === 'tool')
				if (block.type === 'document') chars += block.name?.length ?? 0
			}
		}
	}
	if (message.role === 'assistant') {
		for (const call of message.toolCalls ?? []) {
			chars += call.function.name.length + call.function.arguments.length
		}
	}
	if (message.role === 'user') {
		for (const attachment of message.attachments ?? []) {
			rich += estimateRichContentTokens(attachment, model)
			if (attachment.type === 'document' || attachment.type === 'stored') {
				chars += attachment.name?.length ?? 0
			}
		}
	}
	return Math.ceil(chars / CHARS_PER_TOKEN) + rich
}

/** Tokens in a piece of text by the same characters-per-token approximation. */
export function estimateTextTokens(text: string): number {
	return Math.ceil(text.length / CHARS_PER_TOKEN)
}

export function estimateMessagesTokens(messages: readonly Message[]): number {
	return estimateMessagesTokensForModel(messages)
}

export function estimateMessagesTokensForModel(
	messages: readonly Message[],
	model?: string,
): number {
	return messages.reduce(
		(total, message) => total + estimateMessageTokensForModel(message, model),
		0,
	)
}
