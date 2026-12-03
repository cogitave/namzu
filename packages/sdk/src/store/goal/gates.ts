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

// Controls (C0 and C1), and the marks that hide, reorder or isolate text (zero-width, line and
// paragraph separators, direction marks and isolates, the byte order mark, the soft hyphen): a
// command or a name carrying one can read as something it is not when the list is shown.
const CONTROL_CHARACTER =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
	/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u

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

/** Shells: a line to run is given with a flag, whichever way the flag is written. */
const SHELL_PROGRAMS = new Set([
	'sh',
	'bash',
	'zsh',
	'dash',
	'ash',
	'ksh',
	'mksh',
	'pdksh',
	'yash',
	'rbash',
	'rksh',
	'rzsh',
	'csh',
	'tcsh',
	'fish',
	'nu',
	'nushell',
	'elvish',
	'xonsh',
	'rc',
	'cmd',
	'powershell',
	'powershell_ise',
	'pwsh',
	'pwsh-preview',
])

/** Programs that hand their arguments to a shell as one line, whatever the flags. */
const LINE_PROGRAMS = new Set(['wsl', 'ssh', 'mosh', 'rsh', 'forfiles', 'mshta'])

/** Programs that run a script or an expression written in their own arguments. */
interface CodeRunner {
	/** Letters that, anywhere in a single-dash word (`-e`, `-pe`, `-cprint(1)`), say code follows. */
	readonly cluster?: string
	/** Long flags (`--eval`, with or without `=`). */
	readonly long?: readonly string[]
	/** Bare words that are subcommands taking code (`deno eval`). */
	readonly words?: readonly string[]
	/**
	 * Only the flags before the first plain word are the program's own (a package
	 * runner's later `-c` belongs to the tool it runs). Flags that take a value are
	 * skipped with it.
	 */
	readonly leadingOnly?: boolean
}

/** Subcommands of the package runners that still read the runner's own flags after them. */
const RUNNER_SUBCOMMANDS = new Set(['exec', 'x', 'dlx', 'run', 'run-script'])

/** Flags of the package runners that take a value, so the value is not taken for the subcommand. */
const RUNNER_VALUE_FLAGS = new Set([
	'-C',
	'-F',
	'-w',
	'-p',
	'--dir',
	'--filter',
	'--prefix',
	'--workspace',
	'--cwd',
	'--package',
	'--registry',
	'--userconfig',
	'--loglevel',
	'--use-node-version',
])

