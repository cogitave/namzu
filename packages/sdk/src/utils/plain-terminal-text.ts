/**
 * Command output as plain text: what a terminal would leave on its screen,
 * without the escape codes that drew it.
 *
 * The kernel hands the model a command's output as it was printed, colour and
 * cursor codes included. A host that shows it as text (a web view, a protocol
 * client) calls this instead of printing `\u001b[32m`:
 *
 * - CSI sequences (`ESC [ ... final`), OSC sequences (`ESC ] ... BEL` or
 *   `ESC \`, so an OSC 8 link keeps its visible text and loses its address),
 *   the string sequences DCS, SOS, PM and APC, and every other two-byte escape
 *   are dropped. A sequence cut off by the end of the text is dropped too.
 * - A carriage return puts the cursor back at the start of the line and a
 *   backspace one column left, so what follows overwrites, and a progress bar
 *   that redraws itself shows its final state, not every frame. `ESC [ K`
 *   erases as a terminal does, so a shorter redraw leaves nothing of a longer
 *   one behind.
 * - Newline and tab stay. Any other control character is dropped.
 */

const ESC = 0x1b
const BEL = 0x07

/** True when `text` holds nothing this function would change. */
function isPlain(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i)
		if (code === 0x0a || code === 0x09) continue
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false
	}
	return true
}

/** Index just past the string sequence body that starts at `from`, or the end of `text`. */
function endOfString(text: string, from: number, belEnds: boolean): number {
	for (let i = from; i < text.length; i++) {
		const code = text.charCodeAt(i)
		if (belEnds && code === BEL) return i + 1
		if (code === 0x9c) return i + 1
		if (code === ESC && text.charCodeAt(i + 1) === 0x5c) return i + 2
	}
	return text.length
}

/** Index just past the CSI sequence whose parameters start at `from`, or the end of `text`. */
function endOfCsi(text: string, from: number): { end: number; params: string; final: string } {
	let i = from
	while (i < text.length) {
		const code = text.charCodeAt(i)
		if (code >= 0x40 && code <= 0x7e) {
			return { end: i + 1, params: text.slice(from, i), final: text[i] as string }
		}
		// A byte that cannot be part of a sequence ends it without a final byte.
		if (code < 0x20 || code > 0x3f) break
		i++
	}
	return { end: i >= text.length ? text.length : i, params: '', final: '' }
}

export function plainTerminalText(text: string): string {
	if (isPlain(text)) return text

	const lines: string[][] = []
	let line: string[] = []
	let col = 0

	const put = (char: string): void => {
		while (line.length < col) line.push(' ')
		line[col] = char
		col++
	}

	let i = 0
	while (i < text.length) {
		const code = text.charCodeAt(i)

		if (code === ESC) {
			const next = text.charCodeAt(i + 1)
			if (next === 0x5b) {
				const csi = endOfCsi(text, i + 2)
				if (csi.final === 'K') {
					const mode = csi.params === '' ? 0 : Number(csi.params)
					if (mode === 0) line.length = Math.min(line.length, col)
					else if (mode === 1) for (let c = 0; c <= col && c < line.length; c++) line[c] = ' '
					else if (mode === 2) line = []
				}
				i = csi.end
			} else if (next === 0x5d) {
				i = endOfString(text, i + 2, true)
			} else if (next === 0x50 || next === 0x58 || next === 0x5e || next === 0x5f) {
				i = endOfString(text, i + 2, false)
			} else if (Number.isNaN(next)) {
				i += 1
			} else {
				// An escape, any intermediate bytes (0x20-0x2f), then one final byte.
				// Only a byte in 0x30-0x7e is a final byte: an ESC restarts a sequence,
				// a control character stays what it is, and a character outside ASCII
				// (taken whole, never as half a surrogate pair) is text after a lone ESC.
				let j = i + 1
				while (j < text.length && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j++
				const final = text.charCodeAt(j)
				i = final >= 0x30 && final <= 0x7e ? j + 1 : j
			}
			continue
		}
		if (code === 0x9b) {
			i = endOfCsi(text, i + 1).end
			continue
		}
		if (code === 0x9d) {
			i = endOfString(text, i + 1, true)
			continue
		}
		if (code === 0x90 || code === 0x98 || code === 0x9e || code === 0x9f) {
			i = endOfString(text, i + 1, false)
			continue
		}

		if (code === 0x0a) {
			lines.push(line)
			line = []
			col = 0
		} else if (code === 0x0d) {
			col = 0
		} else if (code === 0x08) {
			if (col > 0) col--
		} else if (code === 0x09) {
			put('\t')
		} else if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) {
			// Dropped.
		} else {
			const point = text.codePointAt(i) as number
			const char = String.fromCodePoint(point)
			put(char)
			i += char.length
			continue
		}
		i++
	}
	lines.push(line)
	return lines.map((cells) => cells.join('')).join('\n')
}
