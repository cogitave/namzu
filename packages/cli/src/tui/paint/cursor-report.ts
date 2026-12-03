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
 * is outstanding, and `terminal-reply-filter.ts` removes it from what the message box reads. When
 * the one asking gives up, the question is still expected for a short grace (`LATE_REPLY_MS`), so a
 * reply that is only slow is taken and dropped rather than typed; after that the expectation ends,
 * and `ESC [ 1 ; 5 R` (Ctrl+F3) is a key again on a terminal that never answers.
 */

const ESC = '\u001b'

/** The question: where is the cursor. */
export const CURSOR_QUERY = `${ESC}[6n`

/**
 * How long an abandoned question is still expected. The asker waits 200 ms; a terminal that answers
 * at all answers within a round trip or a busy frame, so five times the wait covers a slow one, and
 * it is short enough that a modified F3 typed a second after the redraw is a key. Read from the
 * monotonic clock when the filter looks, so nothing needs a timer.
 */
export const LATE_REPLY_MS = 1000

/** Questions asked and not answered; a late answer is dropped, never typed. Bounded so a silent terminal costs nothing. */
const MAX_OUTSTANDING = 8

interface Asked {
	done: ((row: number) => void) | null
	/** When the asker gave up (clock time), or null while it still waits. */
	gaveUpAt: number | null
}

const outstanding: Asked[] = []

/** Forget the questions given up on longer ago than the grace. */
function expire(): void {
	const now = performance.now()
	for (let i = outstanding.length - 1; i >= 0; i--) {
		const at = outstanding[i]?.gaveUpAt
		if (at !== null && at !== undefined && now - at >= LATE_REPLY_MS) outstanding.splice(i, 1)
	}
}

/** Whether an answer is being waited for: a question is open, or was given up on within the grace. */
export function cursorReplyExpected(): boolean {
	expire()
	return outstanding.length > 0
}

/**
 * The terminal answered: row and column are 1-based as the terminal sends them. Answers come in the
 * order the questions were asked, so the oldest question still expected takes it, also one given up
 * on: a slow terminal's late answer then lands on the question it belongs to and is dropped, and the
 * next question gets its own answer. Only a terminal that drops one answer and then gives the next
 * within the grace pairs them one off; that redraw is drawn as if the cursor were on the bottom row.
 */
export function cursorReplyArrived(row: number): void {
	expire()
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
	const asked: Asked = { done, gaveUpAt: null }
	outstanding.push(asked)
	write(CURSOR_QUERY)
	return () => {
		asked.done = null
		asked.gaveUpAt = performance.now()
	}
}
