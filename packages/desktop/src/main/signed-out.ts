import { desktopFailure } from './diagnostics.js'

/**
 * What a sign-in refusal says. Narrower than the general failure classifier on purpose: that one reads
 * the bare word "credential" as an authentication problem, which would also swallow the credential
 * store's own storage faults.
 */
const SIGN_IN_REFUSAL =
	/\bnot signed in\b|\bsign in (?:first|required)\b|authentication (?:failed|required)|\bunauthori[sz]ed\b|invalid api key|\b401\b/i

/**
 * What a local storage or permission fault of the credential store says ("credential directory must be a
 * real directory", "could not secure ... will not keep a credential in a file it cannot prove is
 * private"). These are real faults and must stay visible even if they also mention a credential.
 */
const STORAGE_FAULT =
	/credential (?:directory|file|store)|icacls|cannot prove is private|could not secure|real directory|permission|EACCES|EPERM|ENOENT/i

/**
 * True when the engine refused a read only because nobody is signed in. That is a state the person is in
 * by design on a fresh install, not a fault: the caller answers with an empty result and records
 * nothing. A refusal that carries an operating-system code (network, disk), or that describes a
 * credential storage fault, is a real failure and stays one.
 */
export function isSignedOutRefusal(error: unknown, operation?: string): boolean {
	const failure = desktopFailure(error, operation)
	if (failure.reason !== 'authentication-failed' || failure.code !== undefined) return false
	const message = (
		error instanceof Error ? error.message : typeof error === 'string' ? error : ''
	).slice(0, 4096)
	return SIGN_IN_REFUSAL.test(message) && !STORAGE_FAULT.test(message)
}