const CODE_RUNNERS: Readonly<Record<string, CodeRunner>> = {
	python: { cluster: 'c' },
	pypy: { cluster: 'c' },
	py: { cluster: 'c' },
	node: { cluster: 'ep', long: ['eval', 'print'] },
	nodejs: { cluster: 'ep', long: ['eval', 'print'] },
	tsx: { cluster: 'ep', long: ['eval', 'print'] },
	'ts-node': { cluster: 'ep', long: ['eval', 'print'] },
	'ts-node-esm': { cluster: 'ep', long: ['eval', 'print'] },
	'babel-node': { cluster: 'ep', long: ['eval', 'print'] },
	coffee: { cluster: 'ec' },
	bun: { cluster: 'ep', long: ['eval', 'print'], words: ['repl'] },
	deno: { cluster: 'e', long: ['eval', 'print'], words: ['eval', 'repl'] },
	ruby: { cluster: 'e' },
	jruby: { cluster: 'e' },
	perl: { cluster: 'eE' },
	raku: { cluster: 'e' },
	php: { cluster: 'rRBE', long: ['run'] },
	lua: { cluster: 'e' },
	luajit: { cluster: 'e' },
	osascript: { cluster: 'e' },
	rscript: { cluster: 'e', long: ['expression'] },
	r: { cluster: 'e', long: ['expression'] },
	julia: { cluster: 'eEp', long: ['eval', 'print'] },
	groovy: { cluster: 'e' },
	scala: { cluster: 'e' },
	clojure: { cluster: 'e' },
	clj: { cluster: 'e' },
	elixir: { cluster: 'e', long: ['eval'] },
	erl: { cluster: 'e' },
	racket: { cluster: 'e', long: ['eval'] },
	ghc: { cluster: 'e' },
	ghci: { cluster: 'e' },
	jshell: { cluster: 'c' },
	guile: { cluster: 'ce' },
	tclsh: { cluster: 'c' },
	expect: { cluster: 'c' },
	psql: { cluster: 'c', long: ['command'] },
	mysql: { cluster: 'e', long: ['execute'] },
	mariadb: { cluster: 'e', long: ['execute'] },
	mongosh: { long: ['eval'] },
	mongo: { long: ['eval'] },
	gdb: { cluster: 'e', long: ['eval-command', 'ex', 'iex', 'init-eval-command'] },
	sqlite: {},
	tar: { cluster: 'I', long: ['to-command', 'checkpoint-action', 'use-compress-program'] },
	rsync: { cluster: 'e', long: ['rsh'] },
	su: { cluster: 'c', long: ['command'] },
	runuser: { cluster: 'c', long: ['command'] },
	sg: { cluster: 'c' },
	script: { cluster: 'c', long: ['command'] },
	sudo: { cluster: 'si', long: ['shell', 'login'] },
	doas: { cluster: 's' },
	vim: { cluster: 'c', long: ['cmd'] },
	nvim: { cluster: 'c', long: ['cmd'] },
	vi: { cluster: 'c', long: ['cmd'] },
	ex: { cluster: 'c', long: ['cmd'] },
	emacs: { cluster: 'ef', long: ['eval', 'funcall', 'execute'] },
	emacsclient: { cluster: 'e', long: ['eval'] },
	npx: { cluster: 'c', long: ['call', 'shell-mode'], leadingOnly: true },
	npm: { cluster: 'c', long: ['call', 'shell-mode'], leadingOnly: true },
	pnpm: { cluster: 'c', long: ['call', 'shell-mode'], leadingOnly: true },
	yarn: { cluster: 'c', long: ['call', 'shell-mode'], leadingOnly: true },
}

/**
 * Programs whose first plain word is a program text (awk, sed): refused unless
 * the program comes from a file (`-f`) and no inline program is added.
 */
const PROGRAM_TEXT_RUNNERS = new Set(['awk', 'gawk', 'mawk', 'nawk', 'sed', 'gsed'])

/** Python's modules that run a string given to them. */
const PYTHON_CODE_MODULES = new Set(['timeit', 'code', 'codeop', 'runpy', 'idlelib'])

/** The program's own name: no folder, lowercase, no Windows extension, no version (`python3.12`). */
function programName(program: string): string {
	// Windows reads `cmd.`, `cmd.exe ` and `cmd.exe:stream` as cmd.exe.
	const base = (program.trim().split(/[\\/]/u).pop() ?? program)
		.toLowerCase()
		.replace(/:.*$/u, '')
		.replace(/[. ]+$/u, '')
	const noExtension = base.replace(/\.(exe|cmd|bat|com|ps1)$/u, '')
	const noVersion = noExtension.replace(/[-_.]?\d+(?:\.\d+)*[a-z]?$/u, '')
	return noVersion === '' ? noExtension : noVersion
}

/** A flag as PowerShell reads it: any dash or slash, lowercase, without `:value`. */
function powershellFlag(word: string): string {
	return word
		.trim()
		.toLowerCase()
		.replace(/^[-/–—―]+/u, '')
		.split(/[:=]/u)[0] as string
}

function powershellRunsLine(words: readonly string[]): boolean {
	return words.some((word) => {
		if (!/^[-/–—―]/u.test(word.trim())) return false
		const flag = powershellFlag(word)
		if (flag === '') return false
		// PowerShell takes any unique start of a flag name: -c, -com, -enc, -e, -ec, -cwa.
		return (
			'command'.startsWith(flag) ||
			'encodedcommand'.startsWith(flag) ||
			'commandwithargs'.startsWith(flag) ||
			flag === 'ec' ||
			flag === 'cwa'
		)
	})
}

