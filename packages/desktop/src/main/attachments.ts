import { randomUUID } from 'node:crypto'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import type { ImageAttachment } from '@namzu/sdk'
import {
	ATTACHMENT_COUNT_MESSAGE,
	ATTACHMENT_TOTAL_MESSAGE,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENT_COUNT,
	MAX_TOTAL_TEXT_BYTES,
	attachmentSizeError,
	imageMediaType,
} from '../shared/attachment-limits.js'
import { ExpectedHostAnswer } from '../shared/expected-host-answer.js'
import { formatSize, shortFileName } from '../shared/format-size.js'
import type { AttachmentInput, AttachmentView } from '../shared/protocol.js'

export interface AdmittedAttachment {
	view: AttachmentView
	image?: ImageAttachment
	/** A screen recording carries its pictures here, in order; it has no `image`. */
	images?: ImageAttachment[]
	text?: string
	/** A screen recording: held in memory only, never written to the drafts file. */
	recording?: true
	/** What the file holds in memory when that is more than `view.size`. */
	retained?: number
}
const quoted = (name: string) => `“${shortFileName(name)}”`
const NOT_ATTACHABLE = (name: string) =>
	`${quoted(name)} can’t be attached. Namzu reads images and text files.`
export function admitAttachment(file: AttachmentInput): AdmittedAttachment {
	if (!file || typeof file.name !== 'string' || !(file.bytes instanceof Uint8Array))
		throw new ExpectedHostAnswer('Choose an image or a text file.')
	const name =
		Array.from(basename(file.name), (char) =>
			char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 ? ' ' : char,
		)
			.join('')
			.slice(0, 180) || 'Attached file'
	if (!file.bytes.byteLength)
		throw new ExpectedHostAnswer(`${quoted(name)} is empty. Choose another file.`)
	const mediaType = imageMediaType(file.bytes)
	const sizeError = attachmentSizeError(name, file.bytes.byteLength, !!mediaType)
	if (sizeError) throw new ExpectedHostAnswer(sizeError)
	const bytes = Buffer.from(file.bytes)
	if (mediaType) {
		const data = bytes.toString('base64')
		return {
			view: {
				id: randomUUID(),
				name,
				kind: 'image',
				size: bytes.byteLength,
				mediaType,
				preview: `data:${mediaType};base64,${data}`,
			},
			image: { type: 'image', data, mediaType },
		}
	}
	let text: string
	try {
		text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch {
		throw new ExpectedHostAnswer(NOT_ATTACHABLE(name))
	}
	if (
		bytes.some((byte) => byte < 32 && ![9, 10, 13].includes(byte)) ||
		bytes.subarray(0, 5).toString('ascii') === '%PDF-'
	)
		throw new ExpectedHostAnswer(NOT_ATTACHABLE(name))
	return {
		view: { id: randomUUID(), name, kind: 'text', size: bytes.byteLength, mediaType: 'text/plain' },
		text,
	}
}
export const RECORDING_MEDIA_TYPE = 'application/x-namzu-recording'
const MAX_RECORDING_TEXT_BYTES = 64 * 1024
const MAX_RECORDING_IMAGES = 24
const MAX_RECORDING_IMAGE_BYTES = 6 * 1024 * 1024

/**
 * A screen recording as one attachment: the message block as text and the pictures it names, in
 * order. It is held in memory only. Its own limits (24 pictures, 6 MiB, a small text) replace the
 * ordinary file limits, which would refuse it.
 */
export function admitRecording(input: unknown): AdmittedAttachment {
	if (typeof input !== 'object' || input === null) throw new Error('Invalid recording.')
	const raw = input as Record<string, unknown>
	if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 180)
		throw new Error('Invalid recording.')
	if (typeof raw.text !== 'string' || !raw.text) throw new Error('Invalid recording.')
	const textBytes = Buffer.byteLength(raw.text, 'utf8')
	if (textBytes > MAX_RECORDING_TEXT_BYTES)
		throw new ExpectedHostAnswer('This recording is too long to attach.')
	if (!Array.isArray(raw.images) || raw.images.length > MAX_RECORDING_IMAGES)
		throw new Error('Invalid recording.')
	let imageBytes = 0
	const images: ImageAttachment[] = []
	for (const item of raw.images) {
		if (
			typeof item !== 'object' ||
			item === null ||
			typeof (item as { data?: unknown }).data !== 'string' ||
			!/^[A-Za-z0-9+/]+={0,2}$/.test((item as { data: string }).data)
		)
			throw new Error('Invalid recording.')
		const data = (item as { data: string }).data
		imageBytes += Math.floor((data.length * 3) / 4)
		images.push({ type: 'image', data, mediaType: 'image/jpeg' })
	}
	if (imageBytes > MAX_RECORDING_IMAGE_BYTES)
		throw new ExpectedHostAnswer('This recording is too large to attach.')
	return {
		view: {
			id: randomUUID(),
			name: raw.name.trim(),
			kind: 'text',
			size: textBytes,
			mediaType: RECORDING_MEDIA_TYPE,
		},
		text: raw.text,
		images,
		recording: true,
		retained: textBytes + imageBytes,
	}
}

