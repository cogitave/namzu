import { TurnCancelled } from '@namzu/sdk'

/**
 * An abort that must not wait for the save grace: the scheduler's watchdog raises it just
 * before the process exits, so a helper held back for a grace would be left running (with
 * every command it started) when the process is gone.
 */
let hardStopRaised = false

/**
 * True once a hard stop has been raised in this process. The release path of a turn (teammates
 * and background agents, which no call signal reaches) reads it to cancel at once instead of
 * waiting a save grace the exiting process will not outlive.
 */
export function hardStopWasRaised(): boolean {
	return hardStopRaised
}

/** Test seam: forget a raised hard stop. */
export function resetHardStopForTests(): void {
	hardStopRaised = false
}

export function hardStopReason(): TurnCancelled {
	hardStopRaised = true
	return Object.assign(new TurnCancelled('user'), { hardStop: true as const })
}

export function isHardStop(reason: unknown): boolean {
	return (
		typeof reason === 'object' &&
		reason !== null &&
		(reason as { hardStop?: unknown }).hardStop === true
	)
}
