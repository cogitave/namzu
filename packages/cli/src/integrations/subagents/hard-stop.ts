import { TurnCancelled } from '@namzu/sdk'

/**
 * An abort that must not wait for the save grace: the scheduler's watchdog raises it just
 * before the process exits, so a helper held back for a grace would be left running (with
 * every command it started) when the process is gone.
 */
export function hardStopReason(): TurnCancelled {
	return Object.assign(new TurnCancelled('user'), { hardStop: true as const })
}

export function isHardStop(reason: unknown): boolean {
	return (
		typeof reason === 'object' &&
		reason !== null &&
		(reason as { hardStop?: unknown }).hardStop === true
	)
}
