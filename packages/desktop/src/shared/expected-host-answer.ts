/**
 * An expected condition the person is told in words: a conversation that moved or changed, a tab
 * that is not open here, a project that is not trusted yet, a window that is closing. It is not a
 * fault, so it must not reach Electron's handler-error log.
 *
 * The main process throws `ExpectedHostAnswer`; the handler wrapper returns it as an envelope
 * instead of rejecting; the preload turns the envelope back into an ordinary `Error` with the same
 * message, so the renderer code and the person's words do not change. Real faults still reject.
 */
const MARK = '__namzuExpectedHostAnswer'

export class ExpectedHostAnswer extends Error {
	override readonly name = 'ExpectedHostAnswer'
}

export interface ExpectedHostEnvelope {
	readonly [MARK]: true
	readonly message: string
}

/** The envelope a handler returns in place of rejecting with an expected condition. */
export function toExpectedEnvelope(error: ExpectedHostAnswer): ExpectedHostEnvelope {
	return { [MARK]: true, message: error.message }
}

export function isExpectedEnvelope(value: unknown): value is ExpectedHostEnvelope {
	return (
		typeof value === 'object' &&
		value !== null &&
		(value as Record<string, unknown>)[MARK] === true &&
		typeof (value as Record<string, unknown>).message === 'string'
	)
}

/** The renderer side: the same Error a rejected handler would have given. */
export function fromExpectedEnvelope(envelope: ExpectedHostEnvelope): Error {
	return new Error(envelope.message)
}

/**
 * Settles a handler's outcome for the wire: an expected condition becomes the envelope, so Electron
 * logs no handler error; anything else rejects as before and is logged as the fault it is.
 */
export function answerExpected<T>(outcome: Promise<T>): Promise<T | ExpectedHostEnvelope> {
	return outcome.catch((error: unknown) => {
		if (error instanceof ExpectedHostAnswer) return toExpectedEnvelope(error)
		throw error
	})
}
