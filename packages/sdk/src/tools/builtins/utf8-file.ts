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
 * then decode. A body that is not is refused with the file named and a shell
 * tool to convert it, which leaves the file untouched.
 */

import { decodeFileText } from './file-text.js'

export type Utf8Text =
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false; readonly error: string }

/**
 * A byte-order mark for UTF-16 or UTF-32. The UTF-8 mark (EF BB BF) is not
 * here on purpose: it is valid UTF-8, decodes to U+FEFF and round-trips, so a
 * file that has one is accepted with the mark in its text. An edit below the
 * mark keeps it where it is; only an insertion before the first line puts new
 * text ahead of it.
 *
 * Both orders are listed for both widths. `FF FE` also opens a little-endian
 * UTF-32 mark (`FF FE 00 00`) and `FE FF` a big-endian UTF-16 one, so the two
 * byte pairs cover three of the four; `00 00 FE FF` is the big-endian UTF-32
 * mark, which has no 16-bit signature of its own and needs its own check.
 */
function startsWithWideBom(bytes: Buffer): boolean {
	if (
		bytes.length >= 4 &&
		bytes[0] === 0x00 &&
		bytes[1] === 0x00 &&
		bytes[2] === 0xfe &&
		bytes[3] === 0xff
	) {
		return true
	}
	return (
		bytes.length >= 2 &&
		((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
	)
}

/**
 * The same refusal, so a tool's wording is identical wherever the check runs.
 *
 * The conversion example is static on purpose: the file name is not spliced
 * into it, because a name such as `my notes.txt` would be split into two
 * arguments when the example is copied as written. Output goes to a separate
 * file, so a conversion that half-succeeds never replaces the original.
 */
export function undecodableTextError(path: string, why: string): string {
	return `${path} is not UTF-8 text (binary or non-UTF-8 data: ${why}), so rewriting it would change bytes that were never edited. The file was not changed. Identify the source encoding, then convert it with the \`bash\` tool (for example \`iconv -f UTF-16 -t UTF-8 source.txt > converted.txt\`) and edit the converted file.`
}

/**
 * `bytes` as text, or the reason this tool must not rewrite them.
 *
 * Two things make a body unsafe to rewrite: it begins with a UTF-16/UTF-32
 * byte-order mark, or the shared decoder (`decodeFileText`, fatal and BOM
 * preserving) rejects it as not being UTF-8 at all.
 *
 * A NUL is deliberately NOT refused: it is valid UTF-8 and round-trips
 * unchanged, so an exact replacement next to one leaves it where it was, as it
 * did before this check existed. Nor can an unmarked UTF-16 body be told apart
 * when every byte of it happens to be valid UTF-8; the byte-order mark is the
 * only signal there.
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
