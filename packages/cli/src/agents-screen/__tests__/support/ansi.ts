import { Terminal } from '@xterm/headless'
import type { Line, Role } from '../../render.js'

/** The colours of the design mock; the real screen maps roles to the Namzu theme instead. */
export const MOCK_COLOURS: Readonly<Record<Role, string>> = {
	text: '#d8dcd9',
	muted: '#7d8590',
	warning: '#e0a040',
	success: '#8cc265',
	error: '#e05561',
	suggestion: '#7aa2f7',
	accent: '#d18f52',
}
export const MOCK_FOCUS_BACKGROUND = '#1c2433'

const rgb = (hex: string): string =>
	`${Number.parseInt(hex.slice(1, 3), 16)};${Number.parseInt(hex.slice(3, 5), 16)};${Number.parseInt(hex.slice(5, 7), 16)}`

/** Lines as the escape sequences a terminal would receive, truecolour, one row per line. */
export function toAnsi(lines: readonly Line[], columns: number): string {
	return lines
		.map((line) => {
			let width = 0
			const parts = line.spans.map((s) => {
				width += [...s.text].length
				const bg = line.focus ? `\x1b[48;2;${rgb(MOCK_FOCUS_BACKGROUND)}m` : ''
				return `${bg}\x1b[38;2;${rgb(MOCK_COLOURS[s.role])}m${s.bold ? '\x1b[1m' : ''}${s.text}\x1b[0m`
			})
			const fill = line.focus
				? `\x1b[48;2;${rgb(MOCK_FOCUS_BACKGROUND)}m${' '.repeat(Math.max(0, columns - width))}\x1b[0m`
				: ''
			return parts.join('') + fill
		})
		.join('\r\n')
}

/** What a headless terminal shows after the lines are written: text per row and the colour of chosen cells. */
export async function screenOf(lines: readonly Line[], columns: number, rows: number) {
	const term = new Terminal({ cols: columns, rows, allowProposedApi: true, scrollback: 0 })
	await new Promise<void>((done) => term.write(toAnsi(lines, columns), done))
	const buffer = term.buffer.active
	return {
		text: Array.from({ length: rows }, (_, y) => buffer.getLine(y)?.translateToString(true) ?? ''),
		fg(x: number, y: number): number | undefined {
			return buffer.getLine(y)?.getCell(x)?.getFgColor()
		},
		bg(x: number, y: number): number | undefined {
			return buffer.getLine(y)?.getCell(x)?.getBgColor()
		},
		dispose: () => term.dispose(),
	}
}

export const hexNumber = (hex: string): number => Number.parseInt(hex.slice(1), 16)
