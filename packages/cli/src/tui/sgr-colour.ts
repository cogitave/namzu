import { terminalDisplayText } from './terminal-display.js'

/**
 * Command output with its colour, and nothing else a terminal could obey.
 *
 * A test runner or a tool with a forced colour flag prints SGR sequences
 * (`ESC[32m`) even through a pipe. The model reads them as they were printed;
 * the screen draws the colour and drops everything else that moves a cursor,
 * clears a screen or rewrites a title. Underline is dropped too, so a link
 * does not look like something to click. Any other control character is still
 * shown as text, never obeyed.
 *
 * A line produced here carries its own colour state at its start, so a
 * colour opened on one line and closed on a later one still reaches every line
 * between, and a line can be wrapped, cut or drawn on its own.
 */

export interface SgrStyle {
	readonly fg?: string
	readonly bg?: string
	readonly bold?: true
	readonly dim?: true
	readonly italic?: true
	readonly strike?: true
	readonly inverse?: true
}

export interface SgrSpan {
	readonly text: string
	readonly style: SgrStyle
}

const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'] as const

/** A style after one SGR sequence's parameters (`'1;32'`), with underline ignored. */
function applyParams(from: SgrStyle, params: string): SgrStyle {
	const style: { -readonly [K in keyof SgrStyle]: SgrStyle[K] } = { ...from }
	const codes = params === '' ? [0] : params.split(/[;:]/u).map((part) => Number(part || '0'))
	for (let i = 0; i < codes.length; i++) {
		const code = codes[i] ?? 0
		if (code === 0) {
			for (const key of Object.keys(style)) delete style[key as keyof SgrStyle]
		} else if (code === 1) style.bold = true
		else if (code === 2) style.dim = true
		else if (code === 3) style.italic = true
		else if (code === 7) style.inverse = true
		else if (code === 9) style.strike = true
		else if (code === 22) {
			style.bold = undefined
			style.dim = undefined
		} else if (code === 23) style.italic = undefined
		else if (code === 27) style.inverse = undefined
		else if (code === 29) style.strike = undefined
		else if (code >= 30 && code <= 37) style.fg = NAMES[code - 30] as string
		else if (code >= 90 && code <= 97) style.fg = `${NAMES[code - 90]}Bright`
		else if (code === 39) style.fg = undefined
		else if (code >= 40 && code <= 47) style.bg = NAMES[code - 40] as string
		else if (code >= 100 && code <= 107) style.bg = `${NAMES[code - 100]}Bright`
		else if (code === 49) style.bg = undefined
		else if (code === 38 || code === 48) {
			const mode = codes[i + 1]
			let colour: string | undefined
			if (mode === 5) {
				const n = codes[i + 2]
				if (n !== undefined && n >= 0 && n <= 255) colour = `ansi256(${n})`
				i += 2
			} else if (mode === 2) {
				const [r, g, b] = [codes[i + 2], codes[i + 3], codes[i + 4]]
				if ([r, g, b].every((v) => v !== undefined && v >= 0 && v <= 255)) {
					colour = `rgb(${r},${g},${b})`
				}
				i += 4
			}
			if (colour !== undefined) {
				if (code === 38) style.fg = colour
				else style.bg = colour
			}
		}
	}
	for (const key of Object.keys(style) as (keyof SgrStyle)[]) {
		if (style[key] === undefined) delete style[key]
	}
	return style
}

function isDefault(style: SgrStyle): boolean {
	return Object.keys(style).length === 0
}

/** The one canonical sequence for a style: a reset, then what is on. */
function sgrOf(style: SgrStyle): string {
	const codes = ['0']
	if (style.bold) codes.push('1')
	if (style.dim) codes.push('2')
	if (style.italic) codes.push('3')
	if (style.inverse) codes.push('7')
	if (style.strike) codes.push('9')
	for (const [colour, base] of [
		[style.fg, 38],
		[style.bg, 48],
	] as const) {
		if (colour === undefined) continue
		const index = NAMES.findIndex((name) => name === colour)
		const bright = NAMES.findIndex((name) => `${name}Bright` === colour)
		if (index >= 0) codes.push(String(base === 38 ? 30 + index : 40 + index))
		else if (bright >= 0) codes.push(String(base === 38 ? 90 + bright : 100 + bright))
		else {
			const n = /^ansi256\((\d+)\)$/u.exec(colour)
			const rgb = /^rgb\((\d+),(\d+),(\d+)\)$/u.exec(colour)
			if (n) codes.push(`${base};5;${n[1]}`)
			else if (rgb) codes.push(`${base};2;${rgb[1]};${rgb[2]};${rgb[3]}`)
		}
	}
	return `\u001b[${codes.join(';')}m`
}

