import { afterEach, expect, it, vi } from 'vitest'
import { createStreamRequestTimeout } from '../stream-request-timeout.js'

afterEach(() => vi.useRealTimers())

it('keeps the fetch signal alive between operations and aborts it only during a stalled read', async () => {
	vi.useFakeTimers()
	const caller = new AbortController()
	const timeout = createStreamRequestTimeout(1_000, caller.signal)
	const fetchSignal = await timeout.run(async (signal) => signal)

	await vi.advanceTimersByTimeAsync(2_000)
	expect(fetchSignal.aborted).toBe(false)
	expect(vi.getTimerCount()).toBe(0)

	const stalled = timeout.run(
		(signal) =>
			new Promise<void>((_, reject) => {
				expect(signal).toBe(fetchSignal)
				signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
					once: true,
				})
			}),
	)
	const result = expect(stalled).rejects.toMatchObject({ name: 'TimeoutError' })
	await vi.advanceTimersByTimeAsync(1_000)
	await result
	expect(fetchSignal.aborted).toBe(true)
	expect(caller.signal.aborted).toBe(false)
	expect(vi.getTimerCount()).toBe(0)
})
