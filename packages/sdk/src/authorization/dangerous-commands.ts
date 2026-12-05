/**
 * The dangerous-command floor, read from what a command line RUNS.
 *
 * The floor used to be eleven regular expressions tested against the raw text
 * of the command, every hit a denial that no mode could lift. Two things were
 * wrong with that. It read text, not commands, so `echo "needs sudo"` and a
 * `# sudo` comment were refused as though they ran. And it put two different
 * kinds of thing in one list: acts that cannot be undone, and acts that are
 * merely a person's call (a root shell, a remote login, an `eval`). Bypass and
 * auto mode exist so a person can say "I accept the risk"; a hard denial on
 * `sudo -n true` left them no way to.
 *
 * So there are two tiers, and a finding says which:
 *
 * - `stop`: irreversible, refused in every mode. A recursive removal of the
 *   file system root, the home directory, a top-level directory, or a
 *   variable that may be empty followed by one; a file system created on a
 *   device; a raw write to a device with `dd of=/dev/…`; a fork bomb; a
 *   world-writable root.
 * - `ask`: intent, not damage. `sudo`, `su -`, `ssh user@host`, `eval` of a
 *   dynamic string, a download piped into a shell. The person is asked in the
 *   modes that ask; bypass and auto lift it as they lift any other ask.
 *
 * Strict mode (`strict: true`) keeps the old list as it was: every entry a
 * `stop`, matched on the raw text.
 *
 * This is not a security boundary (see `DANGEROUS_PATTERNS`). A command
 * assembled at runtime is read as far as the lexer can see it; the sandbox is
 * the boundary.
 */

import { homedir } from 'node:os'
import { posix } from 'node:path'

import { DANGEROUS_PATTERNS, DANGEROUS_REASONS, FORK_BOMB } from '../constants/tools/index.js'

import {
	downloadThenRunReason,
	installReason,
	isDownload,
	noteDownloadText,
	noteDownloads,
	runsDownloadedReason,
	textInstallReason,
} from './install-commands.js'
import { skipOneReexecWrapper } from './reexec-wrapper.js'
import {
	BARE_HOME,
	EMPTY_VARIABLE_ROOT,
	EMPTY_VARIABLE_TOP,
	fold,
	slashes,
	targetsOf,
} from './removal.js'
import {
	type ShellCommand,
	type ShellDialect,
	type ShellWord,
	basename,
	lexShellCommandLine,
} from './shell-lexer.js'

export type DangerousTier = 'stop' | 'ask'

export interface DangerousFinding {
	readonly tier: DangerousTier
	/**
	 * `install` when the command brings software onto the machine and runs it (a package
	 * install, an installer, a download that is run). The review layer asks about such a
	 * call every time in the modes that ask: no standing answer covers it.
	 */
	readonly kind?: 'install'
	/** What the command does, as a clause that starts with "it": "it removes the file system root". */
	readonly reason: string
}

export interface FindDangerousOptions {
	/** How deep a here-document body is being read inside another; callers leave it out. */
	readonly depth?: number
	/** The shell that runs the line; `sh` when unknown, which holds for every POSIX shell. */
	readonly dialect?: ShellDialect
	/** Every entry of the raw-text list is a `stop`. */
	readonly strict?: boolean
	/** The operator's home directory; the host's own when omitted. */
	readonly home?: string
	/** Environment deciding whether a variable may be empty; `process.env` when omitted. */
	readonly env?: Readonly<Record<string, string | undefined>>
}

/** One program a command runs: the command's own head, or what a wrapper (`sudo`, `env`, `nice`) runs. */
interface Layer {
	readonly program: string
	/** The head word as written, directory and extension included (`program` is its last path segment). */
	readonly path?: string
	readonly args: readonly ShellWord[]
}

const MAX_LAYERS = 8

type Variables = ReadonlyMap<string, string>
const NO_VARIABLES: Variables = new Map()

function plainWord(value: string): ShellWord {
	return { text: value, value, expands: false, quoted: false, substitutes: false }
}

/** `NAME=value` assignments of the whole line whose value is written out, for a head word that is a variable. */
function variablesOf(commands: readonly ShellCommand[]): Variables {
	const out = new Map<string, string>()
	for (const command of commands) {
		for (const word of command.words.slice(0, command.assignments)) {
			const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(word.value)
			if (match !== null && !word.expands) out.set(match[1] as string, match[2] as string)
		}
	}
	return out
}