/**
 * Programs that run a command given through one of their own flags or
 * subcommands (`git rebase -x`, `nix-shell --run`, `tmux run-shell`).
 */
interface CommandFlags {
	/** Long flags, with or without `=`. */
	readonly long?: readonly string[]
	/** Single-dash flags that may carry their value attached (`-xcmd`). */
	readonly prefix?: readonly string[]
	/** Bare words (a subcommand, a verb) that take a command, compared in lower case. */
	readonly words?: readonly string[]
	/** Words that follow one another in this order, other words between them allowed. */
	readonly sequences?: readonly (readonly string[])[]
}

const COMMAND_FLAG_PROGRAMS: Readonly<Record<string, CommandFlags>> = {
	'nix-shell': { long: ['run', 'command'], prefix: ['-c'] },
	nix: { long: ['command'], prefix: ['-c'] },
	nodemon: { long: ['exec'], prefix: ['-x'] },
	lldb: {
		long: [
			'one-line',
			'one-line-before-file',
			'one-line-on-crash',
			'source',
			'source-before-file',
			'source-on-crash',
		],
		prefix: ['-o', '-O', '-s', '-S', '-k', '-K'],
	},
	tmux: {
		words: [
			'run-shell',
			'run',
			'if-shell',
			'if',
			'pipe-pane',
			'pipep',
			'new-session',
			'new',
			'new-window',
			'neww',
			'split-window',
			'splitw',
			'respawn-pane',
			'respawnp',
			'respawn-window',
			'respawnw',
			'display-popup',
			'popup',
		],
	},
	rc: { prefix: ['-c'] },
	sbcl: { long: ['eval'] },
	clisp: { prefix: ['-x'] },
	csi: { prefix: ['-e', '-p'], long: ['eval', 'print'] },
	runghc: { prefix: ['-e'] },
	runhaskell: { prefix: ['-e'] },
	crystal: { words: ['eval'] },
	'redis-cli': { words: ['eval', 'evalsha', 'eval_ro', 'evalsha_ro', 'fcall', 'fcall_ro'] },
	fzf: { long: ['preview', 'bind', 'with-shell'] },
	zip: { long: ['unzip-command'], prefix: ['-TT'] },
	find: { words: ['-exec', '-execdir', '-ok', '-okdir'] },
	rg: { long: ['pre', 'hostname-bin'] },
	ripgrep: { long: ['pre', 'hostname-bin'] },
}

function commandFlagRuns(rule: CommandFlags, words: readonly string[]): boolean {
	const trimmed = words.map((word) => word.trim())
	const lowered = trimmed.map((word) => word.toLowerCase())
	for (const word of trimmed) {
		if (rule.long?.some((long) => word === `--${long}` || word.startsWith(`--${long}=`)) === true) {
			return true
		}
		if (
			rule.prefix?.some((flag) => word.startsWith(flag) && !word.startsWith('--')) === true &&
			/^-[^-]/u.test(word)
		) {
			return true
		}
	}
	if (rule.words?.some((word) => lowered.includes(word.toLowerCase())) === true) return true
	return (
		rule.sequences?.some((sequence) => {
			let from = 0
			return sequence.every((part) => {
				const at = lowered.indexOf(part, from)
				if (at < 0) return false
				from = at + 1
				return true
			})
		}) === true
	)
}

/** Modules of `ansible -m` that run a command on the target. */
const ANSIBLE_COMMAND_MODULES = new Set([
	'shell',
	'command',
	'raw',
	'script',
	'expect',
	'win_shell',
	'win_command',
])

