/**
 * Give each network operation in a streaming request a fresh timeout, using
 * one signal for fetch and its body. Run the setup and each body read in
 * sequence so time spent processing or yielding chunks uses no timer.
 */
export function createStreamRequestTimeout(timeoutMs: number, caller?: AbortSignal) {
	if (!Number.isInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 0xffff_ffff) {
		throw new RangeError('Stream timeout must be an unsigned 32-bit integer in milliseconds')
	}
	const controller = new AbortController()
	const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal

	return {
		async run<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
			signal.throwIfAborted()
			const timer = setTimeout(() => {
				controller.abort(
					new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
				)
			}, timeoutMs)
			timer.unref()
			try {
				const result = await operation(signal)
				signal.throwIfAborted()
				return result
			} catch (error) {
				signal.throwIfAborted()
				throw error
			} finally {
				clearTimeout(timer)
			}
		},
	}
}
