/**
 * Two repairs for keys typed while the program is busy.
 *
 * Busy moments (the first second of a start, a long render, a reply being drawn) leave the terminal's
 * bytes waiting in the stream, and they are then read together. Two things go wrong, and both stay out
 * of sight while the composer ignores keys, which is why they were never seen:
 *
 * 1. **Keys typed in the first 200 ms are delivered twice.** Ink asks the
 *    terminal whether it speaks the kitty keyboard protocol, and while it waits
 *    it listens with a `data` listener beside the one that reads input; when
 *    the wait ends it puts every byte the listener saw back at the front of the
 *    stream (`unshift`). Those bytes had already been read, so each key typed
 *    in the window reaches the composer a second time ("hello" becomes
 *    "hehello"). {@link installReplayGuard} remembers what the stream returned
 *    and drops an `unshift` that is only that again.
 * 2. **Text and Enter arrive as one chunk.** Keys that queue behind a busy
 *    thread are read together, `hello` and the Enter after it as `hello\r`, and
 *    one chunk is text to the composer: the Enter is inserted as a character
 *    and the message is not sent. {@link installEnterSplit} hands the keys of
 *    such a read over one at a time (see {@link splitTypedKeys}), always: a
 *    person who types ahead while a reply runs is hit the same way.
 *
 * Both are fail-open: a chunk that is not the shape described is left as it is.
 */

const ESC = '\u001b'

/** The terminal's answer to Ink's kitty query: `ESC [ ? flags u`. */
const KITTY_ANSWER = new RegExp(`${ESC}\\[\\?\\d*u`, 'g')

/** How long what the stream returned is remembered for the replay guard. */
const REPLAY_WINDOW_MS = 3000

interface ReplayStream {
	read: (...args: never[]) => unknown
	unshift: (chunk: never, ...rest: never[]) => unknown
}

function asText(chunk: unknown): string | null {
	if (typeof chunk === 'string') return chunk
	if (chunk instanceof Uint8Array) return Buffer.from(chunk).toString('utf8')
	return null
}

/**
 * Drop an `unshift` that puts back exactly the bytes already read since the
 * stream was wrapped. Install it first, so `read` here is the stream's own and
 * the bytes it logs are the bytes Ink's `data` listener saw. Returns the undo.
 */
export function installReplayGuard(
	stdin: ReplayStream,
	now: () => number = () => Date.now(),
): () => void {
	const originalRead = stdin.read
	const originalUnshift = stdin.unshift
	const installedAt = now()
	let seen = ''
	let logging = true
	stdin.read = function patchedRead(this: unknown, ...args: never[]): unknown {
		const chunk = originalRead.apply(this, args)
		if (logging) {
			if (now() - installedAt > REPLAY_WINDOW_MS) {
				logging = false
				seen = ''
			} else {
				const text = asText(chunk)
				if (text !== null) seen += text
			}
		}
		return chunk
	}
	stdin.unshift = function patchedUnshift(this: unknown, chunk: never, ...rest: never[]): unknown {
		const text = asText(chunk)
		if (logging && text !== null && text.length > 0) {
			const expected = seen.replace(KITTY_ANSWER, '')
			if (text === expected) {
				// Only what was read already, put back: the reader has it, so it is not sent again.
				logging = false
				seen = ''
				return undefined
			}
		}
		return originalUnshift.call(this, chunk, ...rest)
	}
	return () => {
		stdin.read = originalRead
		stdin.unshift = originalUnshift
	}
}

const PASTE_START = `${ESC}[200~`
const PASTE_END = `${ESC}[201~`

/** The length of the escape sequence that starts at `at` (an `ESC`), or the rest of the chunk when it is cut short. */
function escapeLength(chunk: string, at: number): number {
	const next = chunk[at + 1]
	if (next === undefined) return 1
	if (next === '[') {
		// CSI: parameter bytes, intermediate bytes, one final byte.
		let end = at + 2
		while (end < chunk.length && /[\u0030-\u003f]/u.test(chunk[end] as string)) end += 1
		while (end < chunk.length && /[\u0020-\u002f]/u.test(chunk[end] as string)) end += 1
		return end < chunk.length ? end + 1 - at : chunk.length - at
	}
	if (next === 'O') return Math.min(3, chunk.length - at)
	// Alt plus a key (`ESC` then the key, an Enter included).
	return Math.min(2, chunk.length - at)
}

/** What {@link splitTypedKeys} found, and whether the chunk ended inside a bracketed paste. */
export interface KeySplit {
	/** One key each; null when the chunk is left as it was. */
	readonly keys: string[] | null
	readonly inPaste: boolean
}

