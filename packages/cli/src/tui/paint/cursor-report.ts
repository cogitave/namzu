/**
 * Asking the terminal where its cursor is.
 *
 * The default screen redraws its live region after a resize by moving the cursor up over the
 * rows the region now takes and writing it again. A terminal that makes the region taller when
 * it is narrowed (wrapping its long lines) pushes the region's top rows into scrollback and
 * leaves the cursor on a row higher than the bottom, so the program cannot tell from its own
 * count how many rows are still on screen. The terminal knows: `ESC [ 6 n` is answered with
 * `ESC [ row ; column R`, read from the input like a key.
 *
 * The answer is told apart from a key by being expected: a reply is taken only while a question
 * is outstanding, and `terminal-reply-filter.ts` removes it from what the message box reads. A
 * terminal that never answers leaves the question outstanding (a reply that comes late is still
 * taken and dropped, and the one asking has long since gone on without it).
 */

const ESC = '\u001b'

/** The question: where is the cursor. */
export const CURSOR_QUERY = `${ESC}[6n`

/** Questions asked and not answered; a late answer is dropped, never typed. Bounded so a silent terminal costs nothing. */
const MAX_OUTSTANDING = 8

interface Asked {
	done: ((row: number) => void) | null
}

const outstanding: Asked[] = []

/** Whether an answer is being waited for (or one may still come late). */
export function cursorReplyExpected(): boolean {
	return outstanding.length > 0
}

/** The terminal answered: row and column are 1-based as the terminal sends them. */
export function cursorReplyArrived(row: number): void {
	const asked = outstanding.shift()
	asked?.done?.(Math.max(0, row - 1))
}

/**
 * Ask the terminal for the cursor's row. `done` is called with the row counted from the top of the
 * screen, from 0, if the answer comes before the returned function is called; calling that function
 * gives up (the answer, if it still comes, is dropped).
 */
export function askCursorRow(
	write: (text: string) => void,
	done: (row: number) => void,
): () => void {
	if (outstanding.length >= MAX_OUTSTANDING) outstanding.shift()
	const asked: Asked = { done }
	outstanding.push(asked)
	write(CURSOR_QUERY)
	return () => {
		asked.done = null
	}
}
