import {
	ATTACHMENT_COUNT_MESSAGE,
	ATTACHMENT_TOTAL_MESSAGE,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENT_COUNT,
	attachmentSizeError,
	imageMediaType,
} from '../shared/attachment-limits.js'
import { shortFileName } from '../shared/format-size.js'
import type { AttachmentInput } from '../shared/protocol.js'

const MAX_IMAGE_EDGE = 2000

async function resizeImage(file: File): Promise<AttachmentInput> {
	try {
		const bitmap = await createImageBitmap(file)
		try {
			const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height))
			const canvas = document.createElement('canvas')
			canvas.width = Math.max(1, Math.round(bitmap.width * scale))
			canvas.height = Math.max(1, Math.round(bitmap.height * scale))
			const context = canvas.getContext('2d', { alpha: false })
			if (!context) throw new Error('Canvas unavailable')
			context.fillStyle = '#fff'
			context.fillRect(0, 0, canvas.width, canvas.height)
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
			const blob = await new Promise<Blob | null>((resolve) =>
				canvas.toBlob(resolve, 'image/jpeg', 0.85),
			)
			if (!blob || blob.size > MAX_ATTACHMENT_BYTES) throw new Error('Image encoding failed')
			return {
				name: `${file.name.replace(/\.[^.]+$/, '')}.jpg`,
				bytes: new Uint8Array(await blob.arrayBuffer()),
			}
		} finally {
			bitmap.close()
		}
	} catch {
		throw new Error(`“${shortFileName(file.name)}” could not be resized. Choose a smaller image.`)
	}
}

export async function prepareAttachments(
	files: (File | AttachmentInput)[],
): Promise<AttachmentInput[]> {
	if (files.length > MAX_ATTACHMENT_COUNT) throw new Error(ATTACHMENT_COUNT_MESSAGE)
	const uploads: AttachmentInput[] = []
	let total = 0
	for (const file of files) {
		const picked = !('size' in file)
		const size = picked ? file.bytes.byteLength : file.size
		const header = picked ? file.bytes : new Uint8Array(await file.slice(0, 12).arrayBuffer())
		const mediaType = imageMediaType(header)
		const error = attachmentSizeError(file.name, size, !!mediaType, true)
		if (error) throw new Error(error)
		const upload =
			mediaType && size > MAX_ATTACHMENT_BYTES
				? await resizeImage(
						picked ? new File([Uint8Array.from(file.bytes)], file.name, { type: mediaType }) : file,
					)
				: {
						name: file.name,
						bytes: picked ? file.bytes : new Uint8Array(await file.arrayBuffer()),
					}
		total += upload.bytes.byteLength
		if (total > MAX_ATTACHMENT_BYTES) throw new Error(ATTACHMENT_TOTAL_MESSAGE)
		uploads.push(upload)
	}
	return uploads
}