export function validateAttachmentBatch(all: readonly AdmittedAttachment[]): void {
	if (all.filter((file) => file.recording).length > 1)
		throw new ExpectedHostAnswer('A message can carry one screen recording.')
	const files = all.filter((file) => !file.recording)
	if (files.length > MAX_ATTACHMENT_COUNT) throw new ExpectedHostAnswer(ATTACHMENT_COUNT_MESSAGE)
	if (files.reduce((total, file) => total + file.view.size, 0) > MAX_ATTACHMENT_BYTES)
		throw new ExpectedHostAnswer(ATTACHMENT_TOTAL_MESSAGE)
	if (
		files.reduce((total, file) => total + (file.view.kind === 'text' ? file.view.size : 0), 0) >
		MAX_TOTAL_TEXT_BYTES
	)
		throw new ExpectedHostAnswer(
			`Attached text can add up to ${formatSize(MAX_TOTAL_TEXT_BYTES)} per message. Remove a file or choose a smaller one.`,
		)
}
/** Only called with paths returned by the native dialog, never renderer paths. */
export async function readChosenFile(path: string): Promise<AttachmentInput> {
	const file = await open(path, 'r')
	try {
		const info = await file.stat()
		if (!info.isFile())
			throw new ExpectedHostAnswer(`${quoted(basename(path))} isn’t a file. Choose a file.`)
		const name = basename(path)
		const header = Buffer.alloc(12)
		const { bytesRead } = await file.read(header, 0, header.length, 0)
		const sizeError = attachmentSizeError(
			name,
			info.size,
			!!imageMediaType(header.subarray(0, bytesRead)),
			true,
		)
		if (sizeError) throw new ExpectedHostAnswer(sizeError)

		// Read at most one byte beyond the observed size so a file growing after
		// stat cannot bypass the size check or cause an unbounded allocation.
		const buffer = Buffer.alloc(info.size + 1)
		let size = 0
		while (size < buffer.length) {
			const read = await file.read(buffer, size, buffer.length - size, size)
			if (!read.bytesRead) break
			size += read.bytesRead
		}
		const bytes = buffer.subarray(0, size)
		const image = !!imageMediaType(bytes)
		const changedSizeError = attachmentSizeError(name, size, image, true)
		if (changedSizeError) throw new ExpectedHostAnswer(changedSizeError)
		if (size > info.size)
			throw new ExpectedHostAnswer(`${quoted(name)} changed while reading. Choose it again.`)
		if (!image) admitAttachment({ name, bytes })
		return { name, bytes }
	} finally {
		await file.close()
	}
}
