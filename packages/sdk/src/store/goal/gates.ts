import type {
	GoalGateEntry,
	GoalGateResult,
	GoalGates,
	GoalGatesSpec,
} from '../../types/goal/index.js'

/** Most gates one goal may carry. */
export const GOAL_GATE_MAX_ENTRIES = 8
/** Most words in one gate's command. */
export const GOAL_GATE_MAX_ARGS = 64
/** Longest single word of a gate's command, in characters. */
export const GOAL_GATE_MAX_ARG_CHARS = 2048
/** Longest folder path a gate may name, in characters. */
export const GOAL_GATE_MAX_CWD_CHARS = 512
/** Longest name a gate may carry, in characters. */
export const GOAL_GATE_MAX_NAME_CHARS = 120
/** Longest output tail kept for a gate result, in characters. */
export const GOAL_GATE_MAX_TAIL_CHARS = 2000
/** Longest a gate may run, in milliseconds (one hour). */
export const GOAL_GATE_MAX_TIMEOUT_MS = 3_600_000
/** Shortest a gate may be given, in milliseconds. */
export const GOAL_GATE_MIN_TIMEOUT_MS = 1_000
/** How long a gate may run when its entry says nothing, in milliseconds (five minutes). */
export const GOAL_GATE_DEFAULT_TIMEOUT_MS = 300_000
/** Rounds in a row that may end with a failing gate before the goal stops, when nothing says otherwise. */
export const GOAL_GATE_DEFAULT_MAX_FAILING_ROUNDS = 3
/** The block code of a goal stopped because its gates kept failing. */
export const GOAL_GATES_BLOCK_CODE = 'gates-failing'

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/u

/** Characters that need quoting for a person to read a word as one word. */
const PLAIN_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/u

/** A command as one line for a person to read. Never run: the host runs the list. */
export function goalGateCommandText(command: readonly string[]): string {
	return command
		.map((word) => (PLAIN_WORD.test(word) ? word : `'${word.replace(/'/gu, "'\\''")}'`))
		.join(' ')
}

/** Whether a gate's result is a pass. */
export function goalGatePassed(result: Pick<GoalGateResult, 'status'>): boolean {
	return result.status === 'passed'
}

/** The names of the gates that did not pass. */
export function goalGateFailedNames(results: readonly GoalGateResult[]): string[] {
	return results.filter((result) => !goalGatePassed(result)).map((result) => result.name)
}

/**
 * Reads one gate entry, or says what is wrong with it. The command is a list
 * of words; an empty word, a NUL or a control character in any word, a list
 * that is too long and a program that is only a shell given a line to run are
 * refused here so no host sees them.
 */
