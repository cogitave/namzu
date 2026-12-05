import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { admitAttachment, readChosenFile, validateAttachmentBatch } from './attachments.js'

const png = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBz8AAAAASUVORK5CYII=',
	'base64',
)
it('sniffs actual image bytes and makes a safe preview rather than trusting an extension', () => {
	const admitted = admitAttachment({ name: 'wrong.txt', bytes: png })
	expect(admitted.view).toMatchObject({
		name: 'wrong.txt',
		kind: 'image',
		mediaType: 'image/png',
		size: png.byteLength,
	})
	expect(admitted.image?.data).toBe(png.toString('base64'))
	expect(admitted.view.preview).toBe(`data:image/png;base64,${png.toString('base64')}`)
})
it('snapshots text bytes, rejects unsupported binary/documents and sanitizes display names', () => {
	const bytes = Buffer.from('owned text')
	const admitted = admitAttachment({ name: 'notes\n.txt', bytes })
	bytes.fill(0)
	expect(admitted.text).toBe('owned text')
	expect(admitted.view.name).toBe('notes .txt')
	for (const bytes of [Buffer.from([255, 255]), Buffer.from('%PDF-1.7'), Buffer.from([0, 1, 2])]) {
		expect(() => admitAttachment({ name: 'file', bytes })).toThrow(
			'“file” can’t be attached. Namzu reads images and text files.',
		)
	}
})
it('bounds count, individual text bytes and aggregate image/text budgets', () => {
	expect(() =>
		validateAttachmentBatch(
			Array.from({ length: 9 }, () =>
				admitAttachment({ name: 'small.txt', bytes: Buffer.from('x') }),
			),
		),
	).toThrow('You can attach up to 8 files to one message.')
	expect(() =>
		admitAttachment({ name: 'large.txt', bytes: Buffer.alloc(128 * 1024 + 1, 65) }),
	).toThrow('“large.txt” is 129 KB. Text files can be up to 128 KB. Choose a smaller file.')
	const image = Buffer.alloc(2 * 1024 * 1024)
	png.copy(image)
	expect(() =>
		validateAttachmentBatch([
			admitAttachment({ name: 'a.png', bytes: image }),
			admitAttachment({ name: 'b.png', bytes: image }),
		]),
	).toThrow('Attachments can add up to 3 MB per message.')
	expect(() =>
		validateAttachmentBatch(
			Array.from({ length: 3 }, () =>
				admitAttachment({ name: 'text.txt', bytes: Buffer.alloc(128 * 1024, 65) }),
			),
		),
	).toThrow('Attached text can add up to 256 KB per message.')
})
it('names the file and the limit in the same units a person reads', () => {
	expect(() =>
		admitAttachment({ name: 'big.txt', bytes: Buffer.alloc(6 * 1024 * 1024, 65) }),
	).toThrow('“big.txt” is 6 MB. Text files can be up to 128 KB. Choose a smaller file.')
	expect(() => admitAttachment({ name: 'empty.txt', bytes: Buffer.alloc(0) })).toThrow(
		'“empty.txt” is empty. Choose another file.',
	)
	let message = ''
	try {
		admitAttachment({
			name: 'a-very-long-quarterly-planning-document-reviewed-by-everyone.pdf',
			bytes: Buffer.from('%PDF-1.7'),
		})
	} catch (error) {
		message = (error as Error).message
	}
	expect(message).toMatch(/^“a-very-long.*…[^”]*\.pdf” can’t be attached\. /)
	expect(message).not.toMatch(/UTF-8|MiB|KiB/)
})

it('lets the picker read an image for resizing and bounds source and admitted bytes separately', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'namzu-attachments-'))
	try {
		const path = join(directory, 'screen.png')
		await writeFile(path, png)
		const size = Math.floor(3.6 * 1024 * 1024)
		await truncate(path, size)
		const input = await readChosenFile(path)
		expect(input.bytes.byteLength).toBe(size)
		expect(() => admitAttachment(input)).toThrow('Images can be up to 3 MB.')
		await truncate(path, 30 * 1024 * 1024)
		await expect(readChosenFile(path)).rejects.toThrow(
			'“screen.png” is 30 MB. Images can be up to 20 MB. Choose a smaller file.',
		)
	} finally {
		await rm(directory, { recursive: true })
	}
})