/**
 * Split one read of the terminal into the keys it holds, when it holds an Enter typed among other
 * keys. A terminal sends keys one by one, but a program that was busy reads the bytes that queued up
 * in one piece (`hello there` and its Enter as `hello there\r`), and one piece is text to the message
 * box, so the Enter would be typed into the draft and the message never sent.
 *
 * The keys are: a run of text, one Enter, one escape sequence (an arrow, a function key, a modified
 * key, Alt plus a key), and a bracketed paste, `ESC [ 200 ~` to `ESC [ 201 ~`, which stays one piece
 * with its carriage returns as text. Only a chunk with an Enter outside a paste is split; every other
 * chunk is returned as it was, so a key sequence or a stretch of typing is untouched. `inPaste` says
 * whether the previous read ended inside a paste (and is passed back in for the next read), so a paste
 * that arrives in several reads is never split.
 */
export function splitTypedKeys(chunk: string, startsInPaste = false): KeySplit {
	const keys: string[] = []
	let inPaste = startsInPaste
	let sawEnter = false
	let text = ''
	const flushText = (): void => {
		if (text !== '') keys.push(text)
		text = ''
	}
	let at = 0
	if (inPaste) {
		const end = chunk.indexOf(PASTE_END)
		if (end === -1) return { keys: null, inPaste: true }
		keys.push(chunk.slice(0, end + PASTE_END.length))
		inPaste = false
		at = end + PASTE_END.length
	}
	while (at < chunk.length) {
		const char = chunk[at] as string
		if (char === '\r') {
			flushText()
			keys.push('\r')
			sawEnter = true
			at += 1
		} else if (char === ESC) {
			flushText()
			if (chunk.startsWith(PASTE_START, at)) {
				const end = chunk.indexOf(PASTE_END, at + PASTE_START.length)
				if (end === -1) {
					keys.push(chunk.slice(at))
					inPaste = true
					at = chunk.length
				} else {
					keys.push(chunk.slice(at, end + PASTE_END.length))
					at = end + PASTE_END.length
				}
			} else {
				const length = escapeLength(chunk, at)
				keys.push(chunk.slice(at, at + length))
				at += length
			}
		} else {
			text += char
			at += 1
		}
	}
	flushText()
	return sawEnter && keys.length > 1 ? { keys, inPaste } : { keys: null, inPaste }
}

/**
 * The end of `chunk` that is the start of `marker` cut short (an `ESC` and up to all but the marker's last
 * character), or `''`. A paste marker can be cut by the boundary between two reads; this is what the next
 * read has to complete.
 */
export function markerTail(chunk: string, marker: string): string {
	for (let length = Math.min(marker.length - 1, chunk.length); length >= 1; length--)
		if (chunk.endsWith(marker.slice(0, length))) return marker.slice(0, length)
	return ''
}

interface SplitStream {
	read: (...args: never[]) => unknown
	emit: (event: 'readable') => unknown
}

/**
 * Hand the keys of a read over as separate reads: typed text, each Enter and what follows it, so an
 * Enter typed ahead sends the message exactly as a pressed Enter does. Install it last, so it sees
 * what the other wrappers return. `active` can switch it off; it is on by default. Returns the undo.
 */
export function installEnterSplit(
	stdin: SplitStream,
	active: () => boolean = () => true,
): () => void {
	const originalRead = stdin.read
	const pending: string[] = []
	let inPaste = false
	// The start of a paste marker the last read ended with, which this read may complete.
	let carry = ''
	stdin.read = function patchedRead(this: unknown, ...args: never[]): unknown {
		const next = pending.shift()
		if (next !== undefined) return next
		const chunk = originalRead.apply(this, args)
		if (typeof chunk !== 'string' || !active()) return chunk
		// A marker cut by the boundary between two reads: when this read holds the rest of it, the paste
		// begins (or ends) here, so its carriage returns stay text and the typing after it is split again.
		let lead = ''
		let rest = chunk
		if (carry !== '') {
			const owed = (inPaste ? PASTE_END : PASTE_START).slice(carry.length)
			if (chunk.startsWith(owed)) {
				lead = owed
				rest = chunk.slice(owed.length)
				inPaste = !inPaste
			}
		}
		const split = splitTypedKeys(rest, inPaste)
		inPaste = split.inPaste
		carry = markerTail(chunk, inPaste ? PASTE_END : PASTE_START)
		if (split.keys === null) return chunk
		const keys = lead === '' ? split.keys : [lead, ...split.keys]
		pending.push(...keys.slice(1))
		// A reader that stops at the first chunk learns of the rest from a new 'readable'.
		queueMicrotask(() => stdin.emit('readable'))
		return keys[0]
	}
	return () => {
		stdin.read = originalRead
	}
}
