/**
 * Reading a file an edit tool is about to rewrite, without repairing it first.
 *
 * `readFile(path, 'utf-8')` cannot fail on a non-UTF-8 body: it replaces every
 * byte that is not part of a UTF-8 sequence with U+FFFD and an incomplete
 * trailing sequence with one replacement as well. An edit then matches against
 * that repaired string and writes the repair back, so a UTF-16 file, or any
 * file with stray bytes, comes out changed in places nobody touched and with
 * no error to say so.
 *
 * These tools therefore read BYTES, ask whether they are UTF-8 text, and only
 * then decode. A body that does not round-trip exactly is refused with the
 * file named and a shell tool to convert it, which leaves the file untouched.
 */

import { decodeFileText } from './file-text.js'

export type Utf8Text =
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false; readonly error: string }

/**
 * A byte-order mark for UTF-16 or UTF-32. The UTF-8 mark (EF BB BF) is not
 * here on purpose: it is valid UTF-8, decodes to U+FEFF and round-trips, so a
 * file that has one is edited and saved with it intact.
 */
function startsWithWideBom(bytes: Buffer): boolean {
	return (
		bytes.length >= 2 &&
		((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
	)
}

/** The same refusal, so a tool's wording is identical wherever the check runs. */
export function undecodableTextError(path: string, why: string): string {
	return `${path} is not UTF-8 text (${why}), so rewriting it would change bytes that were never edited. The file was not changed. Convert it with the \`bash\` tool first (for example \`iconv -f UTF-16 -t UTF-8 ${path}\`) and edit the converted file.`
}

/**
 * `bytes` as text, or the reason this tool must not rewrite them.
 *
 * A body that begins with a UTF-16/UTF-32 byte-order mark, or holds a byte
 * that is not part of a valid UTF-8 sequence, is refused. A UTF-8 mark is kept
 * (`decodeFileText` does not strip it), so the text encodes back to the bytes
 * that were read. A NUL inside otherwise valid UTF-8 is not refused: it
 * round-trips exactly, and `edit` handles it by requiring an exact match.
 */
export function decodeUtf8ForEdit(bytes: Buffer, path: string): Utf8Text {
	if (startsWithWideBom(bytes)) {
		return {
			ok: false,
			error: undecodableTextError(path, 'it begins with a UTF-16 or UTF-32 byte-order mark'),
		}
	}
	const text = decodeFileText(bytes)
	if (text === undefined) {
		return {
			ok: false,
			error: undecodableTextError(path, 'it contains an invalid UTF-8 sequence'),
		}
	}
	return { ok: true, text }
}
