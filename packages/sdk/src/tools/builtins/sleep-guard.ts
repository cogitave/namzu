/**
 * A leading `sleep` of this many seconds or more is refused where a better
 * way to wait exists (a background job to wait on, or a monitor).
 */
export const LONG_SLEEP_SECONDS = 25

/**
 * Describes the long wait a command opens with, or `null` when it does not
 * open with one. Only a first sub-command that is exactly `sleep <seconds>`
 * counts; a sleep in the middle of a chain, or a suffixed one (`sleep 30s`),
 * is left alone.
 */
export function leadingLongSleep(command: string): string | null {
	const parts = command
		.split(/&&|\|\||;|\||\n/)
		.map((part) => part.trim())
		.filter((part) => part !== '')
	const head = parts[0]
	if (head === undefined) return null
	const match = /^sleep\s+(\d+(?:\.\d*)?)$/.exec(head)
	if (!match) return null
	const seconds = Number.parseFloat(match[1] ?? '')
	if (!(seconds >= LONG_SLEEP_SECONDS)) return null
	const rest = parts.slice(1).join(' ').trim()
	return rest ? `sleep ${seconds} followed by: ${rest}` : `standalone sleep ${seconds}`
}

/** What the model is told when a long leading sleep is refused. */
export function longSleepRefusal(what: string): string {
	return `Blocked: ${what}. Do not wait with sleeps. For a condition, run a background until-loop (\`until <check>; do sleep 2; done\`) with run_in_background: true and end your turn, you are told when it exits; for a stream of events, use monitor. Do not chain shorter sleeps to work around this block.`
}

/**
 * Describes a chain of two or more `sleep <seconds>` sub-commands that add up
 * to a long wait, or `null`. A sleep inside a loop (`do sleep 2`) is not a
 * sub-command of its own and is left alone.
 */
export function chainedSleeps(command: string): string | null {
	const sleeps = command
		.split(/&&|\|\||;|\||\n/)
		.map((part) => /^\s*sleep\s+(\d+(?:\.\d*)?)\s*$/.exec(part))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => Number.parseFloat(m[1] ?? ''))
	const total = sleeps.reduce((a, b) => a + b, 0)
	return sleeps.length >= 2 && total >= LONG_SLEEP_SECONDS
		? `${sleeps.length} chained sleeps adding up to ${total} seconds`
		: null
}

/** A `timeout` cap at or above this many seconds is left alone: a person can finish a sign-in in it. */
const SIGN_IN_CAP_SECONDS = 600

const SIGN_IN_WORD = /\b(?:login|log-in|signin|sign-in|authenticate|auth|until)\b/i

/**
 * Describes a sign-in command held in the foreground under a `timeout` cap, or
 * `null`. Only a first sub-command of the form `timeout <seconds> <command>`
 * whose command words (a URL is not a command word) name a login counts. A
 * sign-in waits for a person, and a short cap ends it before they finish.
 */
export function cappedSignIn(command: string): string | null {
	const head = command
		.split(/&&|\|\||;|\||\n/)
		.map((part) => part.trim())
		.find((part) => part !== '')
	if (head === undefined) return null
	const match = /^timeout\s+(?:-[-\w=]+\s+)*(\d+(?:\.\d*)?)[smh]?\s+(.+)$/.exec(head)
	if (!match) return null
	const unit = /^timeout\s+(?:-[-\w=]+\s+)*\d+(?:\.\d*)?([smh])?\s/.exec(head)?.[1] ?? 's'
	const seconds = Number.parseFloat(match[1] ?? '') * (unit === 'h' ? 3600 : unit === 'm' ? 60 : 1)
	if (!(seconds < SIGN_IN_CAP_SECONDS)) return null
	const words = (match[2] ?? '').split(/\s+/).filter((word) => !word.includes('://'))
	return SIGN_IN_WORD.test(words.join(' '))
		? `timeout ${match[1]} around a command that waits`
		: null
}

/** What the model is told when a sign-in command is capped by `timeout`. */
export function cappedSignInRefusal(what: string): string {
	return `Blocked: ${what}. A command that asks for a sign-in waits for a person, and a short cap ends it before they finish. Run it with run_in_background: true and no timeout wrapper, tell the person the step, then end your turn: you are told when it exits. To watch for a line it prints, use monitor.`
}
