import type { ToolResultContent } from '../types/message/index.js'

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const MAX_IMAGES = 4

export interface ToolImageReference {
	readonly index: number
	readonly mediaType: (typeof IMAGE_TYPES)[number]
	readonly size: number
}

/**
 * Whether a tool's result pictures may be sent as attachments. The computer screen has its own
 * notification, so its frames are never attached; the choice lives here so a front end asks it
 * instead of comparing a tool name.
 */
export function toolShowsImages(toolName: string): boolean {
	return toolName !== 'computer_use'
}

function allowedType(value: unknown): value is ToolImageReference['mediaType'] {
	return IMAGE_TYPES.some((mediaType) => mediaType === value)
}

export function toolImageAt(content: ToolResultContent | undefined, index: number) {
	const block = typeof content === 'string' ? undefined : content?.[index]
	if (block?.type !== 'image' || !allowedType(block.mediaType)) return undefined
	const { data, mediaType } = block
	if (
		typeof data !== 'string' ||
		!data.length ||
		data.length % 4 !== 0 ||
		data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(data)
	)
		return undefined
	const size = (data.length / 4) * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0)
	if (size > MAX_IMAGE_BYTES) return undefined
	return { index, mediaType, size, data }
}

export function toolImageReferences(content: ToolResultContent | undefined): ToolImageReference[] {
	const refs: ToolImageReference[] = []
	if (typeof content === 'string' || !content) return refs
	for (let index = 0; index < content.length && refs.length < MAX_IMAGES; index++) {
		const image = toolImageAt(content, index)
		if (image) refs.push({ index, mediaType: image.mediaType, size: image.size })
	}
	return refs
}

export function admitToolImageReferences(value: unknown): ToolImageReference[] | undefined {
	if (!Array.isArray(value)) return undefined
	const refs: ToolImageReference[] = []
	for (const ref of value.slice(0, MAX_IMAGES)) {
		if (
			!ref ||
			!Number.isSafeInteger(ref.index) ||
			ref.index < 0 ||
			!allowedType(ref.mediaType) ||
			!Number.isSafeInteger(ref.size) ||
			ref.size < 1 ||
			ref.size > MAX_IMAGE_BYTES ||
			refs.some(({ index }) => index === ref.index)
		)
			continue
		refs.push({ index: ref.index, mediaType: ref.mediaType, size: ref.size })
	}
	return refs.length ? refs : undefined
}
