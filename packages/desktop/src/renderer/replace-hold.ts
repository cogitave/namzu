/**
 * Keeps the message box (and the keys that act on the pane) off while an older tab is being closed
 * by a flow that has just put another conversation in front.
 *
 * A close in flight holds the pane still and refuses typing until the host has answered, so a box
 * shown before that lands would take the first words and lose them. Several flows can overlap, so the
 * hold is a set of live tokens, not a flag: the box opens only when no close it waits on is pending.
 *
 * A close that never settles must not leave a dead box. Every token therefore also ends on its own
 * after `limitMs` (the `after` timer is injected, so tests need no real time), and `release` ends
 * them all, which the pane calls when it unmounts.
 */
export interface ReplaceHold {
	/** Holds until `work` settles, the time limit passes, or `release` is called. */
	run(work: Promise<unknown>): void
	/** Whether any hold is live. */
	held(): boolean
	/** Resolves once no hold is live (at once when none is). */
	settled(): Promise<void>
	/** Ends every hold. */
	release(): void
}

export function createReplaceHold(options: {
	onChange: (held: boolean) => void
	/** Calls `fn` after `ms`; returns a cancel function. */
	after: (fn: () => void, ms: number) => () => void
	limitMs: number
}): ReplaceHold {
	const live = new Map<symbol, () => void>()
	let waiters: Array<() => void> = []
	const changed = () => {
		const held = live.size > 0
		options.onChange(held)
		if (!held) {
			const ready = waiters
			waiters = []
			for (const resolve of ready) resolve()
		}
	}
	const end = (token: symbol) => {
		const cancel = live.get(token)
		if (!cancel) return
		live.delete(token)
		cancel()
		changed()
	}
	return {
		run(work) {
			const token = Symbol('replace')
			live.set(
				token,
				options.after(() => end(token), options.limitMs),
			)
			changed()
			const done = () => end(token)
			work.then(done, done)
		},
		held: () => live.size > 0,
		settled: () =>
			live.size === 0 ? Promise.resolve() : new Promise<void>((resolve) => waiters.push(resolve)),
		release() {
			for (const cancel of live.values()) cancel()
			live.clear()
			changed()
		},
	}
}
