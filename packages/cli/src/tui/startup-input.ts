/**
 * What the screen does with typing while Namzu is still starting.
 *
 * The composer is on screen from the first frame and takes keys at once: what
 * is typed stays in the box. An Enter pressed before the session is ready does
 * not send into nothing and does not vanish: the message waits here, the footer
 * says so, and it is sent as the very first thing once the session is ready.
 * One message waits at a time; a second Enter is told so and keeps its text in
 * the box. If the start ends somewhere that is not a session (the provider
 * picker, a failed start), the waiting message goes back into the box instead,
 * so nothing typed is ever lost.
 */

/** Which step the start is in: only `discovering` while provider discovery runs. */
export type StartupStage = 'discovering' | 'starting'

/** The footer's words for a start that is not ready. */
export function startupHint(stage: StartupStage, waiting: boolean): string {
	if (waiting) return 'sends when ready · esc cancels'
	return stage === 'discovering' ? 'discovering providers…' : 'starting…'
}

/** One message held until the session is ready. */
export interface StartupInput<T> {
	/** Hold `item`. False when one is held already (the caller keeps the new one). */
	offer(item: T): boolean
	/** The held message, now gone from here; null when none. */
	take(): T | null
	has(): boolean
}

export function createStartupInput<T>(): StartupInput<T> {
	let held: T | null = null
	return {
		offer(item) {
			if (held !== null) return false
			held = item
			return true
		},
		take() {
			const item = held
			held = null
			return item
		},
		has() {
			return held !== null
		},
	}
}

/** Where a held message goes when the start stops probing. */
export function startupHandOff(phase: string): 'wait' | 'send' | 'return' {
	if (phase === 'probing' || phase === 'trust') return 'wait'
	return phase === 'ready' ? 'send' : 'return'
}
