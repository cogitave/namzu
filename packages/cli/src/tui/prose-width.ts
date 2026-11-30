/**
 * `tui.maxProseWidth`: the most cells a line of prose (paragraphs, headings,
 * list items, quotes) is wrapped to, however wide the terminal is. Tables,
 * code blocks and rules keep the full width. Unset means no cap, as before.
 */

/** The narrowest cap accepted; a smaller number is refused when the config is read. */
export const MIN_PROSE_WIDTH = 40

let cap: number | undefined

export function setMaxProseWidth(value: number | undefined): void {
	cap = value === undefined ? undefined : Math.max(MIN_PROSE_WIDTH, Math.floor(value))
}

/** The width prose gets in a row that has `width` cells. */
export function proseWidth(width: number): number {
	return cap === undefined ? width : Math.min(width, cap)
}
