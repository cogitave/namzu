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
	let best: { start: number; items: string[] } | undefined
	let run: { start: number; items: string[] } | undefined
	const plain = rows.map(unbox)
	plain.forEach((row, index) => {
		const hit = OPTION.exec(row)
		const number = hit ? Number(hit[1]) : 0
		const text = safe(hit?.[2] ?? '', 100)
		if (hit && run && number === run.items.length + 1) {
			run.items.push(text)
		} else if (hit && number === 1) {
			run = { start: index, items: [text] }
			best = run
		} else if (row.trim() !== '') {
			// Anything else ends the run; a blank row between answers does not.
			run = undefined
		}
	})
	if (!best) return { question: undefined, options: [] }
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