/** A sequence a chunk ended in the middle of, at the very end of the text. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is what this finds
const UNFINISHED = /\u001b(?:\[[0-?]*[ -/]*|\][^\u0007\u001b]*\u001b?)?$/u
const UNFINISHED_LIMIT = 256
const TOKEN =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is what this reads
	/(?:\u001b|\u009b)\[([0-?]*)[ -/]*([@-~])|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/gu

/**
 * Text as lines that keep colour. Cursor and screen controls, titles and
 * links are removed, an unfinished sequence at the end is dropped, and
 * every other control character is made visible.
 */
export function colourLines(text: string): string[] {
	let source = text.replace(/\r\n/gu, '\n')
	const open = UNFINISHED.exec(source)
	if (open && source.length - open.index <= UNFINISHED_LIMIT) source = source.slice(0, open.index)
	let style: SgrStyle = {}
	const lines: string[] = []
	let line = ''
	const addText = (piece: string): void => {
		const parts = piece.split('\n')
		parts.forEach((part, index) => {
			if (index > 0) {
				lines.push(line)
				line = isDefault(style) ? '' : sgrOf(style)
			}
			// A lone escape byte left over has no sequence to belong to.
			// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is what this removes
			line += terminalDisplayText(part.replace(/\u001b/gu, ''))
		})
	}
	let last = 0
	for (const match of source.matchAll(TOKEN)) {
		addText(source.slice(last, match.index))
		last = match.index + match[0].length
		if (match[2] === 'm' && match[1] !== undefined && /^[0-9;:]*$/u.test(match[1])) {
			style = applyParams(style, match[1])
			line += sgrOf(style)
		}
	}
	addText(source.slice(last))
	lines.push(line)
	return lines
}

/** One line of output (a live progress line) with its colour kept. */
export function colourLine(text: string): string {
	return colourLines(text).join(' ')
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is what this reads
const SGR = /\u001b\[([0-9;:]*)m/gu

/** A line from {@link colourLines} as text and styles, for drawing. */
export function sgrSpans(line: string): SgrSpan[] {
	if (!line.includes('\u001b')) return line.length > 0 ? [{ text: line, style: {} }] : []
	const spans: SgrSpan[] = []
	let style: SgrStyle = {}
	let last = 0
	for (const match of line.matchAll(SGR)) {
		if (match.index > last) spans.push({ text: line.slice(last, match.index), style })
		last = match.index + match[0].length
		style = applyParams(style, match[1] ?? '')
	}
	if (last < line.length) spans.push({ text: line.slice(last), style })
	return spans
}

/** A line from {@link colourLines} without its colour. */
export function plainOf(line: string): string {
	return line.includes('\u001b') ? line.replace(SGR, '') : line
}

/**
 * Wrap a coloured line the way `wrap` wraps its plain text: every row keeps
 * the colour its characters had. `wrap` only drops or keeps characters (the
 * spaces at a break), so each row's characters are found again in order.
 */
export function wrapColoured(line: string, wrap: (plain: string) => string[]): string[] {
	if (!line.includes('\u001b')) return wrap(line)
	const cells: { readonly ch: string; readonly style: SgrStyle }[] = []
	for (const span of sgrSpans(line)) {
		for (const ch of span.text) cells.push({ ch, style: span.style })
	}
	const rows = wrap(cells.map((cell) => cell.ch).join(''))
	const out: string[] = []
	let at = 0
	for (const row of rows) {
		let built = ''
		let current: SgrStyle | undefined
		for (const ch of row) {
			while (at < cells.length && cells[at]?.ch !== ch && /^\s$/u.test(cells[at]?.ch ?? '')) at++
			const cell = cells[at]
			if (cell === undefined || cell.ch !== ch) return rows
			if (current === undefined || sgrOf(current) !== sgrOf(cell.style)) {
				current = cell.style
				built += isDefault(current) ? '\u001b[0m' : sgrOf(current)
			}
			built += ch
			at++
		}
		out.push(built)
	}
	return out
}