export function parseGoalGateEntry(
	value: unknown,
):
	| { readonly ok: true; readonly entry: GoalGateEntry }
	| { readonly ok: false; readonly problem: string } {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		return { ok: false, problem: 'a gate must be a mapping with a command' }
	}
	const raw = value as Record<string, unknown>
	for (const key of Object.keys(raw)) {
		if (key !== 'command' && key !== 'name' && key !== 'cwd' && key !== 'timeoutMs') {
			return { ok: false, problem: `${key} is not a gate field (command, name, cwd, timeoutMs)` }
		}
	}
	const command = raw.command
	if (!Array.isArray(command) || command.length === 0) {
		return {
			ok: false,
			problem: 'command must be a list of words, the program first (never one line for a shell)',
		}
	}
	if (command.length > GOAL_GATE_MAX_ARGS) {
		return { ok: false, problem: `command may have at most ${GOAL_GATE_MAX_ARGS} words` }
	}
	const words: string[] = []
	for (const word of command) {
		if (typeof word !== 'string')
			return { ok: false, problem: 'every word of command must be text' }
		if (word.length > GOAL_GATE_MAX_ARG_CHARS) {
			return {
				ok: false,
				problem: `a word of command is longer than ${GOAL_GATE_MAX_ARG_CHARS} characters`,
			}
		}
		if (CONTROL_CHARACTER.test(word)) {
			return { ok: false, problem: 'a word of command holds a control character' }
		}
		words.push(word)
	}
	const program = words[0] as string
	if (program.trim() === '' || program !== program.trim()) {
		return { ok: false, problem: 'the program (first word of command) must be a name or a path' }
	}
	const shellLine = shellLineProblem(words)
	if (shellLine !== undefined) return { ok: false, problem: shellLine }

	let cwd: string | undefined
	if (raw.cwd !== undefined) {
		if (typeof raw.cwd !== 'string' || raw.cwd.trim() === '') {
			return { ok: false, problem: 'cwd must be a folder inside the project, relative to it' }
		}
		const problem = cwdProblem(raw.cwd)
		if (problem !== undefined) return { ok: false, problem }
		cwd = raw.cwd
	}
	let timeoutMs: number | undefined
	if (raw.timeoutMs !== undefined) {
		if (
			typeof raw.timeoutMs !== 'number' ||
			!Number.isSafeInteger(raw.timeoutMs) ||
			raw.timeoutMs < GOAL_GATE_MIN_TIMEOUT_MS ||
			raw.timeoutMs > GOAL_GATE_MAX_TIMEOUT_MS
		) {
			return {
				ok: false,
				problem: `timeoutMs must be a whole number from ${GOAL_GATE_MIN_TIMEOUT_MS} to ${GOAL_GATE_MAX_TIMEOUT_MS}`,
			}
		}
		timeoutMs = raw.timeoutMs
	}
	let name = goalGateCommandText(words)
	if (raw.name !== undefined) {
		if (
			typeof raw.name !== 'string' ||
			raw.name.trim() === '' ||
			CONTROL_CHARACTER.test(raw.name)
		) {
			return { ok: false, problem: 'name must be a short line of text' }
		}
		name = raw.name.trim()
	}
	if (name.length > GOAL_GATE_MAX_NAME_CHARS)
		name = `${name.slice(0, GOAL_GATE_MAX_NAME_CHARS - 1)}…`
	return {
		ok: true,
		entry: {
			name,
			command: words,
			...(cwd !== undefined ? { cwd } : {}),
			...(timeoutMs !== undefined ? { timeoutMs } : {}),
		},
	}
}

const SHELL_PROGRAMS = new Set([
	'sh',
	'bash',
	'zsh',
	'dash',
	'ash',
	'ksh',
	'csh',
	'tcsh',
	'fish',
	'cmd',
	'cmd.exe',
	'powershell',
	'powershell.exe',
	'pwsh',
	'pwsh.exe',
])

/** Programs that hand their arguments to a shell as one line, whatever the flags. */
const LINE_PROGRAMS = new Set(['wsl', 'wsl.exe'])

/** The program's own name, without its folder or a Windows extension's case. */
function programName(program: string): string {
	const base = program.split(/[\\/]/u).pop() ?? program
	return base.toLowerCase()
}

/**
 * A command that hands a shell a line to run is the shell string this list
 * exists to avoid: `sh -c "…"`, `bash -lc "…"`, `cmd /c …`, `powershell
 * -Command …`, and the same behind `env` or `command`. Refused by name, so a
 * repository's file cannot smuggle a shell line in as a list. A script file
 * given to a shell (`sh ./check.sh`) is the person's own file and passes.
 */