function ansibleRunsCommand(words: readonly string[]): boolean {
	const moduleOf = (value: string | undefined): boolean => {
		if (value === undefined) return false
		const last = value.trim().toLowerCase().split('.').pop() ?? ''
		return ANSIBLE_COMMAND_MODULES.has(last)
	}
	for (let index = 0; index < words.length; index += 1) {
		const word = (words[index] as string).trim()
		if (word === '-m' || word === '--module-name') {
			if (moduleOf(words[index + 1])) return true
		} else if (word.startsWith('--module-name=')) {
			if (moduleOf(word.slice('--module-name='.length))) return true
		} else if (/^-m[^-]/u.test(word) && moduleOf(word.slice(2))) {
			return true
		}
	}
	return false
}

const GIT_VALUE_FLAGS = new Set([
	'-C',
	'--git-dir',
	'--work-tree',
	'--namespace',
	'--super-prefix',
	'--attr-source',
])

/** The subcommand of a git line: the first plain word after git's own flags. */
function gitSubcommand(words: readonly string[]): string | undefined {
	for (let index = 0; index < words.length; index += 1) {
		const word = (words[index] as string).trim()
		if (GIT_VALUE_FLAGS.has(word)) {
			index += 1
			continue
		}
		if (!word.startsWith('-')) return word.toLowerCase()
	}
	return undefined
}

/**
 * git subcommands and flags that run a command: `rebase -x`, `bisect run`,
 * `submodule foreach`, `filter-branch --*-filter`, `difftool -x`, `grep -O`,
 * `--upload-pack`, `--receive-pack`, `archive --exec`, `clone -u`.
 */
function gitRunsCommand(words: readonly string[]): boolean {
	const trimmed = words.map((word) => word.trim())
	if (
		trimmed.some(
			(word) =>
				/^--(upload-pack|receive-pack|exec|extcmd|open-files-in-pager)(=|$)/u.test(word) ||
				/^--[a-z]+(?:-[a-z]+)*-filter(=|$)/u.test(word),
		)
	) {
		return true
	}
	const sub = gitSubcommand(trimmed)
	const rest = trimmed.slice(trimmed.findIndex((word) => word.toLowerCase() === sub) + 1)
	if (sub === 'bisect' && rest.some((word) => word.toLowerCase() === 'run')) return true
	if (sub === 'submodule' && rest.some((word) => word.toLowerCase() === 'foreach')) return true
	if (sub === 'rebase' && rest.some((word) => /^-[A-Za-z]*x/u.test(word))) return true
	if (sub === 'difftool' && rest.some((word) => /^-[A-Za-z]*x/u.test(word))) return true
	if (sub === 'grep' && rest.some((word) => /^-[A-Za-z]*O/u.test(word))) return true
	if (sub === 'clone' && rest.some((word) => /^-[A-Za-z]*u/u.test(word))) return true
	return false
}

/** `cmd` runs the rest of its line behind /c, /k or /r, however the switches are joined (`/d/s/c`). */
function cmdRunsLine(words: readonly string[]): boolean {
	return words.some((word) => /^\/(?:[a-z:][^/]*\/)*[ckr]/iu.test(word.trim()))
}

function shellRunsLine(name: string, words: readonly string[]): boolean {
	if (name === 'powershell' || name === 'pwsh') return powershellRunsLine(words)
	if (name === 'cmd') return cmdRunsLine(words)
	return words.some((word) => {
		const flag = word.trim()
		// Any single-dash cluster that holds c: -c, -lc, -xec, -euxfc, -cprint.
		if (/^-[A-Za-z0-9]*c/u.test(flag)) return true
		// fish and nushell spell it out.
		return /^--(command|commands)(=|$)/u.test(flag)
	})
}

function clusterHas(word: string, letters: string): boolean {
	const match = /^-([A-Za-z0-9]+)/u.exec(word.trim())
	if (match === null) return false
	return [...(match[1] as string)].some((letter) => letters.includes(letter))
}

