/**
 * Two repairs for keys typed while Namzu is still starting.
 *
 * The composer takes typing from the first frame, and the first second of a
 * start is a busy one: the one thread is loading modules, so the terminal's
 * bytes wait in the stream and arrive together. Two things then go wrong, and
 * both stay out of sight while the composer ignores keys, which is why they
 * were never seen:
 *
 * 1. **Keys typed in the first 200 ms are delivered twice.** Ink asks the
 *    terminal whether it speaks the kitty keyboard protocol, and while it waits
 *    it listens with a `data` listener beside the one that reads input; when
 *    the wait ends it puts every byte the listener saw back at the front of the
 *    stream (`unshift`). Those bytes had already been read, so each key typed
 *    in the window reaches the composer a second time ("hello" becomes
 *    "hehello"). {@link installReplayGuard} remembers what the stream returned
 *    and drops an `unshift` that is only that again.
 * 2. **Text and Enter arrive as one chunk.** Keys that queue behind the busy
 *    thread are read together, `hello` and the Enter after it as `hello\r`, and
 *    one chunk is text to the composer: the Enter is inserted as a character
 *    and the message is not sent. {@link installEnterSplit} hands the text and
 *    each Enter over as separate reads while the start is not finished
 *    (`active`), and does nothing after it.
 *
 * Both are fail-open: a chunk that is not exactly the shape described is left
 * as it is.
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

/** Printable text and Enters, nothing else: `hello\r`, `hello\rsecond\r`. */
const TEXT_AND_ENTERS = /^[^\p{Cc}]*(?:\r[^\p{Cc}]*)*$/u

/**
 * The keys of a chunk that is typed text and Enters read together, one key (a stretch of text or one
 * Enter) each; null when the chunk is anything else, or already a single key.
 */
export function splitTextAndEnter(chunk: string): string[] | null {
	if (!chunk.includes('\r') || !TEXT_AND_ENTERS.test(chunk)) return null
	const keys: string[] = []
	for (const part of chunk.split(/(\r)/u)) if (part !== '') keys.push(part)
	return keys.length > 1 ? keys : null
}

interface SplitStream {
	read: (...args: never[]) => unknown
	emit: (event: 'readable') => unknown
}

/**
 * Hand typed text and the Enters read with it over as separate reads while `active()` says the start is
 * not finished. Install it last, so it sees what the other wrappers return. Returns the undo.
 */
export function installEnterSplit(stdin: SplitStream, active: () => boolean): () => void {
	const originalRead = stdin.read
	const pending: string[] = []
	stdin.read = function patchedRead(this: unknown, ...args: never[]): unknown {
		const next = pending.shift()
		if (next !== undefined) return next
		const chunk = originalRead.apply(this, args)
		if (typeof chunk !== 'string' || !active()) return chunk
		const keys = splitTextAndEnter(chunk)
		if (keys === null) return chunk
		pending.push(...keys.slice(1))
		// A reader that stops at the first chunk learns of the rest from a new 'readable'.
		queueMicrotask(() => stdin.emit('readable'))
		return keys[0]
	}
	return () => {
		stdin.read = originalRead
	}
}

let startupInputOpen = true

/** Whether the start is still open to the repairs above; closed once, when the start is over. */
export function startupInputIsOpen(): boolean {
	return startupInputOpen
}

/** The start is over (a session, a picker, a failure): the Enter split stands down. */
export function closeStartupInput(): void {
	startupInputOpen = false
}
