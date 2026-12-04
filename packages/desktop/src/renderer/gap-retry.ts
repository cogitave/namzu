/**
 * A read of main's snapshot can come back older than the events a window is holding. The gap is then
 * still open, and nothing else would read again until another event or a reconnect. This schedules
 * the next read with a growing wait, a few times, and stops the moment the gap closes or the
 * conversation does.
 */
export const GAP_RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 15000]

export interface GapRetry {
	/** A read finished (or was refused) and may have left the gap open: plan the next one. */
	afterRead(id: string): void
	/** The gap closed, or the conversation did: forget the conversation. */
	stop(id: string): void
}

export function createGapRetry(options: {
	/** Whether the conversation is still open in this window and still waiting. */
	gapOpen: (id: string) => boolean
	/** Starts a read; false when none was started. */
	read: (id: string) => boolean
	delays?: readonly number[]
	setTimer?: (fn: () => void, ms: number) => unknown
	clearTimer?: (handle: unknown) => void
}): GapRetry {
	const delays = options.delays ?? GAP_RETRY_DELAYS_MS
	const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
	const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as never))
	const state = new Map<string, { attempt: number; timer?: unknown }>()
	const stop = (id: string) => {
		const entry = state.get(id)
		if (entry?.timer !== undefined) clearTimer(entry.timer)
		state.delete(id)
	}
	const retry: GapRetry = {
		stop,
		afterRead(id) {
			if (!options.gapOpen(id)) return stop(id)
			const entry = state.get(id) ?? { attempt: 0 }
			state.set(id, entry)
			if (entry.timer !== undefined || entry.attempt >= delays.length) return
			const wait = delays[entry.attempt] ?? 0
			entry.attempt += 1
			entry.timer = setTimer(() => {
				entry.timer = undefined
				if (!options.gapOpen(id)) return stop(id)
				// A read that did not start (one is in flight, or the conversation is being opened) is retried too.
				if (!options.read(id)) retry.afterRead(id)
			}, wait)
		},
	}
	return retry
}
