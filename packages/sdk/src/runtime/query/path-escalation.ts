/**
 * What a call writes or removes that no mode may approve in advance.
 *
 * Three questions the kernel answers about a prepared call before it runs, all
 * of them about the call's own arguments and none about the model's intent:
 *
 * - does it write a protected path (a git hook, a shell rc file, editor or
 *   tool configuration, the project's `.namzu` directory)?
 * - does its shell line remove something catastrophic?
 * - does its call create or delete a top-level entry of the home folder or the
 *   filesystem root (see `authorization/top-level-entries.ts`)? It is reported
 *   as a protected path: the same question, asked the same way.
 * - does its shell line reach a path outside the turn's roots, through a
 *   command whose operands are paths or through a redirection?
 *
 * The first two are floors: they hold in every mode, the way a sandbox escape
 * does. The third is the existing outside-root boundary, extended from the
 * file tools' one declared argument to the paths a shell line names.
 */

import { homedir } from 'node:os'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

import { isProtectedPath } from '../../authorization/protected-paths.js'
import { isReadOnlyCommandLine } from '../../authorization/readonly-commands.js'
import { dangerousRemoval } from '../../authorization/removal.js'
import type { ShellDialect } from '../../authorization/shell-lexer.js'
import { readShellLine, shellPathAccess } from '../../authorization/shell-paths.js'
import {
	topLevelEntriesOfMovers,
	topLevelEntryChange,
} from '../../authorization/top-level-entries.js'
import { resolveNamzuHome } from '../../session/home.js'
import { canonicalize, expandHomePath, pathOutsideRoots } from '../../tools/paths.js'

/** What the escalation records carry. */
export interface PathEscalations {
	readonly outsidePaths: readonly string[]
	readonly protectedPaths: readonly string[]
	readonly dangerousRemoval?: string
}

export interface PathEscalationContext {
	/** The working directory first, then the added directories. */
	readonly roots: readonly string[]
	/** Actual shell start directory; roots remain the original authorization boundary. */
	readonly cwd?: string
	/** Whether to report paths outside the roots (`outsideRootAccess: 'review'`, no sandbox). */
	readonly reviewOutside: boolean
	/**
	 * Whether to report a top-level entry of the home folder or the filesystem
	 * root the line would create or delete. Like `reviewOutside`, off in a sandbox,
	 * where the paths are the guest's.
	 */
	readonly topLevel?: boolean
	/**
	 * The session's scratch folder once it is ready (it is one of `roots`). A
	 * shell word that starts with `$NAMZU_SCRATCH` names a path inside it, so
	 * it is read as that path instead of as one decided at run time.
	 */
	readonly scratchpadDirectory?: string
}

/**
 * Whether `base` is a managed worktree root, or a folder inside one:
 * `<home>/projects/<slug>/worktrees/<name>[/...]` where `<home>` is the Namzu
 * home itself (compared as resolved paths, never by its name). Only that shape
 * is excused when a root's own path is protected: the checkout of delegated
 * work lies under the home by construction. The folders above the home must be
 * unprotected, and what lies below the worktree must hold no protected name, so
 * a root that is the worktree's own `.git` or `.namzu` stays protected.
 */
function isManagedWorktreeRoot(base: string): boolean {
	let home: string
	try {
		home = resolveNamzuHome()
	} catch {
		return false
	}
	const parts = base.split(/[\\/]+/)
	for (let i = 1; i + 3 < parts.length; i += 1) {
		if (parts[i] !== 'projects' || parts[i + 2] !== 'worktrees') continue
		if (!parts[i + 1] || !parts[i + 3]) continue
		if (isProtectedPath(`x/${parts[i + 1]}`) || isProtectedPath(`x/${parts[i + 3]}`)) continue
		if (resolve(parts.slice(0, i).join(sep) || sep) !== home) continue
		if (isProtectedPath(dirname(home))) continue
		const below = parts.slice(i + 4).join('/')
		if (below !== '' && isProtectedPath(`x/${below}`)) continue
		return true
	}
	return false
}

/**
 * The part of `absolute` that protected names are looked for in.
 *
 * Inside a root (the working directory or an added directory) that is the part
 * below the root, not the whole path: the root is where the turn was put, and
 * a root whose path happens to carry a name like `/work/.vscode-tools` is not a
 * reason to ask about every file in it. Two kinds of root are not stripped:
 * a root that is itself protected (the Namzu home, a `.git` folder, a project
 * `.namzu`) is exactly what the protection is for, so adding it must not
 * switch the protection off for everything below it, and the same holds when it
 * is the working directory. The one excuse is the managed worktree a sub-agent
 * runs in, `~/.namzu/projects/<slug>/worktrees/<name>`, which lies under
 * `.namzu` by construction; its own `.git` and `.namzu` stay protected. A path
 * in no usable root is looked at whole.
 */
