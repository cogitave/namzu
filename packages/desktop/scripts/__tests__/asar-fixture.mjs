// A hand-made app.asar for tests: the same header layout Electron writes, so the check reads a real format.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Write <resources>/app.asar from `files` (path -> text). A path in `unpacked` is listed in the header with
 * `unpacked: true`, has no bytes in the archive, and is written under app.asar.unpacked unless `skipUnpackedWrite`.
 */
export function writeAsar(resources, files, { unpacked = [], skipUnpackedWrite = [] } = {}) {
	const tree = { files: {} }
	let offset = 0
	const chunks = []
	for (const [path, text] of Object.entries(files)) {
		const parts = path.split('/')
		let node = tree
		for (const part of parts.slice(0, -1)) node = node.files[part] ??= { files: {} }
		const bytes = Buffer.from(text)
		if (unpacked.includes(path)) {
			node.files[parts.at(-1)] = { size: bytes.length, unpacked: true }
			if (!skipUnpackedWrite.includes(path)) {
				const target = join(resources, 'app.asar.unpacked', ...parts)
				mkdirSync(dirname(target), { recursive: true })
				writeFileSync(target, bytes)
			}
		} else {
			node.files[parts.at(-1)] = { size: bytes.length, offset: String(offset) }
			chunks.push(bytes)
			offset += bytes.length
		}
	}
	const json = Buffer.from(JSON.stringify(tree))
	const padded = (json.length + 3) & ~3
	const header = Buffer.alloc(16 + padded)
	header.writeUInt32LE(4, 0)
	header.writeUInt32LE(8 + padded, 4)
	header.writeUInt32LE(4 + padded, 8)
	header.writeUInt32LE(json.length, 12)
	json.copy(header, 16)
	mkdirSync(resources, { recursive: true })
	writeFileSync(join(resources, 'app.asar'), Buffer.concat([header, ...chunks]))
}