function shellLineProblem(words: readonly string[]): string | undefined {
	// Every position, not only the first: a wrapper (`env`, `nice -n 5`, `sudo -u x`, `xargs`,
	// `docker run image`) puts the shell anywhere behind its own options.
	for (let index = 0; index < words.length; index += 1) {
		const program = words[index] as string
		const name = programName(program)
		if (LINE_PROGRAMS.has(name) && index < words.length - 1) {
			return 'wsl runs its arguments as a line for a shell: name the program inside the distribution as separate words, not through wsl'
		}
		// `env -S 'sh -c …'` splits one word into a command and runs it.
		if (
			name === 'env' &&
			words.slice(index + 1).some((word) => /^(-[A-Za-z]*S|--split-string)/u.test(word))
		) {
			return 'env -S runs one word as a command line: write the program and its arguments as separate words'
		}
		if (!SHELL_PROGRAMS.has(name)) continue
		const powershell = programName(program).startsWith('p')
		const runsLine = words.slice(index + 1).some((word) => {
			const flag = word.toLowerCase()
			if (/^\/[ck]$/u.test(flag)) return true
			if (powershell) {
				return (
					flag === '-c' ||
					flag === '-e' ||
					flag === '-ec' ||
					flag.startsWith('-command') ||
					flag.startsWith('-encodedcommand')
				)
			}
			// A short cluster that holds c: -c, -lc, -ic, -xec.
			return /^-[a-z]{1,4}$/u.test(flag) && flag.includes('c')
		})
		if (runsLine) {
			return 'a shell given a line to run (sh -c, cmd /c, powershell -Command) is not allowed: write the program and its arguments as separate words'
		}
	}
	return undefined
}

/** A folder a gate names must stay inside the project: relative, no `..`, no drive or root. */
function cwdProblem(cwd: string): string | undefined {
	if (cwd.length > GOAL_GATE_MAX_CWD_CHARS) {
		return `cwd is longer than ${GOAL_GATE_MAX_CWD_CHARS} characters`
	}
	if (CONTROL_CHARACTER.test(cwd)) return 'cwd holds a control character'
	if (/^([A-Za-z]:|[\\/]|~)/u.test(cwd) || cwd.startsWith('\\\\')) {
		return 'cwd must be inside the project, relative to it (no absolute path, drive or ~)'
	}
	if (cwd.split(/[\\/]+/u).some((part) => part === '..')) {
		return 'cwd must stay inside the project (no ..)'
	}
	return undefined
}

/**
 * The gates a goal is created with, checked: at most {@link GOAL_GATE_MAX_ENTRIES}
 * entries, each valid, and a failing-round cap of at least 1. Throws a
 * `TypeError` naming the first problem. `undefined` for no gates.
 */
export function goalGatesFrom(spec: GoalGatesSpec | undefined): GoalGates | undefined {
	if (spec === undefined || spec.entries.length === 0) return undefined
	if (spec.entries.length > GOAL_GATE_MAX_ENTRIES) {
		throw new TypeError(`a goal may carry at most ${GOAL_GATE_MAX_ENTRIES} gates.`)
	}
	const entries: GoalGateEntry[] = []
	const names = new Set<string>()
	for (const [index, raw] of spec.entries.entries()) {
		const parsed = parseGoalGateEntry(raw)
		if (!parsed.ok) throw new TypeError(`goal gate ${index + 1}: ${parsed.problem}.`)
		// A result is found by its gate's name, so two gates may not share one.
		if (names.has(parsed.entry.name)) {
			throw new TypeError(`goal gate ${index + 1}: the name ${parsed.entry.name} is used twice.`)
		}
		names.add(parsed.entry.name)
		entries.push(parsed.entry)
	}
	const cap = spec.maxFailingRounds ?? GOAL_GATE_DEFAULT_MAX_FAILING_ROUNDS
	if (!Number.isSafeInteger(cap) || cap < 1) {
		throw new TypeError('goal gate maxFailingRounds must be a whole number of at least 1.')
	}
	return { entries, maxFailingRounds: cap, failingRounds: 0, results: [] }
}

/** The end of a text, bounded, with the cut marked. */
export function goalGateTail(text: string, max = GOAL_GATE_MAX_TAIL_CHARS): string {
	const trimmed = text.replace(/\s+$/u, '')
	return trimmed.length > max ? `…${trimmed.slice(trimmed.length - (max - 1))}` : trimmed
}

/** The sentence for a goal stopped by its gates. */
export function goalGatesBlockSentence(
	gates: Pick<GoalGates, 'maxFailingRounds'>,
	names: readonly string[],
): string {
	const rounds = gates.maxFailingRounds
	return `${rounds} round${rounds === 1 ? '' : 's'} in a row ended with a completion gate failing: ${names.join('; ')}.`
}
