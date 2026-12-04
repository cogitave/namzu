import stringWidth from 'string-width'

/**
 * The text a person types into a question's "Other" row, and how it is laid
 * out: wrapped at the row's width, with a cursor that can move and that is
 * always on a line that is drawn.
 *
 * Kept apart from the screen so wrapping and cursor movement are tested
 * without a terminal. Offsets count user-perceived characters (graphemes),
 * never UTF-16 units, so an emoji or a combining mark is one step.
 */

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

export function graphemesOf(text: string): readonly string[] {
	return Array.from(segmenter.segment(text), (part) => part.segment)
}

/** The text with `insert` placed at grapheme offset `at`; the new offset follows it. */
export function insertAt(
	text: string,
	at: number,
	insert: string,
): { readonly text: string; readonly offset: number } {
	const parts = graphemesOf(text)
	const clean = insert.replace(/[\r\n]+/g, ' ')
	const offset = Math.max(0, Math.min(at, parts.length))
	return {
		text: parts.slice(0, offset).join('') + clean + parts.slice(offset).join(''),
		offset: offset + graphemesOf(clean).length,
	}
}

/** Backspace: remove the character before `at`. */
export function eraseBefore(
	text: string,
	at: number,
): { readonly text: string; readonly offset: number } {
	const parts = graphemesOf(text)
	const offset = Math.max(0, Math.min(at, parts.length))
	if (offset === 0) return { text, offset }
	return {
		text: parts.slice(0, offset - 1).join('') + parts.slice(offset).join(''),
		offset: offset - 1,
	}
}

/** Forward delete: remove the character at `at`. */
export function eraseAfter(
	text: string,
	at: number,
): { readonly text: string; readonly offset: number } {
	const parts = graphemesOf(text)
	const offset = Math.max(0, Math.min(at, parts.length))
	if (offset >= parts.length) return { text, offset }
	return { text: parts.slice(0, offset).join('') + parts.slice(offset + 1).join(''), offset }
}

/** Ctrl+W: remove the word before `at`, and the spaces between it and the cursor. */
export function eraseWordBefore(
	text: string,
	at: number,
): { readonly text: string; readonly offset: number } {
	const parts = graphemesOf(text)
	const offset = Math.max(0, Math.min(at, parts.length))
	let start = offset
	while (start > 0 && parts[start - 1] === ' ') start -= 1
	while (start > 0 && parts[start - 1] !== ' ') start -= 1
	return {
		text: parts.slice(0, start).join('') + parts.slice(offset).join(''),
		offset: start,
	}
}

export interface TypedLine {
	/** The line's text. Lines rejoin to the whole text, so no character is lost. */
	readonly text: string
	/** Grapheme offset of the line's first character. */
	readonly start: number
	/** Grapheme offset just past its last character. */
	readonly end: number
}

/**
 * Break `text` into lines that fit `columns` cells, at a space where one is in
 * reach and inside a word where none is. The space a line breaks at stays at
 * the end of that line, so nothing typed is dropped and offsets stay exact.
 * One cell of every line is kept free for the cursor.
 */
export function wrapTyped(text: string, columns: number): readonly TypedLine[] {
	const room = Math.max(1, Math.floor(columns) - 1)
	const parts = graphemesOf(text)
	const lines: TypedLine[] = []
	let start = 0
	let used = 0
	let lastSpace = -1
	for (let index = 0; index < parts.length; index += 1) {
		const part = parts[index] as string
		if (part === '\n') {
			// Callers turn newlines into spaces; one that slips through is a break.
			lines.push({ text: parts.slice(start, index).join(''), start, end: index + 1 })
			start = index + 1
			used = 0
			lastSpace = -1
			continue
		}
		const size = stringWidth(part)
		if (used + size > room && index > start) {
			const cut = lastSpace >= start ? lastSpace + 1 : index
			lines.push({ text: parts.slice(start, cut).join(''), start, end: cut })
			start = cut
			used = stringWidth(parts.slice(start, index).join(''))
			lastSpace = -1
			for (let back = start; back < index; back += 1) if (parts[back] === ' ') lastSpace = back
		}
		used += size
		if (part === ' ') lastSpace = index
	}
	lines.push({ text: parts.slice(start).join(''), start, end: parts.length })
	return lines
}

/** Which line the cursor is on, and its column, for an offset into the wrapped text. */
export function cursorPlace(
	lines: readonly TypedLine[],
	offset: number,
): { readonly line: number; readonly before: string; readonly at: string; readonly after: string } {
	let line = lines.length - 1
	for (let index = 0; index < lines.length; index += 1) {
		const candidate = lines[index] as TypedLine
		if (offset < candidate.end || index === lines.length - 1) {
			line = index
			break
		}
	}
	const found = lines[line] as TypedLine
	const parts = graphemesOf(found.text)
	const column = Math.max(0, Math.min(offset - found.start, parts.length))
	return {
		line,
		before: parts.slice(0, column).join(''),
		at: parts[column] ?? '',
		after: parts.slice(column + 1).join(''),
	}
}
