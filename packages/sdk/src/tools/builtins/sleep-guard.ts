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
	return `Blocked: ${what}. Do not wait with sleeps. To wait until a condition is true, run a background until-loop (\`until <check>; do sleep 2; done\`) with run_in_background: true and end your turn, you are told when it exits, or give the same loop to monitor, where its exit or an output line is the event; for a stream of events, use monitor. Do not chain shorter sleeps to work around this block.`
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

/** A script or command named for a sign-in: `login`, `./login.sh`, `sign-in.mjs`. */
const SIGN_IN_COMMAND = /^(?:login|log-in|signin|sign-in|authenticate)(?:\.\w+)?$/i

/** A word that, as the first or second word of a command, makes it a sign-in: `gh auth`, `npm login`. */
const SIGN_IN_WORDS = new Set(['login', 'log-in', 'signin', 'sign-in', 'authenticate', 'auth'])

const ENV_ASSIGNMENT = /^[A-Za-z_]\w*=/

function stripQuotes(word: string): string {
	return word.replace(/^['"]+|['"]+$/g, '')
}

/** Seconds a `timeout` duration word names, or `null` when it is not one. */
function durationSeconds(word: string): number | null {
	const m = /^(\d+(?:\.\d*)?)([smhd])?$/.exec(word)
	if (!m) return null
	const unit = m[2] ?? 's'
	return (
		Number.parseFloat(m[1] ?? '') *
		(unit === 'd' ? 86400 : unit === 'h' ? 3600 : unit === 'm' ? 60 : 1)
	)
}

/**
 * One sub-command's leading `timeout` cap and the words it runs, after
 * `VAR=value`, `env` and `nice`-style prefixes are dropped, or `null` when it
 * is not a capped command. `timeout`, `gtimeout` and a path to either count.
 */
function cappedWords(part: string): { seconds: number; words: string[] } | null {
	const tokens = part.split(/\s+/).filter((token) => token !== '')
	let i = 0
	const skipPrefixes = (): void => {
		for (;;) {
			const token = tokens[i]
			if (token === undefined) return
			if (ENV_ASSIGNMENT.test(token)) i++
			else if (token === 'env' || token === 'command' || token === 'exec') {
				i++
				while (tokens[i] !== undefined && /^-/.test(tokens[i] ?? '')) i++
			} else return
		}
	}
	skipPrefixes()
	const name = (tokens[i] ?? '').split('/').pop()
	if (name !== 'timeout' && name !== 'gtimeout') return null
	i++
	while (tokens[i] !== undefined && /^-/.test(tokens[i] ?? '')) {
		// `-k 5` and `-s TERM` take a value; the long forms use `=`.
		i += /^-[ks]$/.test(tokens[i] ?? '') ? 2 : 1
	}
	const seconds = durationSeconds(tokens[i] ?? '')
	if (seconds === null) return null
	i++
	const rest = tokens.slice(i)
	i = 0
	// A command run through a shell: read what the quoted string starts with.
	const words = rest.map(stripQuotes)
	return { seconds, words }
}

/** Whether the words a capped command runs name a sign-in or an until-loop. */
function waitsForSomething(words: string[]): boolean {
	let w = words
	while (w[0] !== undefined && (ENV_ASSIGNMENT.test(w[0]) || w[0] === 'env')) w = w.slice(1)
	const first = (w[0] ?? '').split('/').pop() ?? ''
	if (first === 'until') return true
	if (/^(?:ba|z|da)?sh$/.test(first)) {
		const c = w.findIndex((word) => /^-\w*c$/.test(word))
		if (c !== -1)
			return (
				(w[c + 1] ?? '') === 'until' ||
				SIGN_IN_COMMAND.test((w[c + 1] ?? '').split('/').pop() ?? '')
			)
	}
	if (SIGN_IN_COMMAND.test(first)) return true
	const subs = w.slice(1, 4).filter((word) => !word.startsWith('-'))
	return SIGN_IN_WORDS.has(subs[0] ?? '') && first !== 'timeout'
}

/**
 * Describes a sign-in command or an until-loop held under a `timeout` cap, or
 * `null`. Every sub-command is read; `VAR=value`, `env` and `gtimeout` do not
 * hide it. Only command words count: a flag (`--auth`) or a path
 * (`/auth/health`) does not. A sign-in waits for a person, and a short cap
 * ends it before they finish.
 */
export function cappedSignIn(command: string): string | null {
	for (const part of command.split(/&&|\|\||;|\||\n/)) {
		const capped = cappedWords(part.trim())
		if (!capped || !(capped.seconds < SIGN_IN_CAP_SECONDS)) continue
		if (waitsForSomething(capped.words))
			return `timeout ${capped.seconds} around a command that waits`
	}
	return null
}

/**
 * What the model is told when a sign-in command is capped by `timeout`. A
 * background launch is told to drop the wrapper; a foreground one to move to
 * a background job.
 */
export function cappedSignInRefusal(what: string, background = false): string {
	return background
		? `Blocked: ${what}. The command waits for a person or a condition, and a short cap ends it before they finish, even in the background. Start it again with run_in_background: true and no timeout wrapper, tell the person the step, then end your turn: you are told when it exits. To watch for a line it prints, use monitor.`
		: `Blocked: ${what}. A command that asks for a sign-in waits for a person, and a short cap ends it before they finish. Run it with run_in_background: true and no timeout wrapper, tell the person the step, then end your turn: you are told when it exits. To watch for a line it prints, use monitor.`
}
