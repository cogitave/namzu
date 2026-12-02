import { desktopFailure } from './diagnostics.js'

/**
 * True when the engine refused a read only because nobody is signed in. That is a state the person is
 * in by design on a fresh install, not a fault: the caller answers with an empty result and records
 * nothing. A refusal that carries an operating-system code (network, disk) is a real failure and stays
 * one.
 */
export function isSignedOutRefusal(error: unknown, operation?: string): boolean {
	const failure = desktopFailure(error, operation)
	return failure.reason === 'authentication-failed' && failure.code === undefined
}
