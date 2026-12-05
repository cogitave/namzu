import { isTurnInProgressError } from '@namzu/sdk'
import { UserConfigWriteError } from '../config/user-config.js'
import {
	installWasReplaced,
	replacedInstallLine,
} from '../integrations/auto-update/replaced-install.js'
import { CredentialStoreError } from '../integrations/providers/credential-store.js'
import { StateFileBusyError, StateFileUnreadableError } from '../integrations/state/state-file.js'
import { homePath } from './person-terms.js'
import { debugRequested } from './plain-interruption.js'

/**
 * One sentence for a failure the app itself hit (not a provider's), so an
 * error object is never pasted after a colon. Known causes map to plain
 * words; everything else says what could not be done, and points at
 * `--debug` for the technical text.
 */
/**
 * A refusal whose message is already the sentence for a person (startup wrote it
 * through `explainFailure` itself), so wrapping it again keeps it whole instead of
 * hiding it behind `--debug`.
 */
export class StartupRefusal extends Error {
	override readonly name = 'StartupRefusal'
}

/** Whether an error is machine output (a system code or a built-in type), never a sentence for a person. */
export function isMachineError(err: unknown): boolean {
	return !(err instanceof Error) || BUILT_IN_ERRORS.has(err.name) || codeOf(err) !== undefined
}

export function explainFailure(
	err: unknown,
	couldNot: string,
	debug: boolean = debugRequested(),
): string {
	// A file of this install that a newer version removed: the one line, not a "missing file".
	if (installWasReplaced({ error: err })) return replacedInstallLine()
	const code = codeOf(err)
	let cause: string | undefined
	const lockPath = memoryLockPath(err)
	if (lockPath !== undefined) {
		cause = `Another Namzu process is using the stored memory (${homePath(lockPath)}). Close it, or wait for it to finish.`
	} else if (code === 'EACCES' || code === 'EPERM') {
		cause = 'Namzu does not have permission to write its files.'
	} else if (code === 'ENOSPC') {
		cause = 'The disk is full.'
	} else if (code === 'ENOENT') {
		cause = 'A file Namzu needs is missing.'
	} else if (code === 'EROFS') {
		cause = 'The folder is read-only.'
	} else if (isTurnInProgressError(err)) {
		switch (err.state) {
			case 'running':
				cause = 'Another reply is still running in this conversation.'
				break
			case 'paused':
				cause = 'A reply is paused. Resume it with /resume, or close it with /abandon.'
				break
			case 'interrupted':
				cause =
					'The previous reply was interrupted. Resume it with /resume, or close it with /abandon.'
				break
		}
	} else if (err instanceof Error && err.name === 'AbortError') {
		cause = 'It was stopped.'
	}
	if (cause) return `${couldNot} ${cause}`
	if (err instanceof StartupRefusal) return `${couldNot} ${err.message}`
	// A settings file Windows would not let Namzu make private or replace: the reason and the step.
	if (err instanceof UserConfigWriteError) return `${couldNot} ${err.sentence(homePath)}`
	if (err instanceof CredentialStoreError)
		return `${couldNot} Namzu could not confirm that the file is private to your account, so it did not write it${err.transient ? '; Windows did not answer, so try again in a moment' : '; another account has access that Namzu cannot remove'}. Details: ${homePath(err.message)}${/[.!?]$/.test(err.message) ? '' : '.'}`
	// A state file that was refused, not replaced: where its copies are is the whole point.
	if (err instanceof StateFileUnreadableError || err instanceof StateFileBusyError)
		return `${couldNot} ${err.sentence(homePath)}`
	// A sentence Namzu itself wrote for a person ("Delegated agents are still
	// active; ...") is shown as it is; anything that reads as machine output is not.
	if (err instanceof Error && isAuthoredSentence(err)) return `${couldNot} ${err.message}`
	if (debug && err instanceof Error && err.message)
		return `${couldNot} Details: ${err.message}${/[.!?]$/.test(err.message) ? '' : '.'}`
	return `${couldNot} Run with --debug for details.`
}

/** These structured fields belong to the memory operation lock, not every storage failure. */
function memoryLockPath(err: unknown): string | undefined {
	if (codeOf(err) !== 'storage_error' || !err || typeof err !== 'object' || !('details' in err))
		return undefined
	const details = err.details
	if (
		!details ||
		typeof details !== 'object' ||
		!('lockPath' in details) ||
		!('timeoutMs' in details)
	)
		return undefined
	return typeof details.lockPath === 'string' &&
		details.lockPath.length > 0 &&
		typeof details.timeoutMs === 'number' &&
		Number.isSafeInteger(details.timeoutMs) &&
		details.timeoutMs > 0
		? details.lockPath
		: undefined
}

/** The sentence for a working directory Namzu cannot start in; the folder is written with `~`. */
export function workingDirectoryProblem(
	path: string,
	err: unknown,
	debug: boolean = debugRequested(),
): string {
	const couldNot = `Namzu could not open the folder ${homePath(path)}.`
	const code = codeOf(err)
	if (code === 'ENOENT' || code === 'ENOTDIR') {
		return `${couldNot} It does not exist. Check the path, then try again.`
	}
	if (code === 'EACCES' || code === 'EPERM') {
		return `${couldNot} Namzu does not have permission to read it. Choose another folder.`
	}
	return `${explainFailure(err, couldNot, debug)} Choose another folder.`
}

function codeOf(err: unknown): string | undefined {
	if (err && typeof err === 'object' && 'code' in err) {
		const code = (err as { code?: unknown }).code
		return typeof code === 'string' ? code : undefined
	}
	return undefined
}

const BUILT_IN_ERRORS = new Set([
	'TypeError',
	'RangeError',
	'SyntaxError',
	'ReferenceError',
	'URIError',
	'EvalError',
	'AggregateError',
])

/**
 * Whether an error's message is a finished sentence meant for a person, not
 * machine output: a plain `Error` without a system code, a capital letter and a
 * full stop, one line, no paths, JSON, stack frames or `undefined`. The test is
 * deliberately strict; a message that fails it is hidden behind `--debug`.
 */
export function isAuthoredSentence(err: Error): boolean {
	if (BUILT_IN_ERRORS.has(err.name) || codeOf(err) !== undefined) return false
	const text = err.message
	if (text.length < 8 || text.length > 220) return false
	if (!/^[A-Z]/.test(text) || !/[.!?]$/.test(text)) return false
	if (
		/[\n\r{}[\]\\]|\w\/\w|~\/|\/\w+\/|\bat \S+:\d+|\b(undefined|null|NaN)\b|\b[A-Z_]{4,}\b/.test(
			text,
		)
	)
		return false
	return true
}
