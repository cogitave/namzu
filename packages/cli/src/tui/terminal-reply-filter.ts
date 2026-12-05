/**
 * Keep the terminal's answers to Namzu's own questions out of the message box.
 *
 * Two things ask the terminal something and read the answer from standard input:
 *
 *  - the kitty keyboard check Ink makes at start-up (`ESC [ ? u`), answered `ESC [ ? <flags> u`;
 *  - the background colour query of the `auto` theme (`ESC ] 11 ; ?`), answered
 *    `ESC ] 11 ; rgb:... BEL` (or ended by `ESC \`).
 *
 * Each listens for its answer for a short time (200 ms for the keyboard check). When the start is
 * busy the answer can come after the listener has gone, and Ink's key parser then reads it as keys:
 * the `ESC` is an Escape key and `[?0u` is typed into the box. Neither shape is ever a key
 * (`ESC [ ? <digits> u` names no key, and no key starts `ESC ] 11 ;`), so both are dropped here,
 * before Ink reads the stream, whenever they arrive.
 *
 * While something is listening for an answer (a `data` listener on the stream, which is how both
 * askers wait) the bytes go through untouched so the asker gets its answer.
 *
 * An answer can come in pieces. A read that ends inside one holds those bytes until the rest
 * arrives, then drops the whole. The hold has a bound so a terminal that died mid-answer cannot
 * keep keys back; the bytes then go on unchanged. A lone `ESC` at the end of a read is held only
 * briefly, since it is also the Escape key; `ESC [` and `ESC ]` (Alt plus a bracket) likewise.
 * Anything past `ESC [ ?` or `ESC ] 1 1` is nothing but an answer and may wait longer.
 */

import { cursorReplyArrived, cursorReplyExpected } from './paint/cursor-report.js'

const ESC = '\u001b'

/** How long a read-ending `ESC`, `ESC [`, `ESC ]` or `ESC ] 1` waits for its next byte. */
export const SHORT_HOLD_MS = 30
/** How long a read-ending `ESC [ <digits> ; <digits>` waits while a cursor position answer is expected. */
export const CURSOR_HOLD_MS = 100
/** How long a read-ending `ESC [ ? <digits>` or `ESC ] 1 1 ...` waits for the rest of the answer. */
export const ANSWER_HOLD_MS = 2000

// biome-ignore lint/suspicious/noControlCharactersInRegex: the answers are made of escape and bell characters.
const COMPLETE = /\u001b\[\?\d+u|\u001b\]11;[^\u0007\u001b]*(?:\u0007|\u001b\\)/g
// biome-ignore lint/suspicious/noControlCharactersInRegex: the answers are made of escape and bell characters.
const SHORT_TAIL = /\u001b(?:\[|\]1?)?$/
// biome-ignore lint/suspicious/noControlCharactersInRegex: the answers are made of escape and bell characters.
const ANSWER_TAIL = /\u001b(?:\[\?\d*|\]11(?:;[^\u0007\u001b]*\u001b?)?)$/

// biome-ignore lint/suspicious/noControlCharactersInRegex: the answer is made of escape characters.
const CURSOR_REPLY = /\u001b\[(\d+);(\d+)R/g
// biome-ignore lint/suspicious/noControlCharactersInRegex: the answer is made of escape characters.
const CURSOR_TAIL = /\u001b\[\d*(?:;\d*)?$/

/**
 * Take the cursor position answers out of `text` while one is expected (see `paint/cursor-report.ts`).
 * `ESC [ 1 ; 5 R` is also a modified F3, so nothing is taken when no question is outstanding.
 */
function takeCursorReplies(text: string): string {
	if (!cursorReplyExpected() || !text.includes(`${ESC}[`)) return text
	return text.replace(CURSOR_REPLY, (_all, row: string) => {
		cursorReplyArrived(Number(row))
		return ''
	})
}

/** The length of the read-ending part of `text` that may be the start of an answer, and its bound. */
function heldTail(text: string): { length: number; bound: number } | null {
	if (cursorReplyExpected()) {
		const cursor = CURSOR_TAIL.exec(text)
		if (cursor !== null && cursor[0].length > 2)
			return { length: cursor[0].length, bound: CURSOR_HOLD_MS }
	}
	const answer = ANSWER_TAIL.exec(text)
	if (answer !== null) return { length: answer[0].length, bound: ANSWER_HOLD_MS }
	const at = text.lastIndexOf(ESC)
	if (at < 0) return null
	const tail = text.slice(at)
	if (SHORT_TAIL.test(tail)) return { length: tail.length, bound: SHORT_HOLD_MS }
	return null
}

/** Remove every complete answer from `text`. Anything else is returned byte for byte. */
export function stripTerminalReplies(text: string): string {
	return text.includes(ESC) ? text.replace(COMPLETE, '') : text
}

export interface TerminalReplyFilter {
	/** Take what a read returned (`null` for nothing) and answer with what the reader may have now. */
	read(chunk: string | null): string | null
	dispose(): void
}

/**
 * The filter itself, with no stream in it. `listening` says whether something waits for an answer
 * right now; `onRelease` is called when a hold ended and `read(null)` has the held bytes.
 */
export function createTerminalReplyFilter(
	onRelease: () => void,
	listening: () => boolean,
): TerminalReplyFilter {
	let held = ''
	let ready = ''
	let timer: ReturnType<typeof setTimeout> | undefined
	const stop = (): void => {
		if (timer === undefined) return
		clearTimeout(timer)
		timer = undefined
	}
	return {
		read(chunk) {
			if (chunk === null) {
				const out = ready
				ready = ''
				return out === '' ? null : out
			}
			stop()
			const input = ready + held + chunk
			ready = ''
			held = ''
			if (listening()) return input === '' ? null : input
			const text = takeCursorReplies(stripTerminalReplies(input))
			const tail = heldTail(text)
			if (tail !== null) {
				held = text.slice(text.length - tail.length)
				timer = setTimeout(() => {
					timer = undefined
					ready = held
					held = ''
					onRelease()
				}, tail.bound)
			}
			const out = text.slice(0, text.length - (tail?.length ?? 0))
			return out === '' ? null : out
		},
		dispose() {
			stop()
		},
	}
}

interface FilteredInput {
	read: (...args: never[]) => unknown
	emit: (event: 'readable') => unknown
	listenerCount: (event: 'data') => number
}

/** Wrap `stdin.read` so the terminal's answers never reach the reader. Returns the undo. */
export function installTerminalReplyFilter(stdin: FilteredInput): () => void {
	const originalRead = stdin.read
	const filter = createTerminalReplyFilter(
		() => stdin.emit('readable'),
		() => stdin.listenerCount('data') > 0,
	)
	stdin.read = function patchedRead(this: unknown, ...args: never[]): unknown {
		for (;;) {
			const chunk = originalRead.apply(this, args)
			if (chunk !== null && typeof chunk !== 'string') return chunk
			const passed = filter.read(chunk)
			// A chunk held back or emptied is skipped by reading on: only a read that returns null
			// tells the stream to raise 'readable' again for the next bytes.
			if (passed !== null || chunk === null) return passed
		}
	}
	let removed = false
	return () => {
		if (removed) return
		removed = true
		filter.dispose()
		stdin.read = originalRead
	}
}