function protectedScope(absolute: string, roots: readonly string[]): string {
	let best: string | undefined
	for (const root of roots) {
		const base = resolve(root)
		if (isProtectedPath(base) && !isManagedWorktreeRoot(base)) continue
		const below = relative(base, absolute)
		if (below === '' || below.startsWith('..') || isAbsolute(below)) continue
		if (best === undefined || below.length < best.length) best = below
	}
	return best ?? absolute
}

/**
 * The directories among `roots` whose own path is protected, other than a
 * managed worktree. Writes inside them are asked about whole-path, so a session
 * that adds one gets a notice once, rather than a surprise question per file.
 */
export function protectedRoots(roots: readonly string[]): string[] {
	return roots
		.map((root) => resolve(root))
		.filter((base) => isProtectedPath(base) && !isManagedWorktreeRoot(base))
}

/** A write is protected when its spelling, or the place a link leads to, is. */
async function isProtectedWrite(
	spelled: string,
	absolute: string,
	roots: readonly string[],
): Promise<boolean> {
	if (isProtectedPath(isAbsolute(spelled) ? protectedScope(absolute, roots) : spelled)) return true
	if (isProtectedPath(protectedScope(absolute, roots))) return true
	const real = await canonicalize(absolute)
	const realRoots = await Promise.all(roots.map((root) => canonicalize(resolve(root))))
	return isProtectedPath(protectedScope(real, [...roots, ...realRoots]))
}

/** `{a,b}` with plain comma lists, one level at a time, bounded. */
export function expandBraces(value: string, limit = 16): string[] {
	const open = value.indexOf('{')
	if (open < 0) return [value]
	let depth = 0
	let close = -1
	const commas: number[] = []
	for (let i = open; i < value.length; i += 1) {
		const c = value[i]
		if (c === '{') depth += 1
		else if (c === '}') {
			depth -= 1
			if (depth === 0) {
				close = i
				break
			}
		} else if (c === ',' && depth === 1) commas.push(i)
	}
	if (close < 0 || commas.length === 0) return [value]
	const head = value.slice(0, open)
	const tail = value.slice(close + 1)
	const parts: string[] = []
	let start = open + 1
	for (const comma of [...commas, close]) {
		parts.push(value.slice(start, comma))
		start = comma + 1
	}
	const out: string[] = []
	for (const part of parts) {
		for (const rest of expandBraces(head + part + tail, limit)) {
			out.push(rest)
			if (out.length >= limit) return out
		}
	}
	return out
}

/**
 * `$PWD` or `${PWD}` inside a word. The lookahead keeps `$PWDfoo` a variable of
 * its own, and the braced form carries its own braces, so `${PWD:-x}` — which
 * decides its value at run time — matches neither.
 */
const WORKING_DIRECTORY_VARIABLE = /\$(?:\{PWD\}|PWD(?![A-Za-z0-9_]))/

/** A directory whose every character an unquoted expansion leaves as it is: no space, glob character or backslash. */
const PLAIN_DIRECTORY = /^[A-Za-z0-9._/@%+,:=~-]*$/

/** Whether `$PWD` or `${PWD}` appears outside double and single quotes. */
function hasUnquotedWorkingDirectory(line: string): boolean {
	let single = false
	let double = false
	for (let i = 0; i < line.length; i += 1) {
		const c = line[i] as string
		if (c === '\\' && !single) {
			i += 1
			continue
		}
		if (c === "'" && !double) single = !single
		else if (c === '"' && !single) double = !double
		else if (c === '$' && !single && !double) {
			if (/^\$(?:\{PWD\}|PWD(?![A-Za-z0-9_]))/.test(line.slice(i))) return true
		}
	}
	return false
}

/**
 * The path a use names with `~` and the variables whose value is known before
 * the line runs, or why it cannot be.
 *
 * `$NAMZU_SCRATCH` names the session's scratch folder; `$PWD` and `${PWD}` name
 * the directory the line starts in. A word resolved from one of those carries
 * `resolved`, so the caller does not treat it as decided at run time; anything
 * else that expands has no path.
 */