function runnerRunsCode(name: string, runner: CodeRunner, words: readonly string[]): boolean {
	// sqlite3 runs a shell line from a dot command given as an argument.
	if (
		name === 'sqlite' &&
		words.some(
			(word) =>
				/^\s*\.(shell|system|import|output|once|excel|www)\b/u.test(word) ||
				/^\s*\.read\s+["']?[|!]/u.test(word),
		)
	) {
		return true
	}
	let afterModuleFlag = false
	for (let index = 0; index < words.length; index += 1) {
		const word = (words[index] as string).trim()
		if (runner.leadingOnly === true) {
			if (RUNNER_VALUE_FLAGS.has(word)) {
				index += 1
				continue
			}
			// A subcommand that takes the runner's own flags goes on; any other word is the tool's.
			if (!word.startsWith('-') && !RUNNER_SUBCOMMANDS.has(word)) return false
		}
		if (runner.cluster !== undefined && clusterHas(word, runner.cluster)) return true
		if (
			runner.long?.some((long) => word === `--${long}` || word.startsWith(`--${long}=`)) === true
		) {
			return true
		}
		if (runner.words?.includes(word) === true) return true
		// An inline module is code too: node --import data:text/javascript,… , deno run https://…
		// The same behind an `=` (--import=data:…, --require=data:…, --loader=https://…).
		if (
			(name === 'node' || name === 'nodejs' || name === 'bun' || name === 'deno') &&
			/^(data:|https?:\/\/)/iu.test(word.replace(/^--?[A-Za-z][A-Za-z-]*=/u, ''))
		) {
			return true
		}
		if (name === 'python' || name === 'pypy' || name === 'py') {
			if (afterModuleFlag && PYTHON_CODE_MODULES.has(word)) return true
			afterModuleFlag = /^-[A-Za-z]*m$/u.test(word)
		}
	}
	return false
}

function programTextRuns(words: readonly string[]): boolean {
	let fromFile = false
	for (const raw of words) {
		const word = raw.trim()
		if (/^-[A-Za-z0-9]*[eE]/u.test(word) || /^--(source|expression|exec)(=|$)/u.test(word)) {
			return true
		}
		if (/^-[A-Za-z0-9]*f/u.test(word) || /^--file(=|$)/u.test(word)) fromFile = true
	}
	return !fromFile
}

/** `git -c name=value` sets configuration, and `alias.x=!line` or `core.sshCommand` runs a line. */
function gitSetsConfiguration(words: readonly string[]): boolean {
	for (let index = 0; index < words.length; index += 1) {
		const word = (words[index] as string).trim()
		if (/^-c/u.test(word) || /^--config-env(=|$)/u.test(word) || word === '--exec-path') return true
		if (GIT_VALUE_FLAGS.has(word)) {
			index += 1
			continue
		}
		if (!word.startsWith('-')) return false
	}
	return false
}

/** Variables that make a program load or run something else (a preload, a startup script, a pager or ssh command). */
const RISKY_ENVIRONMENT =
	/^(?:LD_.*|DYLD_.*|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PS4|PROMPT_COMMAND|IFS|PATH|PATHEXT|COMSPEC|PYTHON(?:STARTUP|HOME|PATH)|NODE_(?:OPTIONS|PATH)|PERL5?(?:OPT|LIB)|RUBY(?:OPT|LIB)|GIT_(?:SSH|SSH_COMMAND|PAGER|EXTERNAL_DIFF|ASKPASS|EDITOR|SEQUENCE_EDITOR|PROXY_COMMAND|EXEC_PATH|CONFIG.*)|SSH_ASKPASS|PAGER|EDITOR|VISUAL|LESSOPEN|LESSCLOSE|MANPAGER)$/u

const SHELL_LINE_MESSAGE =
	'a shell given a line to run (sh -c, cmd /c, powershell -Command) is not allowed: write the program and its arguments as separate words'
const INLINE_CODE_MESSAGE =
	'a program given code or a command line to run (python -c, node -e, perl -e, su -c, …) is not allowed: put the code in a file in the project and name the file'

/**
 * A command that hands a shell, or an interpreter, a line or a piece of code to
 * run is the string-for-a-shell this list exists to avoid: `sh -c "…"`,
 * `bash -euxfc "…"`, `cmd /r …`, `powershell -Command …`, `python -c …`,
 * `node -e …`, and the same behind `env`, `nice`, `timeout`, `xargs` or a path.
 * Refused by name and by flag in every position, so a repository's file cannot
 * smuggle one in as a list. A script file given to a shell or an interpreter
 * (`sh ./check.sh`, `node check.js`) is the project's own file and passes.
 *
 * This catches the common shell and inline-code forms, with a list of programs
 * that run a command through a flag or a subcommand. It is a mistake-catcher
 * and not a boundary: a list can still start any program, and a program can
 * read a flag by an abbreviation or a spelling this list does not know. The
 * boundary is the person's approval of the exact list when it comes from a
 * project's checked-in file (see the CLI).
 */
function shellLineProblem(words: readonly string[]): string | undefined {
	// Every position, not only the first: a wrapper (`env`, `nice -n 5`, `sudo -u x`, `xargs`,
	// `docker run image`) puts the program anywhere behind its own options.
	for (let index = 0; index < words.length; index += 1) {
		const name = programName(words[index] as string)
		const rest = words.slice(index + 1)
		// A short Windows name (POWERS~1.EXE) is the same program under a name this list cannot read.
		if (/~\d+\.(exe|cmd|bat|com)$/iu.test((words[index] as string).trim())) {
			return 'a short Windows name (like POWERS~1.EXE) hides which program runs: write its full name'
		}
		if (LINE_PROGRAMS.has(name) && rest.length > 0) {
			return `${name} runs its arguments as a line for a shell: name the program as separate words, not through ${name}`
		}
		// `env -S 'sh -c …'` splits one word into a command and runs it.
		if (name === 'env' && rest.some((word) => /^(-[A-Za-z]*S|--split-string)/u.test(word.trim()))) {
			return 'env -S runs one word as a command line: write the program and its arguments as separate words'
		}
		// `env NAME=value program`: a variable that makes the program run something else.
		if (name === 'env') {
			const risky = rest.find((word) => {
				const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=/u.exec(word.trim())
				return assignment !== null && RISKY_ENVIRONMENT.test(assignment[1] as string)
			})
			if (risky !== undefined) {
				return `${risky.split('=')[0]} changes which program or line runs: set it in the project, not in the gate`
			}
		}
		if (SHELL_PROGRAMS.has(name) && shellRunsLine(name, rest)) return SHELL_LINE_MESSAGE
		const runner = CODE_RUNNERS[name]
		if (runner !== undefined && runnerRunsCode(name, runner, rest)) return INLINE_CODE_MESSAGE
		if (PROGRAM_TEXT_RUNNERS.has(name) && rest.length > 0 && programTextRuns(rest)) {
			return `${name} given its program as text is not allowed: put the program in a file and name it with -f`
		}
		if (name === 'git' && gitSetsConfiguration(rest)) {
			return 'git -c sets configuration that can run a command: set it in a config file instead'
		}
		if (name === 'git' && gitRunsCommand(rest)) {
			return 'a git flag or subcommand that runs a command (rebase -x, bisect run, submodule foreach, --upload-pack, filter-branch --*-filter) is not allowed: run the commands as separate gates'
		}
		const flagRule = COMMAND_FLAG_PROGRAMS[name]
		if (flagRule !== undefined && commandFlagRuns(flagRule, rest)) {
			return `${name} given a command to run through one of its flags or subcommands is not allowed: name that command as the gate instead`
		}
		if (name === 'ansible' && ansibleRunsCommand(rest)) {
			return 'ansible -m shell (or command, raw, script) runs a command line: name the program as separate words'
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
