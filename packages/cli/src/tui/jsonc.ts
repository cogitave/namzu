/**
 * A small reader for JSON as people edit it by hand: `//` and `/* *\/` comments
 * and a trailing comma before `}` or `]` are accepted; everything else is plain
 * JSON. Text inside a string is never touched.
 */

/** The text with comments and trailing commas removed. Line breaks are kept, so a line number in a parse error is the line in the file; columns may shift. */
export function stripJsonc(text: string): string {
	return dropTrailingCommas(dropComments(text))
}

/** Parse JSON with comments and trailing commas; throws like `JSON.parse` when it is still not JSON. */
export function parseJsonc(text: string): unknown {
	return JSON.parse(stripJsonc(text))
}

function dropComments(text: string): string {
	let out = ''
	let i = 0
	while (i < text.length) {
		const ch = text[i] as string
		if (ch === '"') {
			const end = stringEnd(text, i)
			out += text.slice(i, end)
			i = end
		} else if (ch === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') i += 1
		} else if (ch === '/' && text[i + 1] === '*') {
			const close = text.indexOf('*/', i + 2)
			if (close === -1) throw new SyntaxError('Unterminated comment')
			for (const c of text.slice(i, close + 2)) if (c === '\n') out += '\n'
			out += ' '
			i = close + 2
		} else {
			out += ch
			i += 1
		}
	}
	return out
}

function dropTrailingCommas(text: string): string {
	let out = ''
	let i = 0
	while (i < text.length) {
		const ch = text[i] as string
		if (ch === '"') {
			const end = stringEnd(text, i)
			out += text.slice(i, end)
			i = end
		} else if (ch === ',') {
			let j = i + 1
			while (j < text.length && /\s/u.test(text[j] as string)) j += 1
			if (text[j] === '}' || text[j] === ']') {
				i += 1
			} else {
				out += ch
				i += 1
			}
		} else {
			out += ch
			i += 1
		}
	}
	return out
}

/** The index just past the string that opens at `start`; an unterminated string runs to the end. */
function stringEnd(text: string, start: number): number {
	let i = start + 1
	while (i < text.length) {
		if (text[i] === '\\') i += 2
		else if (text[i] === '"') return i + 1
		else i += 1
	}
	return text.length
}
