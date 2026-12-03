/**
 * The files a shell command line names, read before it runs.
 *
 * The file tools declare a `pathArgument`, so the kernel can see which path a
 * call reaches. A shell command line has no such argument: `cat /etc/passwd`
 * and `echo x > ~/.profile` carry their paths inside one string, and a
 * boundary that only reads declared arguments let both through.
 *
 * This reads the paths a shell line touches: a table of the commands whose
 * positional arguments are paths, with an extractor for each command, the kind
 * of access each makes (read, write or create), and the output redirections of
 * the line. It is a
 * reading of the text, not a model of the shell:
 *
 * - a word that expands at runtime (`$VAR`, `$(...)`) has no path to read;
 *   it is reported with `unresolved` so the caller decides what an unreadable
 *   write target is worth;
 * - a `cd` earlier in the line moves every relative path after it, which the
 *   reading does not follow, so the caller is told one happened;
 * - a command that is not in the table contributes nothing.
 *
 * Nothing here touches the file system. The caller resolves the paths
 * against the turn's roots and decides what is outside them or protected.
 */

import { unwrapReexecChain } from './reexec-wrapper.js'
import {
	type ShellDialect,
	type ShellRedirection,
	type ShellWord,
	basename,
	lexShellCommandLine,
} from './shell-lexer.js'

/** One program invocation found in a line, wrappers unwrapped. */
export interface ShellInvocation {
	/** The program's base name (`/bin/rm` reads as `rm`). */
	readonly program: string
	/** Its arguments, as the shell passes them. */
	readonly args: readonly ShellWord[]
	/** The redirections written on this command itself, when the lexer attached them. */
	readonly redirections?: readonly ShellRedirection[]
}

/** What the lexer found, in the shape this module and the removal check share. */
export interface ShellReading {
	readonly invocations: readonly ShellInvocation[]
	readonly redirections: readonly ShellRedirection[]
	/** False when the line does not parse to the end. */
	readonly complete: boolean
}

const EXEC_FLAGS = new Set(['-exec', '-execdir', '-ok', '-okdir'])

function invocationOf(
	words: readonly ShellWord[],
	redirections?: readonly ShellRedirection[],
): ShellInvocation | undefined {
	if (words.length === 0) return undefined
	const step = unwrapReexecChain(words)
	if (!('rest' in step)) return undefined
	const [head, ...args] = step.rest
	if (head === undefined || head.expands) return undefined
	return {
		program: basename(head.value),
		args,
		...(redirections !== undefined ? { redirections } : {}),
	}
}

/** Every program a line runs, and every redirection it carries. */
export function readShellLine(line: string, dialect: ShellDialect): ShellReading {
	const lexed = lexShellCommandLine(line, { dialect })
	const invocations: ShellInvocation[] = []
	for (const command of lexed.commands) {
		const own = invocationOf(command.words.slice(command.assignments), command.redirections)
		if (own === undefined) continue
		invocations.push(own)
		if (own.program !== 'find') continue
		// `find … -exec CMD … ;` runs CMD on each match; its arguments up to the
		// terminator are CMD's.
		for (let i = 0; i < own.args.length; i += 1) {
			const flag = own.args[i] as ShellWord
			if (flag.expands || !EXEC_FLAGS.has(flag.value)) continue
			const clause: ShellWord[] = []
			for (let j = i + 1; j < own.args.length; j += 1) {
				const word = own.args[j] as ShellWord
				if (!word.expands && (word.value === ';' || word.value === '+')) break
				clause.push(word)
			}
			const nested = invocationOf(clause)
			if (nested !== undefined) invocations.push(nested)
		}
	}
	return {
		invocations,
		redirections: lexed.redirections,
		complete: lexed.complete,
	}
}

/** The kind of access a command makes to a path argument. */
export type PathAccess = 'read' | 'write'

/** A path a line names, as written. */
export interface ShellPathUse {
	/** The path with quotes removed; `~` and `$HOME` are left for the caller. */
	readonly path: string
	readonly access: PathAccess
	/** Which program or redirection named it. */
	readonly via: string
	/** True when the word is decided at runtime and `path` is not what it will be. */
	readonly unresolved: boolean
	/**
	 * Where a relative `path` starts from, when an earlier `cd` in the line moved
	 * the shell. Absent: the directory the line began in. Only a `cd` to one
	 * literal relative directory is followed; anything else is `unknown`.
	 */
	readonly directory?: ShellDirectory
	/**
	 * True for a path the reading derived rather than read: the file a copy or
	 * move into a directory would create there, which the line names only by its
	 * directory. The caller checks it the same way as any other write, but
	 * without treating its absence as proof that nothing was written at that
	 * name, because the reading never looked at the disk.
	 */
	readonly candidate?: true
}

/** Where a `cd` earlier in the line left the shell, relative to where the line began. */
export type ShellDirectory =
	| { readonly relative: string }
	/** A `cd` to a runtime-decided, absolute, `~` or `-` target, or a `pushd`/`popd`/`chdir`. */
	| { readonly unknown: true }

export interface ShellPathAccess {
	readonly uses: readonly ShellPathUse[]
	/** A `cd`, `pushd`, `popd` or `chdir` runs somewhere in the line. */
	readonly changesDirectory: boolean
}

/** Devices a command may name without it being a file. */
const HARMLESS_TARGETS = new Set([
	'/dev/null',
	'/dev/stdin',
	'/dev/stdout',
	'/dev/stderr',
	'/dev/tty',
])

function isHarmlessTarget(path: string): boolean {
	return (
		HARMLESS_TARGETS.has(path) ||
		/^\/dev\/fd\/\d+$/.test(path) ||
		/^\/proc\/self\/fd\/[0-2]$/.test(path)
	)
}

