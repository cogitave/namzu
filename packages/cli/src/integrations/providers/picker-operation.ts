const PICKER_PROVIDER_DEADLINE_MS = 3_000

/**
 * How long the model picker waits for a provider's live list. A subscription route can take
 * several seconds, so this is far longer than a side-call's deadline; the picker shows the saved
 * or built-in list meanwhile, so nothing waits on it.
 */
export const PICKER_LISTING_DEADLINE_MS = 30_000

export class PickerProviderTimeoutError extends Error {
	constructor(deadlineMs: number = PICKER_PROVIDER_DEADLINE_MS) {
		super(`The provider did not answer within ${deadlineMs}ms.`)
		this.name = 'PickerProviderTimeoutError'
	}
}

/** Bound a picker side-call even when a third-party provider ignores abort. */
export async function runPickerProviderOperation<T>(
	signal: AbortSignal | undefined,
	operation: (operationSignal: AbortSignal) => Promise<T>,
	deadlineMs: number = PICKER_PROVIDER_DEADLINE_MS,
): Promise<T> {
	signal?.throwIfAborted()
	const controller = new AbortController()
	const timeoutCause = new PickerProviderTimeoutError(deadlineMs)
	let rejectBoundary: (cause: unknown) => void = () => {}
	const boundary = new Promise<never>((_resolve, reject) => {
		rejectBoundary = reject
	})
	const onCallerAbort = () => {
		controller.abort(signal?.reason)
		rejectBoundary(signal?.reason)
	}
	signal?.addEventListener('abort', onCallerAbort, { once: true })
	const timer = setTimeout(() => {
		controller.abort(timeoutCause)
		rejectBoundary(timeoutCause)
	}, deadlineMs)

	try {
		return await Promise.race([operation(controller.signal), boundary])
	} catch (error) {
		// Cooperative transports may replace the owner cause with AbortError.
		if (signal?.aborted) throw signal.reason
		if (controller.signal.aborted && controller.signal.reason === timeoutCause) throw timeoutCause
		throw error
	} finally {
		clearTimeout(timer)
		signal?.removeEventListener('abort', onCallerAbort)
	}
}
