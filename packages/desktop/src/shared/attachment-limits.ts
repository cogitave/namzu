import { formatSize, shortFileName } from './format-size.js'

export const MAX_ATTACHMENT_BYTES = 3 * 1024 * 1024
export const MAX_SOURCE_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_ATTACHMENT_COUNT = 8
export const MAX_TEXT_BYTES = 128 * 1024
export const MAX_TOTAL_TEXT_BYTES = 256 * 1024

export const ATTACHMENT_COUNT_MESSAGE = `You can attach up to ${MAX_ATTACHMENT_COUNT} files to one message.`
export const ATTACHMENT_TOTAL_MESSAGE = `Attachments can add up to ${formatSize(MAX_ATTACHMENT_BYTES)} per message. Remove a file or choose smaller ones.`
export const ATTACHMENT_PICKER_HINT = `Images up to ${formatSize(MAX_SOURCE_IMAGE_BYTES)}, text files up to ${formatSize(MAX_TEXT_BYTES)}`

export function imageMediaType(bytes: Uint8Array): string | undefined {
	const matches = (signature: number[], offset = 0) =>
		signature.every((byte, index) => bytes[offset + index] === byte)
	if (matches([137, 80, 78, 71, 13, 10, 26, 10])) return 'image/png'
	if (matches([255, 216, 255])) return 'image/jpeg'
	if (matches([71, 73, 70, 56, 55, 97]) || matches([71, 73, 70, 56, 57, 97])) return 'image/gif'
	if (matches([82, 73, 70, 70]) && matches([87, 69, 66, 80], 8)) return 'image/webp'
}

export function attachmentSizeError(name: string, size: number, image: boolean, source = false) {
	const limit = image ? (source ? MAX_SOURCE_IMAGE_BYTES : MAX_ATTACHMENT_BYTES) : MAX_TEXT_BYTES
	if (size <= limit) return
	const kind = image ? 'Images' : 'Text files'
	return `“${shortFileName(name)}” is ${formatSize(size)}. ${kind} can be up to ${formatSize(limit)}. Choose a smaller file.`
}