function settle(
	value: string,
	home: string,
	scratch: string | undefined,
	startDirectory: string | undefined,
):
	| { readonly path: string }
	| { readonly unresolved: true; readonly resolved?: never }
	| { readonly path: string; readonly resolved: true } {
	if (scratch !== undefined) {
		const named = /^\$(?:\{NAMZU_SCRATCH\}|NAMZU_SCRATCH)(?=\/|$)/.exec(value)
		const rest = named === null ? undefined : value.slice(named[0].length)
		if (rest !== undefined && !/[$`~*?[{]/.test(rest)) {
			return { path: resolve(scratch, `.${rest}`), resolved: true }
		}
	}
	// `$PWD` and `${PWD}` name the directory the line starts in, which the shell
	// fixes before the line runs, so a word carrying one reads as the same word
	// with that directory spelled out. Every other expansion leaves a `$` behind
	// and is therefore decided at run time.
	const spelled =
		startDirectory === undefined
			? value
			: value.replace(new RegExp(WORKING_DIRECTORY_VARIABLE, 'g'), () => startDirectory)
	const spelledOut = spelled !== value
	if (spelledOut && /[$`]/.test(spelled)) return { unresolved: true }
	if (spelled === '~') return spelledOut ? { path: home, resolved: true } : { path: home }
	if (spelled.startsWith('~/')) {
		const path = resolve(home, spelled.slice(2))
		return spelledOut ? { path, resolved: true } : { path }
	}
	if (spelled.startsWith('~')) return { unresolved: true }
	const variable = /^\$(?:\{HOME\}|HOME)(?=\/|$)/.exec(spelled)
	if (variable !== null) {
		const path = resolve(home, `.${spelled.slice(variable[0].length)}`)
		return spelledOut ? { path, resolved: true } : { path }
	}
	if (/[$`]/.test(spelled)) return { unresolved: true }
	return spelledOut ? { path: spelled, resolved: true } : { path: spelled }
}

/** The part of a glob path before the first segment that holds a glob character. */
function beforeGlob(path: string): string {
	const at = path.search(/[*?[]/)
	if (at < 0) return path
	const cut = path.lastIndexOf('/', at)
	return cut <= 0 ? '/' : path.slice(0, cut)
}

/** A write the file tool's own declared path argument names. */
export async function declaredWriteEscalation(
	roots: readonly string[],
	value: string,
	topLevel = false,
): Promise<string | undefined> {
	const [first] = roots
	if (first === undefined || value === '') return undefined
	const spelled = expandHomePath(value)
	const absolute = resolve(first, spelled)
	if (await isProtectedWrite(spelled, absolute, roots)) return absolute
	return topLevel ? topLevelEntryChange(absolute, 'write', homedir()) : undefined
}

/** What a shell line reaches. */
export async function shellEscalations(
	line: string,
	dialect: ShellDialect,
	context: PathEscalationContext,
): Promise<PathEscalations> {
	const reading = readShellLine(line, dialect)
	const access = shellPathAccess(reading)
	const cwd = context.cwd ?? context.roots[0]
	const outside = new Set<string>()
	const protectedPaths = new Set<string>()
	const home = homedir()
	// The variable names the scratch folder only while the line leaves it alone:
	// any other mention (`NAMZU_SCRATCH=/etc`, `export`, `unset`) hands it back to run time.
	const mentions = line.split('NAMZU_SCRATCH').length - 1
	const reads =
		line.split('$NAMZU_SCRATCH').length - 1 + (line.split('${NAMZU_SCRATCH}').length - 1)
	const scratch = mentions === reads ? context.scratchpadDirectory : undefined
	// `$PWD` is read as the start directory only for a line the read-only
	// recogniser accepts: every command on it is a known reader, it assigns
	// nothing, and it never runs `cd`, `eval`, `source` or a function, so
	// nothing before the use can have changed the variable. Any other line
	// keeps `$PWD` as a word decided at run time, so a write through it is
	// asked about. An unquoted use is resolved only when every character of
	// the directory is one the shell leaves alone in an expanded word; any
	// other (a space, a glob character, a backslash that a glob reads as an
	// escape) would let splitting or globbing change which paths the word
	// names, so the use stays unresolved and, on a read-only line, is asked
	// about rather than left to run.
	const readOnlyWithPwd =
		cwd !== undefined &&
		WORKING_DIRECTORY_VARIABLE.test(line) &&
		isReadOnlyCommandLine(line, dialect)
	const pwdHeld =
		readOnlyWithPwd && (PLAIN_DIRECTORY.test(cwd) || !hasUnquotedWorkingDirectory(line))
	if (cwd !== undefined) {
		// A link made earlier in this very line leads somewhere that cannot be
		// read before the line runs: `ln -s /etc l && cd l && echo x > passwd`
		// writes /etc/passwd through a name that is inside the roots. Every
		// operand of an `ln` is such a name (the link is the last, but the
		// check does not guess which), and a path at or under one is outside.
		const madeHere = reading.invocations
			.filter((invocation) => invocation.program === 'ln')
			.flatMap((invocation) => invocation.args.map((arg) => arg.value))
			.filter((value) => value !== '' && !value.startsWith('-'))
			.map((value) => resolve(cwd, value))
		for (const use of access.uses) {
			for (const spelled of expandBraces(use.path)) {
				// After a `cd` the shell holds another directory, so `$PWD` no longer
				// names the one the line started in and is left to run time.
				const settled = settle(
					spelled,
					home,
					scratch,
					use.directory === undefined && pwdHeld ? cwd : undefined,
				)
				const unresolved =
					('resolved' in settled ? false : use.unresolved) || 'unresolved' in settled
				const base = 'path' in settled ? settled.path : spelled
				// Where a relative path may start from. Usually the directory the
				// line began in; after a literal `cd <relative>` also the directory
				// that moved to. Both are checked, because the `cd` may sit in a
				// subshell or a pipeline and not apply to this command at all: a
				// path is only called inside when it is inside under every reading.
				const starts = [cwd]
				const moved =
					use.directory !== undefined && 'relative' in use.directory
						? resolve(cwd, use.directory.relative)
						: undefined
				if (moved !== undefined) starts.push(moved)
				const absolutes = isAbsolute(base)
					? [resolve(base)]
					: starts.map((from) => resolve(from, base))
				if (use.access === 'write') {
					for (const candidate of absolutes) {
						if (await isProtectedWrite(spelled, candidate, context.roots))
							protectedPaths.add(candidate)
						else if (
							context.topLevel === true &&
							'path' in settled &&
							(!use.unresolved || /^\$(?:\{HOME\}|HOME)\//.test(spelled)) &&
							use.via !== 'mv'
						) {
							const entry = topLevelEntryChange(candidate, use.via, home)
							if (entry !== undefined) protectedPaths.add(entry)
						}
					}
				}
				if (!context.reviewOutside) continue
				if (unresolved) {
					// A write whose target is decided at runtime cannot be checked; a
					// read of one is left alone. The exception is a read through
					// `$PWD` on a line accepted as read-only only because `$PWD` was
					// expected to name the start directory: left alone, it would run
					// unasked wherever the shell's splitting or globbing took it.
					if (
						use.access === 'write' ||
						(readOnlyWithPwd && WORKING_DIRECTORY_VARIABLE.test(spelled))
					)
						outside.add(spelled)
					continue
				}
				if (
					use.directory !== undefined &&
					'unknown' in use.directory &&
					use.access === 'write' &&
					!isAbsolute(base) &&
					!spelled.startsWith('~')
				) {
					// A `cd` earlier in the line, to somewhere the reader cannot name,
					// moves a relative target out of reach of a comparison with the roots.
					outside.add(spelled)
					continue
				}
				for (const candidate of absolutes) {
					if (
						madeHere.some((link) => candidate === link || candidate.startsWith(`${link}${sep}`))
					) {
						outside.add(candidate)
						continue
					}
					const reached = await pathOutsideRoots(context.roots, beforeGlob(candidate))
					if (reached !== undefined) outside.add(reached)
				}
			}
		}
	}
	if (context.topLevel === true) {
		for (const entry of topLevelEntriesOfMovers(reading, {
			home,
			cwd,
			changesDirectory: access.changesDirectory,
		}))
			protectedPaths.add(entry)
	}
	const removalAt = (directory: string | undefined) =>
		directory === undefined
			? undefined
			: dangerousRemoval(reading, access.changesDirectory, {
					cwd: directory,
					additionalDirectories: context.roots,
					home,
				})
	// Moving into an added directory must not make removal of the original
	// working directory cease to be catastrophic. Keep both conservative floors.
	const removal =
		removalAt(cwd) ?? (cwd !== context.roots[0] ? removalAt(context.roots[0]) : undefined)
	return {
		outsidePaths: [...outside],
		protectedPaths: [...protectedPaths],
		...(removal !== undefined ? { dangerousRemoval: removal } : {}),
	}
}