/** Whether a word's value still holds an expansion the shell will perform. */
export function expandsAtRuntime(word: ShellWord): boolean {
	return word.expands && (/[$`]/.test(word.value) || word.substitutes)
}

type Args = readonly ShellWord[]

/** Arguments that are not flags: everything after `--`, and everything from the first operand on. */
function operands(args: Args): ShellWord[] {
	const out: ShellWord[] = []
	let afterDashes = false
	let started = false
	for (const arg of args) {
		if (afterDashes || started) out.push(arg)
		else if (arg.value === '--') afterDashes = true
		else if (arg.value === '-' || !arg.value.startsWith('-')) {
			out.push(arg)
			started = true
		}
	}
	return out
}

/** `value` as a word that keeps whether `from` will still be expanded by the shell. */
function derived(from: ShellWord, value: string): ShellWord {
	return { ...from, text: value, value }
}

/** An operand of `cp` or `mv`, and whether it is the destination. */
interface CopyOperand {
	readonly word: ShellWord
	readonly destination: boolean
}

/**
 * Operands of `cp` and `mv`, each marked with whether it is the destination.
 * GNU lets a flag follow an operand, and the destination can be a flag's value:
 * `--target-directory=D`, `--target-directory D`, `-tD`, `-t D`, also inside a
 * cluster (`-at D`, `-rtD`). Reading the operands alone would miss the attached
 * and the trailing forms. A target directory makes every other operand a
 * source; without one the last operand is the destination. The callers differ
 * on what a source costs: `mv` removes it, `cp` only reads it.
 */
function copyOperands(args: Args): CopyOperand[] {
	return readCopyArguments(args).operands
}

/** True when `name` is a spelling GNU accepts for `full`: `minimum` or more of its leading characters. */
function isLongOption(name: string, full: string, minimum: number): boolean {
	return name.length >= minimum && full.startsWith(name)
}

/**
 * The operands of `cp`, `mv` or `install`, and whether the flags make the
 * "copy" a link to its source (`cp -l`, `--link`, `-s`, `--symbolic-link`,
 * alone or in a cluster such as `-al`, `-rs`): a later edit through the link
 * changes the source. GNU takes any unique prefix of a long option, so the
 * prefixes below are the shortest that no other option of `cp`, `mv` or
 * `install` shares: `--t` for `--target-directory`, `--su` for `--suffix`,
 * `--l` for `--link`, `--sy` for `--symbolic-link`. `--reflink` is a copy.
 *
 * `targetDirectory` is the value of `-t`/`--target-directory` when the line
 * gave one: that word is a directory by definition, which the destination
 * operand alone does not say. `--parents` keeps each source's own path under
 * that directory, and `-T`/`--no-target-directory` says the destination is the
 * file itself, so neither derives a name inside a directory.
 */
function readCopyArguments(args: Args): {
	operands: CopyOperand[]
	links: boolean
	targetDirectory?: ShellWord
	parents: boolean
	noTargetDirectory: boolean
} {
	const out: CopyOperand[] = []
	let links = false
	let target: ShellWord | undefined
	let parents = false
	let noTargetDirectory = false
	let afterDashes = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (afterDashes || text === '-' || !text.startsWith('-')) {
			out.push({ word: arg, destination: false })
			continue
		}
		if (text === '--') {
			afterDashes = true
			continue
		}
		if (text.startsWith('--')) {
			const eq = text.indexOf('=')
			const name = eq >= 0 ? text.slice(0, eq) : text
			if (isLongOption(name, '--target-directory', 3)) {
				if (eq >= 0) target = derived(arg, text.slice(eq + 1))
				else if (args[i + 1] !== undefined) {
					target = args[i + 1] as ShellWord
					i += 1
				}
			} else if (isLongOption(name, '--suffix', 4) && eq < 0) i += 1
			else if (isLongOption(name, '--link', 3) || isLongOption(name, '--symbolic-link', 4))
				links = true
			else if (isLongOption(name, '--parents', 4) && eq < 0) parents = true
			else if (isLongOption(name, '--no-target-directory', 6) && eq < 0) noTargetDirectory = true
			continue
		}
		for (let j = 1; j < text.length; j += 1) {
			const letter = text[j] as string
			if (letter === 'l' || letter === 's') links = true
			if (letter === 'T') noTargetDirectory = true
			if (letter !== 't' && letter !== 'S') continue
			const rest = text.slice(j + 1)
			if (letter === 't') {
				if (rest !== '') target = derived(arg, rest)
				else if (args[i + 1] !== undefined) {
					target = args[i + 1] as ShellWord
					i += 1
				}
			} else if (rest === '') i += 1
			break
		}
	}
	if (target !== undefined) {
		out.push({ word: target, destination: true })
		return { operands: out, links, targetDirectory: target, parents, noTargetDirectory }
	}
	const last = out[out.length - 1]
	if (last !== undefined) out[out.length - 1] = { word: last.word, destination: true }
	return { operands: out, links, parents, noTargetDirectory }
}

/**
 * Whether a word's spelling alone says it is a directory, with no look at the
 * disk: a trailing slash, or a final `.`/`..` segment.
 *
 * Only `/` separates, because only POSIX shell text reaches this: the reader
 * reads `bash` or `sh`, where a backslash is an ordinary character of a name,
 * so `dir\` is a file called `dir\` and not a directory. The `cmd` dialect
 * names no operands here.
 */
function spelledAsDirectory(value: string): boolean {
	if (value.endsWith('/')) return true
	return /(?:^|\/)\.\.?$/.test(value)
}

/** `value` without its trailing slashes: a word ending in `/` names the directory before it. */
function withoutTrailingSlashes(value: string): string {
	let end = value.length
	while (end > 0 && value[end - 1] === '/') end -= 1
	return value.slice(0, end)
}

/**
 * The files a copy or move into a directory would create there: the target
 * directory joined to each source's base name.
 *
 * Whether the destination is a directory cannot be read from one source and a
 * destination alone — `cp a b` may put a file at `b` or copy `a` into a
 * directory `b` — so only the spellings that say it on their own are followed:
 * the value of `-t`/`--target-directory`, which is a directory by definition, a
 * destination with `--parents`, which GNU also requires to be a directory, a
 * destination written with a trailing slash or a final `.`/`..`, and a bare
 * destination operand with more than one source, which GNU accepts only as a
 * directory. Each file is
 * derived, not read: the caller gets it as a candidate and checks the name
 * without treating its absence as proof. A source whose name is decided at run
 * time names no file, so it contributes none.
 *
 * `cp -T`/`--no-target-directory` says the destination is the file itself, so
 * nothing is derived. `--parents` keeps the source's own path under the
 * directory (`cp --parents a/b c/` writes `c/a/b`), so a `..` segment, whose
 * landing place the word alone does not say, derives nothing.
 *
 * The names are POSIX: only `/` separates, and a backslash is an ordinary
 * character of one, so a trailing backslash neither says "directory" nor is
 * dropped from a name.
 */
function copyDestinationFiles(
	operands: readonly CopyOperand[],
	targetDirectory: ShellWord | undefined,
	parents: boolean,
	noTargetDirectory: boolean,
): ShellWord[] {
	const destination = operands.find((operand) => operand.destination)?.word
	const directory = targetDirectory ?? destination
	if (directory === undefined || noTargetDirectory) return []
	// GNU refuses to copy several sources anywhere but a directory, so a bare
	// destination operand beside more than one source names one too.
	const sources = operands.reduce((n, operand) => (operand.destination ? n : n + 1), 0)
	const saysDirectory =
		parents || targetDirectory !== undefined || sources > 1 || spelledAsDirectory(directory.value)
	if (!saysDirectory) return []
	// A trailing `/` or `/.` is how a word says "directory" and nothing else;
	// `..` is a segment of its own and stays.
	const trimmed = withoutTrailingSlashes(directory.value)
	const base = trimmed.endsWith('/.') ? trimmed.slice(0, -2) : trimmed
	const out: ShellWord[] = []
	for (const operand of operands) {
		if (operand.destination) continue
		const source = operand.word
		if (source.value === '' || expandsAtRuntime(source)) continue
		const name = parents
			? parentedName(source.value)
			: basename(withoutTrailingSlashes(source.value))
		if (name === undefined || name === '' || name === '.' || name === '..') continue
		out.push(derived(directory, `${base}/${name}`))
	}
	return out
}

/**
 * The name `cp --parents` gives a source under the destination directory: the
 * source's own path with trailing slashes removed and a leading `/` or `./`
 * dropped, so `cp --parents a/b dest/` writes `dest/a/b`. A `..` segment is
 * not followed, because where it lands cannot be read from the word alone.
 */
function parentedName(value: string): string | undefined {
	let name = withoutTrailingSlashes(value)
	while (name.startsWith('/')) name = name.slice(1)
	while (name.startsWith('./')) name = name.slice(2)
	if (name === '' || name.split('/').includes('..')) return undefined
	return name
}

/**
 * The files `touch` reads: `--reference=F`, `--reference F`, `-rF`, `-r F`
 * (also in a cluster). They are not written, but a path outside the roots is
 * the same question whichever way it is opened.
 */
function touchReferences(args: Args): ShellWord[] {
	const out: ShellWord[] = []
	let afterDashes = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (afterDashes || text === '-' || !text.startsWith('-')) continue
		if (text === '--') {
			afterDashes = true
			continue
		}
		if (text.startsWith('--')) {
			const eq = text.indexOf('=')
			const name = eq >= 0 ? text.slice(0, eq) : text
			if (name === '--reference') {
				if (eq >= 0) out.push(derived(arg, text.slice(eq + 1)))
				else if (args[i + 1] !== undefined) {
					out.push(args[i + 1] as ShellWord)
					i += 1
				}
			}
			continue
		}
		for (let j = 1; j < text.length; j += 1) {
			const letter = text[j] as string
			if (letter !== 'r' && letter !== 'd' && letter !== 't') continue
			const rest = text.slice(j + 1)
			if (letter === 'r') {
				if (rest !== '') out.push(derived(arg, rest))
				else if (args[i + 1] !== undefined) {
					out.push(args[i + 1] as ShellWord)
					i += 1
				}
			} else if (rest === '') i += 1
			break
		}
	}
	return out
}

interface FlagTable {
	readonly booleanShort: string
	readonly valuedShort: string
	readonly attachedShort?: string
	readonly booleanLong: ReadonlySet<string>
	readonly attachedLong?: ReadonlySet<string>
	readonly valuedLong: ReadonlySet<string>
}

/** Operands of a command whose flags are known: an unknown flag stops flag parsing. */
function operandsByTable(table: FlagTable): (args: Args) => ShellWord[] {
	const kind = (flag: string): 'boolean' | 'valued' | 'attached' | 'unknown' => {
		if (flag.startsWith('--')) {
			if (flag.includes('=')) return 'attached'
			if (table.booleanLong.has(flag)) return 'boolean'
			if (table.attachedLong?.has(flag)) return 'attached'
			return table.valuedLong.has(flag) ? 'valued' : 'unknown'
		}
		if (/^-\d+$/.test(flag)) return 'attached'
		for (let i = 1; i < flag.length; i += 1) {
			const letter = flag[i] as string
			if (table.booleanShort.includes(letter)) continue
			if (table.attachedShort?.includes(letter)) return 'attached'
			if (!table.valuedShort.includes(letter)) return 'unknown'
			return i === flag.length - 1 ? 'valued' : 'attached'
		}
		return 'boolean'
	}
	return (args) => {
		const out: ShellWord[] = []
		let afterDashes = false
		let started = false
		let parsing = true
		for (let i = 0; i < args.length; i += 1) {
			const arg = args[i] as ShellWord
			if (afterDashes || started) out.push(arg)
			else if (arg.value === '--') afterDashes = true
			else if (arg.value !== '-' && arg.value.startsWith('-')) {
				if (!parsing) continue
				const k = kind(arg.value)
				if (k === 'valued') i += 1
				else if (k === 'unknown') parsing = false
			} else {
				out.push(arg)
				started = true
			}
		}
		return out
	}
}

const set = (...names: string[]): ReadonlySet<string> => new Set(names)

/** Operands of `grep`-family and `rg`: the first operand is the pattern unless `-e`/`-f` gave one. */
function patternThenFiles(
	valued: ReadonlySet<string>,
	fallback: string[] = [],
): (args: Args) => ShellWord[] {
	const patternFlags = ['-e', '--regexp', '-f', '--file']
	const fileFlags = ['-f', '--file']
	const attachedValue = (flag: string, names: readonly string[]): string | undefined => {
		if (!flag.startsWith('-')) return undefined
		const eq = flag.indexOf('=')
		if (eq >= 0) return names.includes(flag.slice(0, eq)) ? flag.slice(eq + 1) : undefined
		for (const name of names) {
			if (name.length === 2 && name[0] === '-' && flag.startsWith(name) && flag !== name) {
				return flag.slice(2)
			}
		}
		return undefined
	}
	return (args) => {
		const out: ShellWord[] = []
		let patternGiven = false
		let afterDashes = false
		let started = false
		const take = (value: string | undefined): void => {
			if (value) out.push(word(value))
		}
		for (let i = 0; i < args.length; i += 1) {
			const arg = args[i] as ShellWord
			const text = arg.value
			if (!afterDashes && !started && text === '--') {
				afterDashes = true
				continue
			}
			if (!afterDashes && !started && text !== '-' && text.startsWith('-')) {
				const eq = text.indexOf('=')
				const name = eq >= 0 ? text.slice(0, eq) : text
				if (patternFlags.includes(name)) {
					patternGiven = true
					if (name === '-f' || name === '--file') {
						take(eq >= 0 ? text.slice(eq + 1) : args[i + 1]?.value)
					}
				}
				if (/^-[a-zA-Z]*f$/.test(name) && name !== '-f' && eq < 0 && args[i + 1] !== undefined) {
					patternGiven = true
					take(args[i + 1]?.value)
					i += 1
					continue
				}
				if (['--exclude-from', '--include-from', '--ignore-file'].includes(name)) {
					take(eq >= 0 ? text.slice(eq + 1) : args[i + 1]?.value)
					if (eq < 0) i += 1
					continue
				}
				if (eq < 0) {
					const attachedFile = attachedValue(text, fileFlags)
					if (attachedFile !== undefined) {
						patternGiven = true
						take(attachedFile)
						continue
					}
					if (text.length > 2 && text.startsWith('-e')) {
						patternGiven = true
						continue
					}
				}
				if (valued.has(name) && eq < 0) i += 1
				continue
			}
			if (started && !afterDashes) {
				const attachedFile = attachedValue(text, fileFlags)
				if (attachedFile !== undefined) take(attachedFile)
			}
			started = true
			if (!patternGiven) {
				patternGiven = true
				continue
			}
			out.push(arg)
		}
		return out.length > 0 ? out : fallback.map(word)
	}
}

/** A synthetic word for a path the extractor derived rather than read. */
function word(value: string): ShellWord {
	return {
		text: value,
		value,
		expands: false,
		quoted: false,
		substitutes: false,
	}
}

const grepOperands = (args: Args): ShellWord[] => {
	const found = patternThenFiles(
		set(
			'-e',
			'--regexp',
			'-f',
			'--file',
			'--exclude',
			'--include',
			'--exclude-dir',
			'--include-dir',
			'-m',
			'--max-count',
			'-A',
			'--after-context',
			'-B',
			'--before-context',
			'-C',
			'--context',
		),
	)(args)
	if (found.length === 0 && args.some((a) => ['-r', '-R', '--recursive'].includes(a.value))) {
		return [word('.')]
	}
	return found
}

const rgOperands = patternThenFiles(
	set(
		'-e',
		'--regexp',
		'-f',
		'--file',
		'-t',
		'--type',
		'-T',
		'--type-not',
		'-g',
		'--glob',
		'-m',
		'--max-count',
		'--max-depth',
		'-r',
		'--replace',
		'-A',
		'--after-context',
		'-B',
		'--before-context',
		'-C',
		'--context',
	),
	['.'],
)

function awkOperands(args: Args): ShellWord[] {
	const valued = set('-F', '--field-separator', '-v', '--assign', '-e', '--source')
	const files = ['-f', '--file', '-E', '--exec']
	const out: ShellWord[] = []
	let afterDashes = false
	let started = false
	let programGiven = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (!afterDashes && !started && text === '--') {
			afterDashes = true
			continue
		}
		if (!afterDashes && !started && text !== '-' && text.startsWith('-')) {
			const eq = text.indexOf('=')
			const name = eq >= 0 ? text.slice(0, eq) : text
			if (valued.has(name)) {
				if (name === '-e' || name === '--source') programGiven = true
				if (eq < 0) i += 1
				continue
			}
			if (files.includes(name)) {
				programGiven = true
				if (eq >= 0) out.push(word(text.slice(eq + 1)))
				else if (args[i + 1] !== undefined) {
					out.push(args[i + 1] as ShellWord)
					i += 1
				}
				continue
			}
			continue
		}
		started = true
		if (!programGiven) {
			programGiven = true
			continue
		}
		out.push(arg)
	}
	return out
}

function sedOperands(args: Args): ShellWord[] {
	const out: ShellWord[] = []
	let skipNext = false
	let scriptGiven = false
	let afterDashes = false
	let started = false
	for (let i = 0; i < args.length; i += 1) {
		if (skipNext) {
			skipNext = false
			continue
		}
		const arg = args[i] as ShellWord
		const text = arg.value
		if (!afterDashes && !started && text === '--') {
			afterDashes = true
			continue
		}
		if (!afterDashes && !started && text !== '-' && text.startsWith('-')) {
			if (text === '-f' || text === '--file') {
				const next = args[i + 1]
				if (next !== undefined) out.push(next)
				skipNext = true
				scriptGiven = true
			} else if (text === '-e' || text === '--expression') {
				skipNext = true
				scriptGiven = true
			} else if (!text.startsWith('--') && (text.includes('e') || text.includes('f'))) {
				scriptGiven = true
			}
			continue
		}
		started = true
		if (!scriptGiven) {
			scriptGiven = true
			continue
		}
		out.push(arg)
	}
	return out
}

function findOperands(args: Args): ShellWord[] {
	const out: ShellWord[] = []
	const takesPath = new Set([
		'-newer',
		'-anewer',
		'-cnewer',
		'-mnewer',
		'-samefile',
		'-path',
		'-wholename',
		'-ilname',
		'-lname',
		'-ipath',
		'-iwholename',
	])
	let expressionStarted = false
	let afterDashes = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		if (!arg.value) continue
		if (afterDashes) {
			out.push(arg)
			continue
		}
		if (arg.value === '--') {
			afterDashes = true
			continue
		}
		if (arg.value.startsWith('-')) {
			if (['-H', '-L', '-P'].includes(arg.value)) continue
			expressionStarted = true
			if (takesPath.has(arg.value) || /^-newer[acmBt][acmtB]$/.test(arg.value)) {
				const next = args[i + 1]
				if (next?.value) {
					out.push(next)
					i += 1
				}
			}
			continue
		}
		if (!expressionStarted) out.push(arg)
	}
	return out.length > 0 ? out : [word('.')]
}

function gitOperands(args: Args): ShellWord[] {
	const valuedGlobals = new Set([
		'-C',
		'-c',
		'--git-dir',
		'--work-tree',
		'--namespace',
		'--super-prefix',
		'--config-env',
		'--attr-source',
		'--shallow-file',
	])
	let index = 0
	let base = ''
	const join = (value: string): string =>
		base === '' ? value : `${base.replace(/\/+$/, '')}/${value}`
	const absolute = (value: string): boolean => value.startsWith('/') || value.startsWith('~')
	const setBase = (value: string): void => {
		base = absolute(value) ? value : join(value)
	}
	while (index < args.length && (args[index] as ShellWord).value.startsWith('-')) {
		const flag = (args[index] as ShellWord).value
		index += 1
		if (valuedGlobals.has(flag) && index < args.length) {
			const value = (args[index] as ShellWord).value
			if (flag === '-C' || flag === '--work-tree') setBase(value)
			index += 1
		} else if (flag.startsWith('--work-tree=')) {
			setBase(flag.slice('--work-tree='.length))
		}
	}
	const sub = args[index]?.value
	const rest = args.slice(index + 1)
	const place = (value: string): string => (base === '' || absolute(value) ? value : join(value))
	if (sub === 'grep') {
		const files = patternThenFiles(
			set(
				'-e',
				'--regexp',
				'-f',
				'--file',
				'-A',
				'--after-context',
				'-B',
				'--before-context',
				'-C',
				'--context',
				'-m',
				'--max-count',
				'--max-depth',
				'--threads',
			),
		)(rest)
		return files.length > 0
			? files.map((f) => word(place(f.value)))
			: [word(base === '' ? '.' : base)]
	}
	if (sub !== 'diff') return []
	const out: ShellWord[] = []
	let afterDashes = false
	for (const arg of rest) {
		if (!afterDashes && arg.value === '--') afterDashes = true
		else if (afterDashes || arg.value === '-' || !arg.value.startsWith('-')) {
			const path = place(arg.value)
			if (!isHarmlessTarget(path)) out.push(word(path))
		}
	}
	return out
}

function manOperands(args: Args): ShellWord[] {
	const local = args.some(
		(a) => a.value === '--local-file' || (/^-[^-]/.test(a.value) && a.value.includes('l')),
	)
	const out: ShellWord[] = []
	args.forEach((arg, i) => {
		const previous = args[i - 1]?.value
		if (i > 0 && (previous === '-C' || previous === '--config-file')) {
			out.push(arg)
			return
		}
		const text = arg.value
		const found: string[] = []
		if (!text.startsWith('-')) found.push(text)
		else {
			if (text.includes('=')) found.push(text.slice(text.indexOf('=') + 1))
			if (text.length > 2 && !text.startsWith('--')) found.push(text.slice(2))
			const cut = text.search(/[\\/~]/)
			if (cut > 0) found.push(text.slice(cut))
		}
		for (const value of new Set(found)) {
			if (
				value !== '' &&
				(local || /[\\/]/.test(value) || value.startsWith('~') || value.startsWith('.'))
			) {
				out.push(word(value))
			}
		}
	})
	return out
}

function jqOperands(args: Args): ShellWord[] {
	const valued = set(
		'-e',
		'--expression',
		'--arg',
		'--argjson',
		'--args',
		'--jsonargs',
		'-L',
		'--library-path',
		'--indent',
		'--tab',
	)
	const out: ShellWord[] = []
	let afterDashes = false
	let filterGiven = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (!afterDashes && text === '--') {
			afterDashes = true
			continue
		}
		if (!afterDashes && text.startsWith('-')) {
			const eq = text.indexOf('=')
			const name = eq >= 0 ? text.slice(0, eq) : text
			if (name === '-e' || name === '--expression') filterGiven = true
			if (name === '-f' || name === '--from-file') {
				filterGiven = true
				if (eq >= 0) out.push(word(text.slice(eq + 1)))
				else if (args[i + 1] !== undefined) {
					out.push(args[i + 1] as ShellWord)
					i += 1
				}
				continue
			}
			if (name === '--slurpfile' || name === '--rawfile') {
				const file = args[i + 2]
				if (file !== undefined) out.push(file)
				i += 2
				continue
			}
			if (valued.has(name) && eq < 0) i += 1
			continue
		}
		if (!filterGiven) {
			filterGiven = true
			continue
		}
		out.push(arg)
	}
	return out
}

const trOperands = (args: Args): ShellWord[] => {
	const deleting = args.some(
		(a) =>
			a.value === '-d' ||
			a.value === '--delete' ||
			(a.value.startsWith('-') && a.value.includes('d')),
	)
	return operands(args).slice(deleting ? 1 : 2)
}

const teeOperands = (args: Args): ShellWord[] =>
	operands(args).filter((a) => !isHarmlessTarget(a.value))

const cdOperands = (args: Args): ShellWord[] => {
	const found = operands(args)
	if (found.length === 0) return args[args.length - 1]?.value === '-' ? [word('-')] : [word('~')]
	return [found[0] as ShellWord]
}

const lsOperands = (args: Args): ShellWord[] => {
	const found = operands(args)
	return found.length > 0 ? found : [word('.')]
}

const table = (
	booleanShort: string,
	valuedShort: string,
	booleanLong: ReadonlySet<string>,
	valuedLong: ReadonlySet<string>,
	attachedShort?: string,
	attachedLong?: ReadonlySet<string>,
): FlagTable => ({
	booleanShort,
	valuedShort,
	booleanLong,
	valuedLong,
	attachedShort,
	attachedLong,
})

const EXTRACTORS: Readonly<Record<string, (args: Args) => ShellWord[]>> = {
	cd: cdOperands,
	ls: lsOperands,
	find: findOperands,
	mkdir: operands,
	touch: touchOperands,
	rm: operands,
	rmdir: operands,
	cat: operands,
	head: operands,
	tail: operands,
	sort: operands,
	uniq: operands,
	wc: operands,
	cut: operandsByTable(
		table(
			'nswz',
			'bcdf',
			set('--complement', '--only-delimited', '--zero-terminated'),
			set('--bytes', '--characters', '--delimiter', '--fields', '--output-delimiter'),
		),
	),
	paste: operandsByTable(
		table('sz', 'd', set('--serial', '--zero-terminated'), set('--delimiters')),
	),
	column: operandsByTable(
		table(
			'txdemLJhV',
			'cosNOClEHRTWrip',
			set(
				'--table',
				'--fillrows',
				'--table-noheadings',
				'--table-header-repeat',
				'--table-maxout',
				'--keep-empty-lines',
				'--json',
			),
			set(
				'--separator',
				'--output-separator',
				'--output-width',
				'--table-name',
				'--table-order',
				'--table-column',
				'--table-columns',
				'--table-columns-limit',
				'--table-noextreme',
				'--table-hide',
				'--table-right',
				'--table-truncate',
				'--table-wrap',
				'--tree',
				'--tree-id',
				'--tree-parent',
			),
		),
	),
	file: operands,
	stat: operands,
	diff: operands,
	awk: awkOperands,
	gawk: awkOperands,
	mawk: awkOperands,
	nawk: awkOperands,
	strings: operands,
	hexdump: operands,
	od: operands,
	base64: operands,
	nl: operands,
	sha256sum: operands,
	sha1sum: operands,
	md5sum: operands,
	tee: teeOperands,
	tr: trOperands,
	grep: grepOperands,
	egrep: grepOperands,
	fgrep: grepOperands,
	tac: operandsByTable(table('br', 's', set('--before', '--regex'), set('--separator'))),
	rev: operands,
	fold: operandsByTable(table('bs', 'w', set('--bytes', '--spaces'), set('--width'))),
	expand: operandsByTable(table('i', 't', set('--initial'), set('--tabs'))),
	unexpand: operandsByTable(table('af', 't', set('--all', '--first-only'), set('--tabs'))),
	fmt: operandsByTable(
		table(
			'csumn',
			'wgdl',
			set('--crown-margin', '--split-only', '--tagged-paragraph', '--uniform-spacing'),
			set('--width', '--goal', '--prefix'),
		),
	),
	comm: operandsByTable(
		table(
			'123iz',
			'',
			set('--check-order', '--nocheck-order', '--total', '--zero-terminated'),
			set('--output-delimiter'),
		),
	),
	cmp: operandsByTable(
		table(
			'blsvxzh',
			'',
			set('--print-bytes', '--verbose', '--quiet', '--silent'),
			set('--ignore-initial', '--bytes'),
		),
	),
	pr: operandsByTable(
		table(
			'acdFfJmprtTv',
			'hlwWoND',
			set(
				'--across',
				'--show-control-chars',
				'--double-space',
				'--form-feed',
				'--join-lines',
				'--merge',
				'--no-file-warnings',
				'--omit-header',
				'--omit-pagination',
				'--show-nonprinting',
			),
			set(
				'--header',
				'--length',
				'--width',
				'--page-width',
				'--indent',
				'--first-line-number',
				'--date-format',
				'--columns',
			),
			'einsS',
			set('--expand-tabs', '--output-tabs', '--number-lines', '--separator', '--sep-string'),
		),
	),
	numfmt: operandsByTable(
		table(
			'z',
			'd',
			set('--grouping', '--zero-terminated', '--debug'),
			set(
				'--from',
				'--to',
				'--from-unit',
				'--to-unit',
				'--format',
				'--padding',
				'--delimiter',
				'--field',
				'--round',
				'--suffix',
				'--invalid',
			),
			undefined,
			set('--header'),
		),
	),
	tsort: operands,
	man: manOperands,
	rg: rgOperands,
	sed: sedOperands,
	jq: jqOperands,
	git: gitOperands,
}

/**
 * Operands of `touch`: the files it changes, with the values of `-d`, `-t` and
 * `-r`/`--reference` taken out (they are a date, a stamp and a file that is read).
 */
function touchOperands(args: Args): ShellWord[] {
	const out: ShellWord[] = []
	let afterDashes = false
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (afterDashes || text === '-' || !text.startsWith('-')) {
			out.push(arg)
			continue
		}
		if (text === '--') {
			afterDashes = true
			continue
		}
		if (text.startsWith('--')) {
			if (/^--(?:reference|date|time)$/.test(text)) i += 1
			continue
		}
		for (let j = 1; j < text.length; j += 1) {
			if ('rdt'.includes(text[j] as string)) {
				if (j === text.length - 1) i += 1
				break
			}
		}
	}
	return out
}

/** The value of a flag that may be attached (`-oX`, `--output=X`) or separate (`-o X`). */
function flagValues(args: Args, short: string, long: readonly string[]): ShellWord[] {
	const out: ShellWord[] = []
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (text === '--') break
		if (text.startsWith('--')) {
			const eq = text.indexOf('=')
			const name = eq >= 0 ? text.slice(0, eq) : text
			if (!long.includes(name)) continue
			if (eq >= 0) out.push(derived(arg, text.slice(eq + 1)))
			else if (args[i + 1] !== undefined) out.push(args[i + 1] as ShellWord)
			continue
		}
		if (text.startsWith('-') && text.length > 1 && short !== '') {
			const at = text.indexOf(short, 1)
			if (at < 0) continue
			const rest = text.slice(at + 1)
			if (rest !== '') out.push(derived(arg, rest))
			else if (args[i + 1] !== undefined) out.push(args[i + 1] as ShellWord)
		}
	}
	return out
}

/** Whether any short flag cluster holds one of `letters` (`-xf`, `-x`). */
function hasShort(args: Args, letters: string): boolean {
	return args.some(
		(a) =>
			!a.value.startsWith('--') &&
			a.value.startsWith('-') &&
			[...letters].some((l) => a.value.slice(1).includes(l)),
	)
}

/**
 * Positional arguments once the value of every option that takes one is
 * skipped. `valuedLong` are `--name VALUE` options (`--name=VALUE` is one
 * word and never needs skipping); `valuedShort` letters take the rest of the
 * cluster or, when last, the next word. An option not named here is a switch.
 */
function operandsSkippingValues(
	args: Args,
	valuedLong: ReadonlySet<string>,
	valuedShort: string,
): ShellWord[] {
	const out: ShellWord[] = []
	for (let i = 0; i < args.length; i += 1) {
		const arg = args[i] as ShellWord
		const text = arg.value
		if (text === '--') {
			out.push(...args.slice(i + 1))
			break
		}
		if (text === '-' || !text.startsWith('-')) {
			out.push(arg)
		} else if (text.startsWith('--')) {
			if (!text.includes('=') && valuedLong.has(text)) i += 1
		} else {
			for (let j = 1; j < text.length; j += 1) {
				if (valuedShort.includes(text[j] as string)) {
					if (j === text.length - 1) i += 1
					break
				}
			}
		}
	}
	return out
}

const GIT_CLONE_VALUED = set(
	'--depth',
	'--branch',
	'--origin',
	'--config',
	'--template',
	'--reference',
	'--reference-if-able',
	'--separate-git-dir',
	'--jobs',
	'--filter',
	'--upload-pack',
	'--server-option',
	'--shallow-since',
	'--shallow-exclude',
	'--bundle-uri',
	'--ref-format',
	'--object-format',
	'--revision',
)
const GIT_INIT_VALUED = set(
	'--template',
	'--initial-branch',
	'--object-format',
	'--separate-git-dir',
	'--ref-format',
)
const RSYNC_VALUED = set(
	'--exclude',
	'--include',
	'--filter',
	'--exclude-from',
	'--include-from',
	'--rsh',
	'--rsync-path',
	'--log-file',
	'--backup-dir',
	'--partial-dir',
	'--temp-dir',
	'--files-from',
	'--port',
	'--bwlimit',
	'--max-size',
	'--min-size',
	'--timeout',
	'--compare-dest',
	'--copy-dest',
	'--link-dest',
	'--suffix',
	'--chmod',
	'--chown',
	'--usermap',
	'--groupmap',
	'--block-size',
	'--compress-level',
	'--skip-compress',
	'--address',
	'--sockopts',
	'--out-format',
	'--info',
	'--debug',
	'--read-batch',
	'--write-batch',
	'--only-write-batch',
	'--password-file',
	'--protocol',
	'--iconv',
	'--max-delete',
	'--modify-window',
	'--checksum-seed',
	'--stop-after',
	'--stop-at',
	'--early-input',
	'--outbuf',
)

/**
 * The places a program writes through an output flag or a destination operand,
 * for the programs that download, copy or unpack. None of them is in the
 * reading table, and each can plant a file at a path the line names. One that
 * downloads or unpacks into the current directory when it is given no
 * destination reports `.`.
 */
function outputTargets(program: string, args: Args): ShellWord[] {
	const dot = word('.')
	switch (program) {
		case 'curl': {
			const out = flagValues(args, 'o', ['--output'])
			out.push(...flagValues(args, 'D', ['--dump-header']))
			out.push(...flagValues(args, 'c', ['--cookie-jar']))
			out.push(...flagValues(args, '', ['--output-dir', '--trace', '--trace-ascii', '--stderr']))
			if (hasShort(args, 'O') || args.some((a) => a.value === '--remote-name')) out.push(dot)
			return out
		}
		case 'wget': {
			const document = flagValues(args, 'O', ['--output-document'])
			const out = [...document]
			out.push(...flagValues(args, 'P', ['--directory-prefix']))
			out.push(...flagValues(args, 'o', ['--output-file']))
			out.push(...flagValues(args, 'a', ['--append-output']))
			out.push(...flagValues(args, '', ['--save-cookies']))
			if (document.length === 0) out.push(dot)
			return out
		}
		case 'dd':
			return args.filter((a) => a.value.startsWith('of=')).map((a) => derived(a, a.value.slice(3)))
		case 'install':
			return [
				...copyOperands(args).map((operand) => operand.word),
				...(hasShort(args, 'd') ? operands(args) : []),
			]
		case 'rsync': {
			const rest = operandsSkippingValues(args, RSYNC_VALUED, 'eTBMfgp'.replace(/[gp]/g, ''))
			return rest.length > 1 ? [rest[rest.length - 1] as ShellWord] : []
		}
		case 'tar': {
			const out = [...flagValues(args, 'C', ['--directory'])]
			const first = args[0]?.value ?? ''
			const old = !first.startsWith('-') && /^[A-Za-z]+$/.test(first) ? first : ''
			const has = (letter: string): boolean => old.includes(letter) || hasShort(args, letter)
			const extracts = has('x') || args.some((a) => a.value === '--extract' || a.value === '--get')
			const creates = has('c') || args.some((a) => a.value === '--create')
			if (extracts && out.length === 0) out.push(dot)
			const rewrites =
				has('r') ||
				has('u') ||
				has('A') ||
				args.some((a) => /^--(?:append|update|catenate|concatenate|delete)$/.test(a.value))
			if (creates || rewrites) {
				out.push(...flagValues(args, 'f', ['--file']))
				const named = args[1]
				if (old.includes('f') && named !== undefined) out.push(named)
			}
			return out
		}
		case 'unzip': {
			const lists = args.some((a) => {
				if (a.value.startsWith('--') || !a.value.startsWith('-')) return false
				for (const letter of a.value.slice(1)) {
					if ('dxP'.includes(letter)) return false
					if ('lptvZ'.includes(letter)) return true
				}
				return false
			})
			if (lists) return []
			const out = flagValues(args, 'd', [])
			return out.length > 0 ? out : [dot]
		}
		case 'git': {
			const valued = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace'])
			let index = 0
			let base = ''
			const hooked: ShellWord[] = []
			while (index < args.length && (args[index] as ShellWord).value.startsWith('-')) {
				const flag = (args[index] as ShellWord).value
				index += 1
				if (valued.has(flag) && index < args.length) {
					if (flag === '-C') base = (args[index] as ShellWord).value
					if (
						flag === '-c' &&
						/^core\.(?:hookspath|fsmonitor|sshcommand|pager|editor)=/i.test(
							(args[index] as ShellWord).value,
						)
					) {
						hooked.push(word('.git/hooks'))
					}
					index += 1
				}
			}
			const sub = args[index]?.value
			const place = (target: ShellWord | undefined): ShellWord => {
				const value = target?.value ?? '.'
				const placed =
					base === '' || value.startsWith('/') || value.startsWith('~')
						? value
						: `${base.replace(/\/+$/, '')}/${value}`
				return target === undefined ? word(placed) : derived(target, placed)
			}
			const tail = args.slice(index + 1)
			if (sub === 'clone' || sub === 'init') {
				const rest = operandsSkippingValues(
					tail,
					sub === 'clone' ? GIT_CLONE_VALUED : GIT_INIT_VALUED,
					sub === 'clone' ? 'bocju' : 'b',
				)
				// A clone names its destination last; one operand is only the source.
				const target =
					sub === 'clone' ? (rest.length > 1 ? rest[rest.length - 1] : undefined) : rest[0]
				return [...hooked, place(target)]
			}
			if (sub === 'config') {
				const file = flagValues(tail, 'f', ['--file'])
				if (file.length > 0) return [...hooked, ...file.map((f) => place(f))]
				const reads = tail.some((a) =>
					/^(?:--get|--get-all|--get-regexp|--get-urlmatch|--list|-l|--show-origin|--show-scope|--name-only)$/.test(
						a.value,
					),
				)
				const given = operandsSkippingValues(
					tail,
					set('--file', '--blob', '--type', '--default'),
					'f',
				)
				const writes = tail.some((a) =>
					/^(?:--add|--unset|--unset-all|--replace-all|--edit|-e|--rename-section|--remove-section)$/.test(
						a.value,
					),
				)
				const risky =
					/^(?:core|alias|credential|filter|include|includeif|url|protocol|gpg|diff|merge|pager|sequence|uploadpack|receive|http|ssh|safe|submodule)\./i.test(
						given[0]?.value ?? '',
					) ||
					/\.(?:command|cmd|driver|textconv|program|sshcommand|helper|path)$/i.test(
						given[0]?.value ?? '',
					)
				if (!reads && (writes || given.length >= 2) && risky) {
					return [...hooked, place(word('.git/config'))]
				}
				return hooked
			}
			if (sub === 'archive')
				return [...hooked, ...flagValues(tail, 'o', ['--output']).map((f) => place(f))]
			if (sub === 'bundle' && tail[0]?.value === 'create' && tail[1] !== undefined) {
				return [...hooked, place(tail[1])]
			}
			if (sub === 'worktree' && tail[0]?.value === 'add') {
				const dest = operandsSkippingValues(tail.slice(1), set('--reason'), 'bB')[0]
				return [...hooked, ...(dest !== undefined ? [place(dest)] : [])]
			}
			return hooked
		}
		case 'ln': {
			const into = flagValues(args, 't', ['--target-directory'])
			if (into.length > 0) return into
			const rest = operandsSkippingValues(args, set('--suffix'), 'S')
			return rest.length > 0 ? [rest.length > 1 ? (rest[rest.length - 1] as ShellWord) : dot] : []
		}
		case 'zip': {
			const out = flagValues(args, 'O', ['--output-file'])
			if (out.length > 0) return out
			const first = operandsSkippingValues(
				args,
				set('--temp-path', '--password'),
				'btnPpdf'.replace(/[pdf]/g, ''),
			)[0]
			return first === undefined ? [] : [first]
		}
		case 'patch': {
			const out = flagValues(args, 'o', ['--output'])
			if (out.length > 0) return out
			const first = operandsSkippingValues(
				args,
				set(
					'--strip',
					'--input',
					'--directory',
					'--reject-file',
					'--backup-prefix',
					'--suffix',
					'--basename-prefix',
					'--fuzz',
					'--version-control',
				),
				'pidDrBVYzF',
			)[0]
			return first === undefined ? [] : [first]
		}
		case 'truncate':
			return operandsSkippingValues(args, set('--size', '--reference', '--io-blocks'), 'sr')
		case 'perl': {
			const inPlace = args.some((a) => /^-[A-Za-z0-9]*i/.test(a.value) && !a.value.startsWith('--'))
			if (!inPlace) return []
			const script = args.some(
				(a) => /^-[A-Za-z0-9]*[eE]/.test(a.value) && !a.value.startsWith('--'),
			)
			const files = operandsSkippingValues(args, set(), 'eEIMmxCl'.replace(/[Cl]/g, ''))
			return script ? files : files.slice(1)
		}
		case 'sort':
			return flagValues(args, 'o', ['--output'])
		case 'openssl':
			return args.flatMap((a, i) =>
				['-out', '-keyout', '-outform'].includes(a.value) &&
				a.value !== '-outform' &&
				args[i + 1] !== undefined
					? [args[i + 1] as ShellWord]
					: [],
			)
		case 'ssh-keygen': {
			const key = flagValues(args, 'f', [])
			return key.flatMap((k) => [k, derived(k, `${k.value}.pub`)])
		}
		case 'find':
			return args.flatMap((a, i) =>
				/^-f(?:print|print0|printf|ls)$/.test(a.value) && args[i + 1] !== undefined
					? [args[i + 1] as ShellWord]
					: [],
			)
		case 'aria2c':
			return [
				...flagValues(args, 'd', ['--dir']),
				...flagValues(args, '', ['--out', '--log', '--save-cookies', '--save-session']),
			]
		default:
			return []
	}
}

/** Commands that create or change what their operands name. `sed` is added per call when it edits in place. */
const WRITERS = new Set(['mkdir', 'touch', 'rm', 'rmdir', 'tee'])

const CD_PROGRAMS = new Set(['cd', 'pushd', 'popd', 'chdir'])

/** `sed -i`, `-i.bak`, `-ni`, `--in-place[=SUFFIX]`: the script's output replaces the file. */
function editsInPlace(args: Args): boolean {
	return args.some((a) => {
		const text = a.value
		if (text === '--') return false
		if (text.startsWith('--')) return text === '--in-place' || text.startsWith('--in-place=')
		return /^-[A-Za-z]*i/.test(text)
	})
}

/** The directory a line is in after `invocation`, given the one before it. */
function directoryAfter(
	before: ShellDirectory | undefined,
	invocation: ShellInvocation,
): ShellDirectory {
	if (before !== undefined && 'unknown' in before) return before
	if (invocation.program !== 'cd') return { unknown: true }
	const operands = invocation.args.filter((a) => a.expands || !/^-[LPe@]+$/.test(a.value))
	const [target, ...extra] = operands
	if (target === undefined || extra.length > 0 || target.expands || target.value === '') {
		return { unknown: true }
	}
	const value = target.value
	if (value === '-' || value === '--' || value.startsWith('/') || value.startsWith('~')) {
		return { unknown: true }
	}
	const base = before?.relative
	return { relative: base === undefined ? value : `${base}/${value}` }
}

/**
 * The paths `reading` names: positional arguments of the commands in the
 * table, and the targets of its redirections.
 *
 * Each use carries the directory an earlier literal `cd` left the shell in
 * (see {@link ShellPathUse.directory}), so a caller can tell
 * `cd packages/sdk && echo x > out.txt` from `cd "$X" && echo x > out.txt`.
 */
export function shellPathAccess(reading: ShellReading): ShellPathAccess {
	const uses: ShellPathUse[] = []
	let changesDirectory = false
	let directory: ShellDirectory | undefined
	const covered = new Set<ShellRedirection>()
	for (const invocation of reading.invocations) {
		const { program, args } = invocation
		if (CD_PROGRAMS.has(program)) changesDirectory = true
		const extract = EXTRACTORS[program]
		if (extract !== undefined) {
			const access: PathAccess =
				WRITERS.has(program) || (program === 'sed' && editsInPlace(args)) ? 'write' : 'read'
			for (const arg of extract(args)) {
				if (arg.value === '' || isHarmlessTarget(arg.value)) continue
				uses.push({
					path: arg.value,
					access,
					via: program,
					unresolved: expandsAtRuntime(arg),
					...(directory !== undefined ? { directory } : {}),
				})
			}
		}
		for (const arg of outputTargets(program, args)) {
			if (arg.value === '' || arg.value === '-' || isHarmlessTarget(arg.value)) continue
			uses.push({
				path: arg.value,
				access: 'write',
				via: program,
				unresolved: expandsAtRuntime(arg),
				...(directory !== undefined ? { directory } : {}),
			})
		}
		if (program === 'mv' || program === 'cp') {
			// `mv` removes its sources, so each is a write; `cp` leaves its sources
			// alone, so only the destination is, unless it links to them (`-l`,
			// `-s`): an edit through the link changes the source, so a source is
			// a write then as well.
			const copy = readCopyArguments(args)
			const sourcesChange = program === 'mv' || copy.links
			for (const operand of copy.operands) {
				if (operand.word.value === '' || isHarmlessTarget(operand.word.value)) continue
				uses.push({
					path: operand.word.value,
					access: sourcesChange || operand.destination ? 'write' : 'read',
					via: program,
					unresolved: expandsAtRuntime(operand.word),
					...(directory !== undefined ? { directory } : {}),
				})
			}
			// A copy into a directory writes a file inside it that the line names
			// only by its directory: report that file beside the directory, as a
			// candidate, so a protected name that matches it still asks instead of
			// being bypassed by naming the directory.
			for (const file of copyDestinationFiles(
				copy.operands,
				copy.targetDirectory,
				copy.parents,
				copy.noTargetDirectory,
			)) {
				if (file.value === '' || isHarmlessTarget(file.value)) continue
				uses.push({
					path: file.value,
					access: 'write',
					via: program,
					unresolved: expandsAtRuntime(file),
					candidate: true,
					...(directory !== undefined ? { directory } : {}),
				})
			}
		}
		if (program === 'touch') {
			for (const arg of touchReferences(args)) {
				if (arg.value === '' || isHarmlessTarget(arg.value)) continue
				uses.push({
					path: arg.value,
					access: 'read',
					via: program,
					unresolved: expandsAtRuntime(arg),
					...(directory !== undefined ? { directory } : {}),
				})
			}
		}
		for (const redirection of invocation.redirections ?? []) {
			covered.add(redirection)
			pushRedirection(uses, redirection, directory)
		}
		if (CD_PROGRAMS.has(program)) directory = directoryAfter(directory, invocation)
	}
	for (const redirection of reading.redirections) {
		if (covered.has(redirection)) continue
		// Not tied to a command the reader saw (a compound command's own), so
		// where it runs cannot be told once a `cd` is in the line.
		pushRedirection(uses, redirection, changesDirectory ? { unknown: true } : undefined)
	}
	return { uses, changesDirectory }
}

function pushRedirection(
	uses: ShellPathUse[],
	redirection: ShellRedirection,
	directory: ShellDirectory | undefined,
): void {
	const target = redirection.target
	if (target.value === '' || isHarmlessTarget(target.value)) return
	const where = directory !== undefined ? { directory } : {}
	switch (redirection.operator) {
		case '>':
		case '>>':
		case '>|':
		case '&>':
		case '&>>':
		case '<>':
			uses.push({
				path: target.value,
				access: 'write',
				via: 'redirect',
				unresolved: expandsAtRuntime(target),
				...where,
			})
			break
		case '>&':
			// `>&2` and `>&-` duplicate or close a descriptor; any other word is a file.
			if (!/^(?:\d+-?|-)$/.test(target.value)) {
				uses.push({
					path: target.value,
					access: 'write',
					via: 'redirect',
					unresolved: expandsAtRuntime(target),
					...where,
				})
			}
			break
		case '<':
			uses.push({
				path: target.value,
				access: 'read',
				via: 'redirect',
				unresolved: expandsAtRuntime(target),
				...where,
			})
			break
		default:
			break
	}
}
