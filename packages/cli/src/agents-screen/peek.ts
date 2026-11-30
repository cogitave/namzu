/**
 * What the reply panel reads off a session's own terminal screen: the numbered answers it is
 * asking for, the line above them, and the last lines of what it printed. Pure over the rows of
 * text; every line is cut and has anything secret-shaped taken out before it is shown.
 */

import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'
import { redactSecrets } from './redact.js'

/** A numbered answer: an optional pointer, the number, the words; a second column (a description) after two spaces is left out. */
const OPTION = /^\s*(?:[❯›>▸▶*]\s*)?([1-9])[.)]\s+(\S.*?)(?:\s{2,}.*)?\s*$/u
/** A row that is the terminal's own furniture: a rule, a box corner, the prompt line, a status row. */
const CHROME = /^\s*(?:[─━╭╮╰╯┌┐└┘├┤❯›>⏵✻✽✢]|$)/u
/** The edges of a card drawn around text. */
/** A card's own key hint (the row under its answers); it is furniture, not content. */
const HINT = /\b(?:enter|esc|escape|select|navigate|cancel|tab)\b|[↑↓]/iu
const unbox = (row: string): string => row.replace(/^\s*[│┃]\s?/u, '').replace(/\s*[│┃]\s*$/u, '')

const safe = (text: string, max: number): string => sanitizeLine(redactSecrets(text), max)

export interface Peek {
	/** The line above the first numbered answer, when there is one. */
	readonly question: string | undefined
	/** The numbered answers, first to last. */
	readonly options: readonly string[]
}

/** The last run of numbered answers (1, 2, 3 ...) on the screen, with the line above it. */
export function numberedAnswers(rows: readonly string[]): Peek {
	let best: { start: number; items: string[]; end: number } | undefined
	let run: { start: number; items: string[]; end: number } | undefined
	const plain = rows.map(unbox)
	plain.forEach((row, index) => {
		const hit = OPTION.exec(row)
		const number = hit ? Number(hit[1]) : 0
		const text = safe(hit?.[2] ?? '', 100)
		if (hit && run && number === run.items.length + 1) {
			run.items.push(text)
			run.end = index
		} else if (hit && number === 1) {
			run = { start: index, items: [text], end: index }
			best = run
		} else if (row.trim() !== '') {
			// Anything else ends the run; a blank row between answers does not.
			run = undefined
		}
	})
	if (!best) return { question: undefined, options: [] }
	// Only the live prompt card counts: nothing but furniture may sit between the answers and the input
	// area. A numbered list in the transcript above an approval card is not an offer of answers.
	for (let at = best.end + 1; at < plain.length; at++) {
		const text = (plain[at] ?? '').trim()
		if (text === '' || CHROME.test(text) || HINT.test(text)) continue
		return { question: undefined, options: [] }
	}
	let above: string | undefined
	for (let at = best.start - 1; at >= 0; at--) {
		const text = (plain[at] ?? '').trim()
		if (text === '' || CHROME.test(text)) continue
		above = safe(text, 160)
		break
	}
	return { question: above, options: best.items }
}

/** The last `count` rows that are text, not the terminal's furniture. */
export function lastLines(rows: readonly string[], count: number): string[] {
	const out: string[] = []
	for (let at = rows.length - 1; at >= 0 && out.length < count; at--) {
		const row = unbox(rows[at] ?? '')
		if (CHROME.test(row)) continue
		// The bullet in front of a reply line is the transcript's, not the words'.
		const line = safe(row.replace(/^\s*[●•⎿]\s*/u, ''), 160)
		if (line !== '') out.unshift(line)
	}
	return out
}