/**
 * The program a head word that expands will run, when its text says so: a
 * variable the line sets (`"$S" ls` after `S=sudo`), or a substitution that
 * only prints a name (`$(echo sudo) ls`). `undefined` when it cannot be told.
 */
function resolveHead(head: ShellWord, vars: Variables): string | undefined {
	const variable = /^"?\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))"?$/.exec(head.text)
	if (variable !== null) {
		const value = vars.get((variable[1] ?? variable[2]) as string)
		return value === undefined || /\s/.test(value) ? undefined : basename(value)
	}
	const printed =
		/^"?(?:\$\(|`)\s*(?:echo|printf)\s+(?:-[A-Za-z]+\s+)*(?:'([^'\s]+)'|"([^"\s]+)"|([^\s'"$`()]+))\s*(?:\)|`)"?$/.exec(
			head.text,
		)
	if (printed !== null) {
		const name = printed[1] ?? printed[2] ?? printed[3]
		return name === undefined ? undefined : basename(name)
	}
	return undefined
}

/** `xargs`' own options that take the next word as their value. */
const XARGS_VALUE_OPTIONS = new Set([
	'-I',
	'-n',
	'-P',
	'-L',
	'-l',
	'-s',
	'-d',
	'-E',
	'-e',
	'-a',
	'-J',
	'--arg-file',
	'--delimiter',
	'--max-args',
	'--max-procs',
	'--max-lines',
	'--max-chars',
	'--eof',
	'--process-slot-var',
])

/** The command `xargs` runs, as a word list, or `undefined` when it has none. */
function xargsCommand(args: readonly ShellWord[]): readonly ShellWord[] | undefined {
	for (let i = 0; i < args.length; i += 1) {
		const value = (args[i] as ShellWord).value
		if (value === '--') return args.slice(i + 1)
		if (!value.startsWith('-') || value === '-') return args.slice(i)
		if (XARGS_VALUE_OPTIONS.has(value)) i += 1
	}
	return undefined
}

const FIND_EXEC = new Set(['-exec', '-execdir', '-ok', '-okdir'])

/** The commands `find -exec … ;` (or `+`) runs, one word list each. */
function findCommands(args: readonly ShellWord[]): readonly ShellWord[][] {
	const out: ShellWord[][] = []
	for (let i = 0; i < args.length; i += 1) {
		if (!FIND_EXEC.has((args[i] as ShellWord).value)) continue
		let end = i + 1
		while (end < args.length && !['+', ';'].includes((args[end] as ShellWord).value)) end += 1
		if (end > i + 1) out.push(args.slice(i + 1, end))
		i = end
	}
	return out
}

function layersOfWords(start: readonly ShellWord[], vars: Variables, used: { n: number }): Layer[] {
	const layers: Layer[] = []
	let words = start
	while (used.n < MAX_LAYERS) {
		used.n += 1
		let head = words[0]
		if (head === undefined) break
		if (head.expands) {
			const name = resolveHead(head, vars)
			if (name === undefined) break
			head = plainWord(name)
			words = [head, ...words.slice(1)]
		}
		const program = basename(head.value)
		const args = words.slice(1)
		layers.push({ program, path: head.value, args })
		if (program === 'xargs') {
			const inner = xargsCommand(args)
			if (inner !== undefined) layers.push(...layersOfWords(inner, vars, used))
			break
		}
		if (program === 'find') {
			for (const inner of findCommands(args)) layers.push(...layersOfWords(inner, vars, used))
			break
		}
		const step = skipOneReexecWrapper(words)
		if (step === null || !('rest' in step) || step.rest.length === 0) break
		words = step.rest
	}
	return layers
}

function layersOf(command: ShellCommand, vars: Variables = NO_VARIABLES): Layer[] {
	return layersOfWords(command.words.slice(command.assignments), vars, { n: 0 })
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])
const ELEVATORS = new Set(['sudo', 'sudoedit', 'doas', 'pkexec'])
const HARMLESS_DEVICES =
	/^\/dev\/(?:null|zero|full|stdout|stderr|stdin|tty|fd\/|(?:shm|pts|tcp|udp)(?:\/|$))/
const isDevice = (value: string): boolean =>
	value.startsWith('/dev/') && !HARMLESS_DEVICES.test(value)

/** Quoted text and comments blanked, so a word inside either never reads as a command. */
function blankQuotedText(line: string): string {
	let out = ''
	let quote: '"' | "'" | undefined
	for (let i = 0; i < line.length; i += 1) {
		const ch = line.charAt(i)
		if (quote !== undefined) {
			if (quote === '"' && ch === '\\') {
				out += '  '
				i += 1
				continue
			}
			if (ch === quote) quote = undefined
			out += ' '
			continue
		}
		if (ch === '\\') {
			out += '  '
			i += 1
			continue
		}
		if (ch === '"' || ch === "'") {
			quote = ch
			out += ' '
			continue
		}
		const before = i === 0 ? ' ' : line.charAt(i - 1)
		if (ch === '#' && /[\s;&|()]/.test(before)) {
			const end = line.indexOf('\n', i)
			const stop = end === -1 ? line.length : end
			out += ' '.repeat(stop - i)
			i = stop - 1
			continue
		}
		out += ch
	}
	return out
}

/** Whether `commands[index]` is a download that feeds the next command, a shell, through a pipe. */
function pipesDownloadIntoShell(
	line: string,
	commands: readonly ShellCommand[],
	index: number,
	cursors: { at: number },
	vars: Variables,
): boolean {
	const command = commands[index]
	if (command === undefined || command.origin !== 'line') return false
	const found = line.indexOf(command.text, cursors.at)
	if (found === -1) return false
	cursors.at = found + command.text.length
	const downloads = layersOf(command, vars).some(
		(layer) => layer.program === 'curl' || layer.program === 'wget',
	)
	if (!downloads) return false
	const rest = line.slice(found + command.text.length)
	const piped = /^[ \t]*(?:\\\n[ \t]*)*\|(?!\|)&?\s*/.exec(rest)
	if (piped === null) return false
	const next = commands[index + 1]
	return next !== undefined && layersOf(next, vars).some((layer) => SHELLS.has(layer.program))
}

function hardStop(layer: Layer, options: FindDangerousOptions): string | undefined {
	const { program, args } = layer
	if (program === 'rm' || program === 'rmdir') return irreversibleRemoval(args, options)
	if (/^mkfs(?:\.[A-Za-z0-9_]+)?$/.test(program)) {
		return args.some((arg) => isDevice(arg.value))
			? 'it creates a file system on a device'
			: undefined
	}
	if (program === 'shred' && args.some((arg) => isDevice(arg.value))) {
		return 'it overwrites a device with shred'
	}
	if (
		program === 'wipefs' &&
		args.some((arg) => ['-a', '--all', '-f', '--force'].includes(arg.value)) &&
		args.some((arg) => isDevice(arg.value))
	) {
		return 'it erases the signatures of a device with wipefs'
	}
	if (program === 'find') return irreversibleFind(args, options)
	if (program === 'dd') {
		const target = args.find((arg) => arg.value.startsWith('of=/dev/'))
		if (target !== undefined && isDevice(target.value.slice(3))) {
			return 'it writes raw data to a device with dd'
		}
		return undefined
	}
	if (program === 'chmod') {
		const modes = args.filter((arg) => /^0?777$/.test(arg.value))
		const onRoot = args.some((arg) => /^\/(?:\*)?$/.test(arg.value))
		if (modes.length > 0 && onRoot) return 'it makes the root directory world-writable'
	}
	return undefined
}

/** A redirection that writes to a device: `cat image > /dev/sda`. */
function deviceWrite(command: ShellCommand): string | undefined {
	for (const redirection of command.redirections) {
		if (!['>', '>>', '>|', '&>', '&>>'].includes(redirection.operator)) continue
		if (isDevice(redirection.target.value))
			return 'it writes raw data to a device with a redirection'
	}
	return undefined
}

const FIND_PLAIN = new Set([
	'-delete',
	'-depth',
	'-d',
	'-xdev',
	'-mount',
	'-print',
	'-print0',
	'-maxdepth',
	'-mindepth',
	'-P',
	'-L',
	'-H',
	'-ignore_readdir_race',
	'-noignore_readdir_race',
	'-follow',
])
const REMOVERS = new Set(['rm', 'rmdir', 'unlink', 'shred'])

/**
 * `find / -delete` and `find ~ -exec rm {} +` remove what `rm -rf /` would,
 * with the path named by `find` and not by the remover. It is a stop only when
 * no test narrows the match (`-name`, `-type`, `-mtime`, …) and a remover
 * runs; the path is then judged as `rm`'s own would be.
 */
function irreversibleFind(
	args: readonly ShellWord[],
	options: FindDangerousOptions,
): string | undefined {
	const spans = findCommands(args)
	const execs = new Set(args.map((arg) => arg.value).filter((value) => FIND_EXEC.has(value)))
	const removes =
		args.some((arg) => arg.value === '-delete') ||
		spans.some((span) =>
			layersOfWords(span, NO_VARIABLES, { n: 0 }).some((layer) => REMOVERS.has(layer.program)),
		)
	if (!removes) return undefined
	const paths: ShellWord[] = []
	let i = 0
	for (; i < args.length; i += 1) {
		const value = (args[i] as ShellWord).value
		if (['-H', '-L', '-P'].includes(value)) continue
		if (value.startsWith('-') || value === '(' || value === '!') break
		paths.push(args[i] as ShellWord)
	}
	let inExec = false
	for (const arg of args.slice(i)) {
		if (inExec) {
			if (arg.value === ';' || arg.value === '+') inExec = false
			continue
		}
		if (execs.has(arg.value)) {
			inExec = true
			continue
		}
		if (arg.value === '(' || arg.value === ')' || arg.value === '!') return undefined
		if (arg.value.startsWith('-') && !FIND_PLAIN.has(arg.value)) return undefined
	}
	const reason = irreversibleRemoval(paths, options, true)
	return reason === undefined ? undefined : reason.replace(/^it removes/, 'it deletes')
}

function askReason(layer: Layer): string | undefined {
	const { program, args } = layer
	if (ELEVATORS.has(program)) return `it runs with elevated privileges (${program})`
	if (program === 'su' && args.some((arg) => ['-', '-l', '--login'].includes(arg.value))) {
		return 'it switches user with su -'
	}
	if (
		program === 'ssh' &&
		args.some((arg) => !arg.value.startsWith('-') && /^[^@\s]+@\S/.test(arg.value))
	) {
		return 'it opens a remote shell (ssh user@host)'
	}
	if (
		/^mkfs(?:\.[A-Za-z0-9_]+)?$/.test(program) &&
		args.some((arg) => arg.expands && !arg.value.startsWith('-'))
	) {
		return 'it creates a file system on a path that is only known when it runs'
	}
	if (program === 'eval' && args.some((arg) => arg.quoted || arg.expands)) {
		return 'it evaluates a dynamic string with eval'
	}
	return undefined
}

/**
 * Why a removal can never be undone, or `undefined`: the file system root, the
 * home directory, a top-level directory (`/usr`, `/etc`), or a variable that
 * may be empty followed by one (`"$PREFIX/usr"`, `"$DIR/"`).
 *
 * This is the narrow class refused in every mode. `dangerousRemoval` is the
 * wider one, which asks. A recursive removal of `/tmp/build` or
 * `/usr/local/.wtest` is neither.
 */
function irreversibleRemoval(
	args: readonly ShellWord[],
	options: FindDangerousOptions,
	operands = false,
): string | undefined {
	const home = slashes(options.home ?? homedir()).replace(/(?<=.)\/$/, '')
	const env = options.env ?? process.env
	for (const target of operands ? args : targetsOf(args)) {
		const spelled = target.value
		if (spelled === '') continue
		if (/^\\+$/.test(spelled)) return 'it removes the drive root'
		if (BARE_HOME.test(spelled) || /^~\/*(?:\.?\*)?$/.test(spelled)) {
			return 'it removes the home directory'
		}
		const root = EMPTY_VARIABLE_ROOT.exec(spelled)
		if (root !== null) {
			return `it removes the file system root when $${root[1] ?? root[2]} is empty`
		}
		const top = EMPTY_VARIABLE_TOP.exec(spelled)
		if (top !== null) {
			const name = top[1] ?? top[2] ?? ''
			const value = env[name]
			if (typeof value !== 'string' || value === '') {
				return `it removes /${top[3]} when $${name} is empty`
			}
			continue
		}
		if (/[$`]/.test(spelled) || !spelled.startsWith('/')) continue
		// Trailing slashes and globs reach the same directory's contents.
		const bare = spelled.replace(/(?:\/+\.?\*+)*\/*$/, '')
		const settled = posix.normalize(bare === '' ? '/' : bare).replace(/(?<=.)\/+$/, '')
		if (settled === '/') return 'it removes the file system root'
		if (/^\/[^/]+$/.test(settled)) return `it removes the top-level directory ${settled}`
		if (fold(settled) === fold(home)) return 'it removes the home directory'
	}
	return undefined
}

/** Raw-text entries by position in {@link DANGEROUS_PATTERNS}: which are irreversible. */
const STOP_INDEXES = new Set([0, 1, 2, 3, 6])

/**
 * The reading for text that is not a command line the lexer can account for: a
 * tool's whole serialized input, or a line that does not parse. The raw list,
 * with the tier each entry has, and the uncertainty spent against the call.
 */
function findInRawText(text: string, options: FindDangerousOptions): DangerousFinding | undefined {
	let found: DangerousFinding | undefined
	for (const [index, pattern] of DANGEROUS_PATTERNS.entries()) {
		if (!pattern.test(text)) continue
		const tier: DangerousTier = options.strict === true || STOP_INDEXES.has(index) ? 'stop' : 'ask'
		if (found !== undefined && (found.tier === 'stop' || tier === 'ask')) continue
		found = { tier, reason: DANGEROUS_REASONS[index] ?? 'it matches a pattern this tool refuses' }
	}
	return found
}

/**
 * What in `command` the floor refuses or asks about, read from the commands it
 * runs, or `undefined` when nothing. A `stop` outranks an `ask`.
 *
 * `serialized` says `command` is a tool's whole JSON input, not a command line:
 * there is no telling which field runs, so the raw list reads it.
 */
export function findDangerousCommand(
	command: string,
	options: FindDangerousOptions & { readonly serialized?: boolean } = {},
): DangerousFinding | undefined {
	if (options.strict === true || options.serialized === true) return findInRawText(command, options)

	const depth = options.depth ?? 0
	const lexed = lexShellCommandLine(command, { dialect: options.dialect ?? 'sh' })
	let asked: DangerousFinding | undefined

	const masked = blankQuotedText(command)
	if (FORK_BOMB.test(masked)) return { tier: 'stop', reason: 'it defines a fork bomb' }

	const cursors = { at: 0 }
	const vars = variablesOf(lexed.commands)
	let install: string | undefined
	const everyLayer: Layer[] = []
	for (const [index, each] of lexed.commands.entries()) {
		const layers = layersOf(each, vars)
		everyLayer.push(...layers)
		const written = deviceWrite(each)
		if (written !== undefined) return { tier: 'stop', reason: written }
		for (const layer of layers) {
			const stop = hardStop(layer, options)
			if (stop !== undefined) return { tier: 'stop', reason: stop }
		}
		install ??= heredocInstall(each, layers, options, depth)
		if (install === undefined) {
			for (const layer of layers) {
				install = installReason(layer) ?? scriptInstallReason(layer)
				if (install !== undefined) break
			}
		}
		if (asked === undefined) {
			for (const layer of layers) {
				const reason = askReason(layer)
				if (reason !== undefined) {
					asked = { tier: 'ask', reason }
					break
				}
			}
		}
		if (
			asked === undefined &&
			pipesDownloadIntoShell(command, lexed.commands, index, cursors, vars)
		) {
			asked = { tier: 'ask', reason: 'it pipes a download into a shell' }
			install ??= 'it pipes a download into a shell'
		}
	}

	// A line the lexer stopped reading runs text it never showed. What it did
	// not read is tested as raw text, quoted words and comments blanked, so the
	// uncertainty spends against the call without refusing a harmless mention.
	if (!lexed.complete) {
		const rawFound = findInRawText(masked, options)
		if (rawFound !== undefined && (asked === undefined || rawFound.tier === 'stop')) {
			return rawFound
		}
	}
	// Installing software, and a download that is run: read from the commands the line runs, in the
	// same pass, and from this session's earlier downloads. A line the lexer could not read (every
	// `cmd` line, a heredoc it gave up on) is read as text: such a line is asked about anyway, so a
	// quoted mention costs nothing it was not already costing.
	install ??=
		downloadedScriptRun(lexed.commands, vars, everyLayer) ??
		downloadThenRunReason(everyLayer) ??
		runsDownloadedReason(everyLayer) ??
		(lexed.complete && !lexed.opaque ? undefined : textInstallReason(command))
	noteDownloads(everyLayer, redirectedDownloads(lexed.commands, vars))
	noteDownloadText(command)
	if (install !== undefined) return { tier: 'ask', kind: 'install', reason: install }
	return asked
}

const HEREDOC_HOSTS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh'])

/** What a here-document handed to a shell or an interpreter installs: its body is a script of its own. */
function heredocInstall(
	command: ShellCommand,
	layers: readonly Layer[],
	options: FindDangerousOptions,
	depth: number,
): string | undefined {
	for (const redirection of command.redirections) {
		if (!redirection.operator.startsWith('<<') || redirection.body === undefined) continue
		const host = layers.find(
			(layer) => HEREDOC_HOSTS.has(layer.program) || SCRIPT_HOSTS.test(layer.program.toLowerCase()),
		)
		if (host === undefined) continue
		const found =
			depth < 2 && HEREDOC_HOSTS.has(host.program)
				? findDangerousCommand(redirection.body, { ...options, depth: depth + 1 })
				: undefined
		if (found?.kind === 'install') return found.reason
		const text = textInstallReason(redirection.body)
		if (text !== undefined) return text
	}
	return undefined
}

/** A shell or `eval` handed what a download printed: `sh -c "$(curl URL)"`. */
function downloadedScriptRun(
	commands: readonly ShellCommand[],
	vars: Variables,
	layers: readonly Layer[],
): string | undefined {
	const fetched = commands.some(
		(each) =>
			each.origin === 'substitution' && layersOf(each, vars).some((layer) => isDownload(layer)),
	)
	if (!fetched) return undefined
	const runs = layers.some(
		(layer) =>
			HEREDOC_HOSTS.has(layer.program) ||
			['eval', 'source', '.', 'exec'].includes(layer.program) ||
			SCRIPT_HOSTS.test(layer.program.toLowerCase()),
	)
	return runs ? 'it runs a script that a download printed' : undefined
}

/** Where a download is sent with a redirection: `curl URL > tools/jq`. */
function redirectedDownloads(commands: readonly ShellCommand[], vars: Variables): string[] {
	const out: string[] = []
	for (const each of commands) {
		if (!layersOf(each, vars).some((layer) => isDownload(layer))) continue
		for (const redirection of each.redirections) {
			if (!['>', '>>', '>|', '&>'].includes(redirection.operator)) continue
			const target = redirection.target.value
			if (target !== '' && !target.startsWith('/dev/'))
				out.push(target.slice(target.lastIndexOf('/') + 1))
		}
	}
	return out
}

/** Programs that take a script as one argument: what an inline script installs or downloads and runs. */
const SCRIPT_HOSTS =
	/^(?:eval|powershell|pwsh|cmd|python[\d.]*|py|node|nodejs|perl|ruby|php|deno|bun|osascript|wscript|cscript)$/

function scriptInstallReason(layer: Layer): string | undefined {
	const key = layer.program.toLowerCase().replace(/\.(?:exe|cmd|bat)$/, '')
	if (!SCRIPT_HOSTS.test(key)) return undefined
	const text = layer.args.map((arg) => arg.value).join(' ')
	return text === '' ? undefined : textInstallReason(text)
}

/**
 * The refusal text for a finding, in the two voices a refusal has. The first
 * line is a plain sentence for the person; the rest tells the model what to do
 * next. A `stop` is final; an `ask` is a question the person answers.
 */
export function describeDangerousFinding(finding: DangerousFinding): string {
	const what = `this command ${finding.reason.replace(/^it /, '')}`
	if (finding.tier === 'ask') {
		return `${what}, so the person is asked before it runs`
	}
	return `${what}.\nNothing ran. Do not retry it or a reworded form; tell the user what you were trying to do and let them run it or decide.`
}
