/**
 * Shell commands written inside a skill or a custom command, run while the
 * text loads.
 *
 * Two forms, both read by {@link findInlineShell}:
 *
 * - A fenced block opened by a line that is three backticks and a bang, closed
 *   by a line of three backticks. Everything between is ONE command, so a
 *   multi-line script runs as a single shell call.
 * - Inline: a bang and a backtick span, `!` then a backtick, the command, a
 *   backtick, where the bang starts the text or follows whitespace.
 *
 * An ordinary backtick span and an ordinary fence are masked first, so the
 * documentation a skill shows (a command in code font, an example block)
 * never runs. An unterminated shell fence is plain text.
 *
 * This file reads no permission and no file; the one thing it asks of the process is which
 * shell reads a command, when a value lands inside one. {@link expandInlineShell}
 * takes the host's way of running one command (permission check, the hook, the
 * shell tool) and decides everything around it: limits, placeholders, how the
 * output replaces the marker, what fails the load.
 *
 * ## A value never becomes a command
 *
 * The order is: substitute `$ARGUMENTS` and the variables, then read the
 * commands. A value a person typed (or a model sent), and any path or name the
 * host wrote into the text, is therefore text that the reader sees, so
 * {@link substituteEscaped} does two things. Outside a command it rewrites the
 * shapes that would begin one. Inside a command it quotes the value for the
 * shell, one word at a time, so it is read as arguments and never as shell
 * syntax. It refuses the load if a value managed to add a command anyway.
 */

import { hostCommandShell } from '../tools/command-shell.js'
import type { ShellDialect } from '../types/tool/index.js'

/** Most commands one expansion may run. */
export const INLINE_SHELL_MAX_COMMANDS = 256
/** Longest command text, in characters. */
export const INLINE_SHELL_MAX_COMMAND_CHARS = 32_768
/** Most characters of command output one expansion may put into the text. */
export const INLINE_SHELL_MAX_OUTPUT_CHARS = 4_000_000
/** The longest reason from a hook that is shown. */
export const INLINE_SHELL_REASON_CHARS = 500
/** The longest command shown in a warning. */
export const INLINE_SHELL_COMMAND_SHOWN_CHARS = 80

export type InlineShellKind = 'fence' | 'inline'

/** One command found in a text: the marker as written, and where it sits. */
export interface InlineShellMarker {
	readonly kind: InlineShellKind
	/** Offset of the first character of the marker, in the normalised text. */
	readonly start: number
	/** Offset just past the last character of the marker. */
	readonly end: number
	/** The command, trimmed. */
	readonly command: string
	/** The marker as written. */
	readonly raw: string
}

/** The text with line endings as `\n`, which is the text every offset refers to. */
export function normalizeInlineShellText(text: string): string {
	return text.replace(/\r\n?/g, '\n')
}

const SHELL_FENCE_OPEN = /^[ \t]*```![ \t]*$/
const FENCE_LINE = /^[ \t]*(`{3,}|~{3,})(.*)$/

/**
 * Every command in the text, in order. Offsets refer to
 * {@link normalizeInlineShellText} of the text; {@link expandInlineShell} does
 * that first, and a caller that splices by hand must do the same.
 */
export function findInlineShell(text: string): InlineShellMarker[] {
	const source = normalizeInlineShellText(text)
	const markers: InlineShellMarker[] = []
	const lines = source.split('\n')
	const starts: number[] = []
	let running = 0
	for (const line of lines) {
		starts.push(running)
		running += line.length + 1
	}
	const endOf = (i: number): number => (starts[i] as number) + (lines[i] as string).length
	// Ranges that hold a fence: nothing inside them is read for an inline command.
	const fenced: Array<{ from: number; to: number }> = []

	let i = 0
	while (i < lines.length) {
		const line = lines[i] as string
		if (SHELL_FENCE_OPEN.test(line)) {
			let close = -1
			for (let j = i + 1; j < lines.length; j++) {
				if (/^[ \t]*```[ \t]*$/.test(lines[j] as string)) {
					close = j
					break
				}
			}
			if (close === -1) {
				// Never closed: plain text.
				i += 1
				continue
			}
			const command = lines
				.slice(i + 1, close)
				.join('\n')
				.trim()
			if (command.length > 0) {
				const start = starts[i] as number
				const end = endOf(close)
				markers.push({ kind: 'fence', start, end, command, raw: source.slice(start, end) })
				fenced.push({ from: start, to: end })
			}
			i = close + 1
			continue
		}
		const fence = FENCE_LINE.exec(line)
		if (fence !== null) {
			const mark = fence[1] as string
			const char = mark[0] as string
			const info = fence[2] as string
			// A backtick fence cannot have a backtick in its info string; that line is an ordinary span.
			if (!(char === '`' && info.includes('`'))) {
				let close = -1
				for (let j = i + 1; j < lines.length; j++) {
					const candidate = (lines[j] as string).trim()
					if (candidate.length >= mark.length && [...candidate].every((c) => c === char)) {
						close = j
						break
					}
				}
				// An ordinary fence with no close runs to the end of the text, as it does when read.
				const last = close === -1 ? lines.length - 1 : close
				fenced.push({ from: starts[i] as number, to: endOf(last) })
				i = last + 1
				continue
			}
		}
		i += 1
	}

	let at = 0
	for (const gap of fenced) {
		if (gap.from > at) for (const m of inlineMarkers(source, at, gap.from)) markers.push(m)
		at = Math.max(at, gap.to)
	}
	if (at < source.length) for (const m of inlineMarkers(source, at, source.length)) markers.push(m)
	markers.sort((x, y) => x.start - y.start)
	return markers
}

/** The inline commands between two offsets, ordinary code spans set aside. */
function inlineMarkers(source: string, from: number, to: number): InlineShellMarker[] {
	const found: InlineShellMarker[] = []
	let i = from
	while (i < to) {
		if (source[i] !== '`') {
			i += 1
			continue
		}
		let runEnd = i
		while (runEnd < to && source[runEnd] === '`') runEnd += 1
		const length = runEnd - i
		const bang = i > from && source[i - 1] === '!'
		const bangStart = i - 1
		const startsText = bangStart === from || /\s/.test(source[bangStart - 1] ?? '')
		if (bang && length === 1 && startsText) {
			// The body is every character up to the next backtick, and has some.
			const close = source.indexOf('`', runEnd)
			if (close !== -1 && close < to && close > runEnd) {
				const command = source.slice(runEnd, close).trim()
				if (command.length > 0) {
					found.push({
						kind: 'inline',
						start: bangStart,
						end: close + 1,
						command,
						raw: source.slice(bangStart, close + 1),
					})
				}
				i = close + 1
				continue
			}
			i = runEnd
			continue
		}
		// An ordinary span: closed by a run of the same length. Masked whole.
		let search = runEnd
		let closed = -1
		while (search < to) {
			const at = source.indexOf('`', search)
			if (at === -1 || at >= to) break
			let end = at
			while (end < to && source[end] === '`') end += 1
			if (end - at === length) {
				closed = end
				break
			}
			search = end
		}
		i = closed === -1 ? runEnd : closed
	}
	return found
}

/**
 * A value made safe to put into a text that is read for commands afterwards:
 * the shapes that open a command are broken by a space, and a leading bang is
 * escaped so the template's own backtick after it cannot complete one.
 */
export function escapeInlineShell(value: string): string {
	let out = value.replaceAll('!`', '! `').replaceAll('`!', '` !')
	if (out.startsWith('!')) out = `\\${out}`
	return out
}

/** A value is put where `before` and `after` are the template's characters around it. */
function escapeBetween(value: string, before: string, after: string): string {
	let out = escapeInlineShell(value)
	if (before === '!' && out.startsWith('`')) out = ` ${out}`
	if (after === '`' && out.endsWith('!')) out = `${out} `
	if (after === '!' && out.endsWith('`')) out = `${out} `
	return out
}

/** A load that cannot go on: the reason is the message, and what to do about it is in it. */
export class InlineShellError extends Error {
	constructor(
		message: string,
		readonly reason: 'failed' | 'interrupted' | 'permission' | 'limit' | 'stopped' | 'injection',
	) {
		super(message)
		this.name = 'InlineShellError'
	}
}

/** Stands where the value goes while a command is read for what surrounds it. */
const VALUE_MARK = '\uE001'
/** Stands for a word the shell computes: an expansion, a substitution, a decoded string. */
const COMPUTED_MARK = '\uE000'

interface CanonicalCommand {
	/** The command up to the value, comments gone, line continuations joined, here-document bodies dropped. */
	prefix: string
	/** The rest of the command, the same way. */
	suffix: string
	/** The command cannot be read with certainty (an open quote or here-document, a comment or string holding the value). */
	refuse: boolean
}

/**
 * Read a command the way the shell does, once, so everything after it works on one text:
 * a `#` comment is dropped (an apostrophe in it is not a quote), a backslash before a
 * newline joins the lines except inside a comment or single quotes, `$'...'` is read to
 * its real end (`\'` is an escape in it), a quote inside a `$( )` inside double quotes is
 * its own, and a closed here-document body is dropped. Anything it cannot read with
 * certainty sets `refuse`: a quote, here-document or group that never closes, a value
 * inside a comment, an ANSI-C string or a here-document body, and a `case` inside a
 * substitution.
 */
function canonicalize(before: string, after: string): CanonicalCommand {
	const text = `${before}${VALUE_MARK}${after}`
	const markAt = before.length
	interface Frame {
		kind: 'code' | 'sub' | 'dq' | 'param'
		/** A `$(`, `<(` or `>(` : the word goes on after its `)`. */
		dollar: boolean
		/** A `${` inside double quotes, where single quotes are ordinary characters. */
		inDq: boolean
	}
	const frames: Frame[] = [{ kind: 'code', dollar: false, inDq: false }]
	let out = ''
	let markOut = -1
	let refuse = false
	let lex: 'norm' | 'single' | 'ansi' | 'comment' | 'backtick' = 'norm'
	let escaped = false
	let ansiBody = ''
	let prev = '\n'
	const pending: Array<{ delim: string; strip: boolean }> = []
	const push = (kind: Frame['kind'], dollar: boolean, inDq = false): void => {
		frames.push({ kind, dollar, inDq })
	}
	for (let i = 0; i < text.length; i++) {
		const c = text[i] as string
		if (i === markAt) {
			markOut = out.length
			if (lex === 'comment' || lex === 'ansi') refuse = true
			prev = 'x'
			continue
		}
		if (lex === 'single') {
			out += c
			if (c === "'") {
				lex = 'norm'
				prev = "'"
			}
			continue
		}
		if (lex === 'ansi') {
			ansiBody += c
			if (escaped) escaped = false
			else if (c === '\\') escaped = true
			else if (c === "'") {
				const body = ansiBody.slice(0, -1)
				out += body.includes('\\') ? `'${COMPUTED_MARK}'` : `'${body}'`
				lex = 'norm'
				prev = "'"
			}
			continue
		}
		if (lex === 'comment') {
			if (c !== '\n') continue
			lex = 'norm'
		}
		if (lex === 'backtick') {
			out += c
			if (escaped) escaped = false
			else if (c === '\\') escaped = true
			else if (c === '`') {
				lex = 'norm'
				prev = 'x'
			}
			continue
		}
		const top = frames[frames.length - 1] as Frame
		const next = text[i + 1]
		if (top.kind === 'dq' || top.kind === 'param') {
			if (c === '\\') {
				if (next === '\n') {
					i += 1
					continue
				}
				out += c
				if (next !== undefined && next !== VALUE_MARK) {
					out += next
					i += 1
				}
				continue
			}
			if (top.kind === 'dq' && c === '"') {
				frames.pop()
				out += c
				prev = '"'
				continue
			}
			if (top.kind === 'param') {
				if (c === '}') {
					frames.pop()
					out += c
					prev = 'x'
					continue
				}
				if (c === '"') {
					push('dq', false)
					out += c
					continue
				}
				if (c === "'" && !top.inDq) {
					lex = 'single'
					out += c
					continue
				}
			}
			if (c === '$' && next === '(') {
				push('sub', true)
				out += '$('
				i += 1
				prev = '('
				continue
			}
			if (c === '$' && next === '{') {
				push('param', false, top.kind === 'dq' || top.inDq)
				out += '${'
				i += 1
				continue
			}
			if (c === '`') {
				lex = 'backtick'
				escaped = false
				out += c
				continue
			}
			out += c
			continue
		}
		// Code: the top level, or inside a `$( )`, `( )` or `<( )`.
		if (c === '\\') {
			if (next === '\n') {
				i += 1
				continue
			}
			out += c
			if (next !== undefined && next !== VALUE_MARK) {
				out += next
				i += 1
			}
			prev = 'x'
			continue
		}
		if (c === "'") {
			lex = 'single'
			out += c
			continue
		}
		if (c === '$' && next === "'") {
			lex = 'ansi'
			ansiBody = ''
			escaped = false
			i += 1
			continue
		}
		if (c === '"') {
			push('dq', false)
			out += c
			prev = '"'
			continue
		}
		if (c === '`') {
			lex = 'backtick'
			escaped = false
			out += c
			continue
		}
		if (c === '$' && next === '(') {
			push('sub', true)
			out += '$('
			i += 1
			prev = '('
			continue
		}
		if (c === '$' && next === '{') {
			push('param', false)
			out += '${'
			i += 1
			continue
		}
		if ((c === '<' || c === '>') && next === '(') {
			push('sub', true)
			out += `${c}(`
			i += 1
			prev = '('
			continue
		}
		if (c === '(') {
			push('sub', false)
			out += c
			prev = '('
			continue
		}
		if (c === ')') {
			if (frames.length > 1 && top.kind === 'sub') {
				frames.pop()
				prev = top.dollar ? 'x' : ')'
			} else prev = ')'
			out += c
			continue
		}
		if (c === '#' && /[\s;|&()<>]/.test(prev)) {
			lex = 'comment'
			continue
		}
		if (
			c === 'c' &&
			text.startsWith('case', i) &&
			/\s/.test(text[i + 4] ?? 'x') &&
			/[\s;|&(]/.test(prev) &&
			frames.some((f) => f.kind === 'sub')
		) {
			// Where a pattern's `)` ends is not something to guess inside a substitution.
			refuse = true
		}
		if (c === '<' && next === '<' && text[i + 2] !== '<' && text[i - 1] !== '<') {
			let j = i + 2
			let strip = false
			if (text[j] === '-') {
				strip = true
				j += 1
			}
			while (text[j] === ' ' || text[j] === '\t') j += 1
			let delim = ''
			while (j < text.length) {
				const d = text[j] as string
				if (d === "'" || d === '"') {
					const close = text.indexOf(d, j + 1)
					if (close === -1) {
						refuse = true
						j = text.length
						break
					}
					delim += text.slice(j + 1, close)
					j = close + 1
					continue
				}
				if (d === '\\' && j + 1 < text.length) {
					delim += text[j + 1]
					j += 2
					continue
				}
				if (/[\s;|&()<>]/.test(d)) break
				delim += d
				j += 1
			}
			if (delim === '' || delim.includes(VALUE_MARK)) refuse = true
			if (markAt > i && markAt < j) {
				refuse = true
				markOut = out.length
			}
			pending.push({ delim: delim.replaceAll(VALUE_MARK, ''), strip })
			out += '<h'
			prev = 'x'
			i = j - 1
			continue
		}
		if (c === '\n') {
			out += c
			prev = '\n'
			if (pending.length > 0) {
				let pos = i + 1
				for (const heredoc of pending) {
					let closed = false
					while (pos <= text.length) {
						const end = text.indexOf('\n', pos)
						const lineEnd = end === -1 ? text.length : end
						const line = text.slice(pos, lineEnd)
						if (markAt >= pos && markAt <= lineEnd) {
							refuse = true
							if (markOut === -1) markOut = out.length
						}
						pos = end === -1 ? text.length + 1 : end + 1
						if ((heredoc.strip ? line.replace(/^\t+/, '') : line) === heredoc.delim) {
							closed = true
							break
						}
						if (end === -1) break
					}
					if (!closed) refuse = true
				}
				pending.length = 0
				i = pos - 1
			}
			continue
		}
		out += c
		prev = c
	}
	if (lex !== 'norm' && lex !== 'comment') refuse = true
	if (frames.length > 1 || pending.length > 0) refuse = true
	if (markOut === -1) {
		refuse = true
		markOut = out.length
	}
	return { prefix: out.slice(0, markOut), suffix: out.slice(markOut), refuse }
}

/** Where a value sits in the text of a command, as far as the shell reads it. */
type ShellContext = 'none' | 'single' | 'double' | 'unsafe'

/**
 * How the shell reads the position at the end of `prefix`, the text of one
 * command up to a value: outside any quote, inside single or double quotes, or
 * somewhere a value cannot be made safe (a comment, a dangling backslash or a bare `$`, a here-document, a `${...}`, an
 * arithmetic or backtick expansion, an ANSI-C string that is not closed).
 *
 * A `$( ... )` starts a fresh reading of its own, so a value inside one is
 * quoted for the quotes opened inside it.
 */
function shellContextAt(prefix: string): ShellContext {
	const stack: Array<'double' | 'sub'> = []
	let single = false
	let wordStart = true
	const skipTo = (from: number, close: string, nest?: string): number => {
		let depth = 0
		for (let j = from; j < prefix.length; j++) {
			const ch = prefix[j] as string
			if (ch === '\\') {
				j += 1
				continue
			}
			if (nest !== undefined && prefix.startsWith(nest, j)) {
				depth += 1
				j += nest.length - 1
				continue
			}
			if (prefix.startsWith(close, j)) {
				if (depth === 0) return j + close.length - 1
				depth -= 1
				j += close.length - 1
			}
		}
		return -1
	}
	for (let i = 0; i < prefix.length; i++) {
		const c = prefix[i] as string
		if (single) {
			if (c === "'") single = false
			continue
		}
		if (c === '\\') {
			// A backslash right before the value would escape the first quote the value gets.
			if (i + 1 >= prefix.length) return 'unsafe'
			i += 1
			wordStart = false
			continue
		}
		const top = stack[stack.length - 1]
		if (c === '$') {
			const next = prefix[i + 1]
			if (next === '(') {
				if (prefix[i + 2] === '(') {
					// A closed arithmetic expansion is one word; a value inside one is not quotable.
					let depth = 0
					let end = -1
					for (let j = i + 2; j < prefix.length; j++) {
						if (prefix[j] === '(') depth += 1
						else if (prefix[j] === ')') {
							depth -= 1
							if (depth === 0) {
								end = j
								break
							}
						}
					}
					if (end === -1 || prefix[end + 1] !== ')') return 'unsafe'
					i = end + 1
					wordStart = false
					continue
				}
				stack.push('sub')
				i += 1
				wordStart = true
				continue
			}
			if (next === '{') {
				const end = skipTo(i + 2, '}', '{')
				if (end === -1) return 'unsafe'
				i = end
				wordStart = false
				continue
			}
			if (next === "'") {
				const end = skipTo(i + 2, "'")
				if (end === -1) return 'unsafe'
				i = end
				wordStart = false
				continue
			} // A `$` right before the value would join its first character: `$` and a
			// quote read as an ANSI-C string, `$` and `(` or a name as an expansion.
			if (i === prefix.length - 1) return 'unsafe'
		}
		if (c === '`') {
			const end = skipTo(i + 1, '`')
			if (end === -1) return 'unsafe'
			i = end
			wordStart = false
			continue
		}
		if (top === 'double') {
			if (c === '"') stack.pop()
			continue
		}
		if (c === "'") {
			single = true
			wordStart = false
			continue
		}
		if (c === '"') {
			stack.push('double')
			wordStart = false
			continue
		}
		if (c === '(') {
			stack.push('sub')
			wordStart = true
			continue
		}
		if (c === ')') {
			if (top === 'sub') stack.pop()
			wordStart = true
			continue
		}
		// A here-string (`<<<`) takes an ordinary word, so the whole run is skipped before a
		// here-document (`<<`) is looked for.
		if (c === '<' && prefix.startsWith('<<<', i)) {
			i += 2
			wordStart = true
			continue
		}
		if (c === '<' && prefix[i + 1] === '<') return 'unsafe'
		if (c === '#' && wordStart) {
			const end = prefix.indexOf('\n', i)
			// A value inside a comment would meet a newline that ends the comment.
			if (end === -1) return 'unsafe'
			i = end
			wordStart = true
			continue
		}
		wordStart = /[\s;|&]/.test(c)
	}
	if (single) return 'single'
	return stack[stack.length - 1] === 'double' ? 'double' : 'none'
}

/** Builtins whose arguments the shell reads again as shell text, a subscript or arithmetic. */
const REREAD_BUILTINS = new Set([
	'trap',
	'eval',
	'let',
	'source',
	'.',
	'mapfile',
	'readarray',
	'unset',
	'getopts',
])
/** Programs that hand a string to a shell of their own. */
const REREAD_PROGRAMS = new Set(['ssh', 'su', 'watch', 'parallel'])
/** Builtins that take names: a value in the name position is read as a name with a subscript. */
const NAME_BUILTINS = new Set(['declare', 'typeset', 'local', 'readonly', 'export'])
const SHELL_NAMES = new Set([
	'sh',
	'bash',
	'zsh',
	'dash',
	'ksh',
	'ash',
	'fish',
	'rbash',
	'csh',
	'tcsh',
	'mksh',
	'yash',
	'pwsh',
	'powershell',
])
/** Programs that run a `-c` string like a shell does. */
const STRING_RUNNERS = new Set(['flock', 'script', 'runuser', 'sg'])
/** Words that only begin a statement; the command follows them. */
const SYNTAX_PREFIXES = new Set(['!', '{', 'if', 'then', 'else', 'elif', 'while', 'until', 'do'])
/** Words that run the next command, with options of their own before it. */
const COMMAND_WRAPPERS = new Set([
	...SYNTAX_PREFIXES,
	'time',
	'command',
	'builtin',
	'exec',
	'env',
	'sudo',
	'doas',
	'nohup',
	'nice',
	'ionice',
	'timeout',
	'xargs',
	'setsid',
	'stdbuf',
	'coproc',
])
/** Programs that start another command from their arguments, with options not listed here. */
const OTHER_WRAPPERS = new Set([
	'taskset',
	'unshare',
	'setpriv',
	'bwrap',
	'chroot',
	'nsenter',
	'strace',
	'ltrace',
	'systemd-run',
	'tmux',
	'screen',
	'firejail',
	'faketime',
	'fakeroot',
	'chrt',
	'proot',
	'busybox',
	'find',
])
/** The options of each wrapper that take the next word as their argument. */
const WRAPPER_OPTION_ARGS: Readonly<Record<string, readonly string[]>> = {
	sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U', '-r', '-t'],
	doas: ['-u', '-C'],
	env: ['-u', '-C', '-a'],
	nice: ['-n'],
	ionice: ['-c', '-n', '-p', '-P', '-u'],
	timeout: ['-s', '-k'],
	xargs: ['-a', '-d', '-E', '-e', '-I', '-L', '-l', '-n', '-P', '-s'],
	stdbuf: ['-i', '-o', '-e'],
	exec: ['-a'],
	time: ['-f', '-o'],
}
/** Names a wrapper may be followed by, anywhere, that read a string as shell text. */
const REREAD_AFTER_WRAPPER = new Set(['eval', 'trap', 'source', 'let'])
const ASSIGNMENT_WORD = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/
/** A redirection with its target in the same word, or a bare operator whose target is the next word. */
const REDIRECTION_WORD = /^(\d*|&)(>>?|<<?<?|>&|<&|>\||<>|&>>?)/
const REDIRECTION_OPERATOR = /^(\d*|&)(>>?|<<?<?|>&|<&|>\||<>|&>>?)$/
/** A shell option that carries the command string. */
const COMMAND_STRING_FLAG = /^(-[a-zA-Z]*[cC][a-zA-Z]*|--command)$/
const ARITHMETIC_TEST = /(?:^|\s)-(?:eq|ne|lt|gt|le|ge|v|R)(?:\s|$)/
/** A later use, in the same command, that evaluates a variable as arithmetic or prompt text. */
const EVALUATES_LATER =
	/\$\(\(|\$\[|\(\(|\blet\b|\bset\s+(?:-\w*x|-o\s+xtrace)|\b(?:declare|typeset|integer)\s+-\w*i|\[\[[^\n]*?\s-(?:eq|ne|lt|gt|le|ge)\s/
/** Variables the shell expands as text, with command substitution, every time they are used. */
const EXPANDED_VARIABLES =
	/^(?:PS[0-4]|PROMPT_COMMAND|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|RANDOM|SRANDOM|OPTIND)\+?=/
/** A word that is not a literal: it holds an expansion, a substitution or a brace list. */
const DYNAMIC_WORD = /[${\uE000\uE002]/
/** A word that may name a program only after the shell expands it: a glob in a name. */
const GLOB_WORD = /[*?[]|[@+!]\(/
/** A word the shell computes: an expansion, a substitution, a process substitution. */
const COMPUTED_WORD = /[$\uE000\uE002]/
/** An expansion that reads a variable as a subscript, an offset, an indirect name or prompt text. */
const PARAM_REREAD =
	/\$\{(?:!|#?\w+\[(?!\s*(?:@|\*|\d+)\s*\])|\w+:(?![-+=?]|\s*\d+(?::\s*\d+)?\s*\})|\w+@[PQEAaKk])/
/** An assignment to a subscript that is not a number: the subscript is read as arithmetic. */
const SUBSCRIPT_ASSIGNMENT = /^[A-Za-z_]\w*\[(?!\d+\])[^\]]+\]\+?=/

/** A statement that a substitution inside it sits in, paused where the substitution began. */
interface Ancestor {
	/** The words so far, the last one the word the substitution is part of (may be empty). */
	words: string[]
	/** The substitution is a process substitution (`<( )`, `>( )`). */
	psub: boolean
	/** A process substitution that is the target of a redirection operator (`< <( )`). */
	afterRedirect: boolean
}

interface StatementWords {
	words: string[]
	/** The value would join the last word, which is not finished (an open quote counts). */
	mid: boolean
	/** The statements around the one the value is in, innermost last. */
	ancestors: Ancestor[]
}

/**
 * The words of the statement the end of `prefix` sits in, quotes removed. With `collect`,
 * every statement of the text is handed to it as well, each as its words.
 */
function statementWordsAt(prefix: string, collect?: string[][]): StatementWords {
	interface Frame {
		words: string[]
		cur: string
		has: boolean
		double: boolean
		sub: boolean
		psub: boolean
		ancestor?: Ancestor
	}
	const fresh = (sub: boolean, psub = false, ancestor?: Ancestor): Frame => ({
		words: [],
		cur: '',
		has: false,
		double: false,
		sub,
		psub,
		ancestor,
	})
	const stack: Frame[] = [fresh(false)]
	let single = false
	const top = (): Frame => stack[stack.length - 1] as Frame
	const endWord = (f: Frame): void => {
		if (f.has || f.cur !== '') f.words.push(f.cur)
		f.cur = ''
		f.has = false
	}
	const reset = (f: Frame): void => {
		if (collect !== undefined && f.words.length > 0) collect.push(f.words)
		f.words = []
	}
	const open = (f: Frame, psub: boolean): void => {
		const cur = psub ? f.cur.replace(/\d*[<>]$/, '') : f.cur
		const finished = f.words[f.words.length - 1] ?? ''
		stack.push(
			fresh(true, psub, {
				words: [...f.words, cur],
				psub,
				afterRedirect: psub && REDIRECTION_OPERATOR.test(finished),
			}),
		)
	}
	const close = (): void => {
		const child = stack.pop() as Frame
		const parent = top()
		if (child.psub) parent.cur = parent.cur.replace(/\d*[<>]$/, '')
		parent.cur += child.psub ? '' : ''
		parent.has = true
	}
	for (let i = 0; i < prefix.length; i++) {
		const c = prefix[i] as string
		const f = top()
		if (single) {
			if (c === "'") single = false
			else f.cur += c
			continue
		}
		if (c === '\\') {
			f.cur += prefix[i + 1] ?? ''
			f.has = true
			i += 1
			continue
		}
		if (c === '`') {
			const end = prefix.indexOf('`', i + 1)
			f.cur += ''
			f.has = true
			if (end === -1) break
			i = end
			continue
		}
		if (c === '$' && prefix[i + 1] === '(') {
			if (prefix[i + 2] === '(') {
				// Arithmetic: one computed word, unless it is still open.
				let depth = 0
				let end = -1
				for (let j = i + 2; j < prefix.length; j++) {
					if (prefix[j] === '(') depth += 1
					else if (prefix[j] === ')') {
						depth -= 1
						if (depth === 0) {
							end = j
							break
						}
					}
				}
				if (end === -1) break
				if (prefix[end + 1] === ')') {
					f.cur += ''
					f.has = true
					i = end + 1
					continue
				}
			}
			open(f, false)
			i += 1
			continue
		}
		if (f.double) {
			if (c === '"') f.double = false
			else f.cur += c
			continue
		}
		if (c === "'") {
			single = true
			f.has = true
			continue
		}
		if (c === '"') {
			f.double = true
			f.has = true
			continue
		}
		if (/\s/.test(c)) {
			endWord(f)
			if (c === '\n') reset(f)
			continue
		}
		// `>&2`, `2>&1`, `&>f` and `<&3` are redirections, not a statement break.
		if (c === '&' && (prefix[i - 1] === '>' || prefix[i - 1] === '<' || prefix[i + 1] === '>')) {
			f.cur += c
			continue
		}
		if (c === ';' || c === '|' || c === '&') {
			endWord(f)
			reset(f)
			continue
		}
		if (c === '(') {
			if (/^\d*[<>]$/.test(f.cur) && !f.has) {
				open(f, true)
			} else if (f.cur === '' && !f.has) {
				reset(f)
				if (prefix[i + 1] === '(') {
					f.words = ['((']
					i += 1
				}
			} else f.cur += c
			continue
		}
		if (c === ')') {
			if (f.sub && stack.length > 1) {
				endWord(f)
				reset(f)
				close()
			} else {
				endWord(f)
				reset(f)
			}
			continue
		}
		f.cur += c
	}
	if (collect !== undefined) {
		for (const frame of stack) {
			endWord(frame)
			if (frame.words.length > 0) collect.push(frame.words)
		}
	}
	const f = top()
	const words = [...f.words]
	const mid = f.has || f.cur !== '' || single
	if (mid) words.push(f.cur)
	const ancestors = stack.slice(1).map((frame) => frame.ancestor as Ancestor)
	return { words, mid, ancestors }
}

interface Regions {
	/** A subscript (`a[`, `arr=([`, `$[`) is still open. */
	subscript: boolean
	/** Where an unclosed `[[` starts, or -1. */
	doubleBracketAt: number
	/** An arithmetic command (`((`, `for ((`) is still open. */
	arithmetic: boolean
}

/**
 * Where the end of `prefix` sits in a bracketed region the shell reads as an
 * expression: a subscript, a `[[ ... ]]` test, a `(( ... ))` command. A `[`
 * inside quotes is text, except `$[`; every other `[` that follows a name, a
 * parenthesis, or sits in an array initialiser opens a subscript, whatever
 * space follows it.
 */
function regionsAt(prefix: string): Regions {
	let single = false
	// Double quotes and the `$( )` opened inside them, innermost last.
	const quotes: Array<{ kind: 'dq' } | { kind: 'sub'; parens: number }> = []
	const inDouble = (): boolean => quotes[quotes.length - 1]?.kind === 'dq'
	let open = 0
	let doubleBracketAt = -1
	let arithmetic = false
	let arithmeticDepth = 0
	let wordStart = true
	const parens: boolean[] = []
	for (let i = 0; i < prefix.length; i++) {
		const c = prefix[i] as string
		const prev = prefix[i - 1] ?? ''
		if (single) {
			if (c === "'") single = false
			continue
		}
		if (c === '\\') {
			i += 1
			wordStart = false
			continue
		}
		if (inDouble()) {
			if (c === '"') quotes.pop()
			else if (c === '$' && prefix[i + 1] === '[') {
				open += 1
				i += 1
			} else if (c === '$' && prefix[i + 1] === '(') {
				quotes.push({ kind: 'sub', parens: parens.length })
				parens.push(false)
				i += 1
				wordStart = true
			}
			continue
		}
		if (c === "'") {
			single = true
			wordStart = false
			continue
		}
		if (c === '"') {
			quotes.push({ kind: 'dq' })
			wordStart = false
			continue
		}
		if (arithmetic) {
			if (c === '(') arithmeticDepth += 1
			else if (c === ')') {
				if (arithmeticDepth > 0) arithmeticDepth -= 1
				else if (prefix[i + 1] === ')') {
					arithmetic = false
					i += 1
				}
			}
			continue
		}
		if (c === '$' && prefix[i + 1] === '[') {
			open += 1
			i += 1
			wordStart = false
			continue
		}
		if (c === '(') {
			if (prefix[i + 1] === '(' && prev !== '$') {
				arithmetic = true
				arithmeticDepth = 0
				i += 1
			} else parens.push(prev === '=')
			wordStart = true
			continue
		}
		if (c === ')') {
			parens.pop()
			const frame = quotes[quotes.length - 1]
			if (frame?.kind === 'sub' && frame.parens === parens.length) quotes.pop()
			wordStart = false
			continue
		}
		if (c === '[') {
			if (open > 0) open += 1
			else if (prefix[i + 1] === '[' && wordStart && /\s/.test(prefix[i + 2] ?? ' ')) {
				if (doubleBracketAt === -1) doubleBracketAt = i
				i += 1
			} else if (/[\w)\]]/.test(prev) || (wordStart && parens[parens.length - 1] === true))
				open += 1
			wordStart = false
			continue
		}
		if (c === ']') {
			if (
				doubleBracketAt !== -1 &&
				prefix[i + 1] === ']' &&
				wordStart &&
				/[\s;|&)]/.test(prefix[i + 2] ?? ' ')
			) {
				doubleBracketAt = -1
				i += 1
			} else if (open > 0) open -= 1
			wordStart = false
			continue
		}
		wordStart = /[\s;|&(]/.test(c)
	}
	return { subscript: open > 0, doubleBracketAt, arithmetic }
}

/** The name of a command word: its path stripped. */
function baseName(word: string): string {
	return word.slice(word.lastIndexOf('/') + 1)
}

/** A command word that is not a literal name: it holds an expansion, or a glob that picks the program. */
function unknownWord(name: string): boolean {
	return DYNAMIC_WORD.test(name) || (name !== '[' && name !== '[[' && GLOB_WORD.test(name))
}

interface CommandPosition {
	/** Where the command word is. */
	at: number
	/** Where the first program that starts another command is, or -1. */
	wrapper: number
}

/** Where the command word of `words` is, past assignments, redirections, wrappers and their options. */
function commandIndex(words: readonly string[]): CommandPosition {
	let at = 0
	let wrapper = -1
	while (at < words.length) {
		const w = words[at] as string
		if (REDIRECTION_OPERATOR.test(w)) {
			at += 2
			continue
		}
		if (REDIRECTION_WORD.test(w) || ASSIGNMENT_WORD.test(w)) {
			at += 1
			continue
		}
		const base = baseName(w)
		if (base === 'function') {
			// `function name {`: the name is not a command.
			at += 2
			if (words[at] === '()') at += 1
			continue
		}
		if (!COMMAND_WRAPPERS.has(base)) break
		if (!SYNTAX_PREFIXES.has(base) && wrapper === -1) wrapper = at
		at += 1
		// `coproc NAME { ... }`: the name is not a command.
		if (base === 'coproc' && words[at + 1] === '{') at += 1
		const takes = WRAPPER_OPTION_ARGS[base] ?? []
		while (at < words.length && /^-/.test(words[at] as string)) {
			const option = words[at] as string
			at += 1
			if (takes.includes(option) && at < words.length) at += 1
		}
		if (base === 'timeout' && /^\d[\d.]*[smhd]?$/.test(words[at] ?? '')) at += 1
	}
	const command = words[at]
	if (wrapper === -1 && command !== undefined && OTHER_WRAPPERS.has(baseName(command))) wrapper = at
	return { at, wrapper }
}

/**
 * Whether the words after a shell's name, with a value to follow (joining the last word
 * when `mid`), make the value the command string of the shell: `-c` seen among the
 * options (which end at the first operand or `--`, `-o` and `-O` taking a word), and no
 * operand yet before the value.
 */
function shellRunsValueAsScript(rest: readonly string[], mid: boolean): boolean {
	let sawCommand = false
	let i = 0
	for (; i < rest.length; i++) {
		const w = rest[i] as string
		if (w === '--') {
			i += 1
			break
		}
		if (!/^[-+]./.test(w)) break
		if (COMMAND_STRING_FLAG.test(w)) sawCommand = true
		if (/^(?:[-+][a-zA-Z]*[oO]|--rcfile|--init-file)$/.test(w)) i += 1
	}
	if (!sawCommand) return false
	const operands = Math.max(0, rest.length - i)
	return operands - (mid ? 1 : 0) <= 0
}

/** The same for a program that runs a `-c` string like a shell, whose options may follow an operand. */
function runnerRunsValueAsScript(rest: readonly string[], mid: boolean): boolean {
	const flag = rest.findIndex((w) => COMMAND_STRING_FLAG.test(w))
	if (flag === -1) return false
	return rest.length - flag - 1 - (mid ? 1 : 0) <= 0
}

/** Whether a shell-like name, its words after it, and a value to follow, make the value a script. */
function runsValueAsScript(name: string, rest: readonly string[], mid: boolean): boolean {
	if (rest.some((w) => w === '<<<' || w.includes(''))) return true
	return STRING_RUNNERS.has(name)
		? runnerRunsValueAsScript(rest, mid)
		: shellRunsValueAsScript(rest, mid)
}

/**
 * Whether, after a wrapper program, a later word is a shell or a command that reads a
 * string again and the value would be its script. The wrapper's own options and their
 * arguments are not told apart: every later word is looked at.
 */
function wrappedRereads(words: readonly string[], wrapper: number, mid: boolean): boolean {
	let from = wrapper + 1
	if (baseName(words[wrapper] as string) === 'find') {
		const exec = words.findIndex((w, k) => k > wrapper && /^-(?:exec|execdir|ok|okdir)$/.test(w))
		if (exec === -1) return false
		from = exec + 1
	}
	for (let k = from; k < words.length; k++) {
		const name = baseName(words[k] as string)
		if (SHELL_NAMES.has(name) || STRING_RUNNERS.has(name) || unknownWord(name)) {
			if (runsValueAsScript(name, words.slice(k + 1), mid)) return true
			continue
		}
		if (REREAD_AFTER_WRAPPER.has(name) || REREAD_PROGRAMS.has(name)) return true
	}
	return false
}

/**
 * Whether the pipeline stage a value feeds, in the rest of its command, ends in a shell that
 * reads its input as commands (`| sh`, `| bash -s`).
 */
function feedsShell(suffix: string): boolean {
	const stage = suffix.split(/\n|;|&&|\|\||\)/)[0] ?? ''
	const stages = stage.split(/\|&?/).slice(1)
	for (const piece of stages) {
		const { words } = statementWordsAt(piece)
		const at = commandIndex(words).at
		const command = words[at]
		if (command === undefined) continue
		const isShell = SHELL_NAMES.has(baseName(command)) || unknownWord(baseName(command))
		if (!isShell) continue
		const args = words.slice(at + 1)
		if (args.some((w) => COMMAND_STRING_FLAG.test(w))) continue
		if (args.some((w) => /^-[a-zA-Z]*s/.test(w)) || args.every((w) => w.startsWith('-')))
			return true
	}
	return false
}

/** Whether a `mapfile` or `readarray` with these words would read the value as its callback or array name. */
function mapfileTakesValue(rest: readonly string[], mid: boolean): boolean {
	let operands = 0
	for (let i = 0; i < rest.length; i++) {
		const w = rest[i] as string
		if (/^-/.test(w)) {
			if (/^-[a-zA-Z]*[Cc]/.test(w)) return true
			if (/^-[dnOsu]$/.test(w)) i += 1
			continue
		}
		operands += 1
	}
	return operands - (mid ? 1 : 0) <= 0
}

/**
 * Whether a value at the end of `prefix` would sit, in the statement made of `words`
 * (`mid`: the value joins its last word), where the shell reads a word again: the first
 * word is not a literal, it evaluates its arguments (`trap`, `eval`, `let`, `source`, `.`,
 * a shell run with `-c`, `printf -v`, `read` names, `[ -v`), it takes names (`declare`,
 * `unset`, `export` in the name position), or the value is assigned to a variable the
 * shell evaluates.
 */
function statementRereads(
	words: readonly string[],
	mid: boolean,
	prefix: string,
	suffix: string,
): boolean {
	const last = mid ? (words[words.length - 1] as string) : undefined
	if (last !== undefined && EXPANDED_VARIABLES.test(last)) return true
	if (
		last !== undefined &&
		ASSIGNMENT_WORD.test(last) &&
		(EVALUATES_LATER.test(suffix) || /\b(?:declare|typeset|integer|local)\s+-\w*i/.test(prefix))
	)
		return true
	for (let i = 0; i < words.length; i++) {
		if (
			/^env$/.test(baseName(words[i] as string)) &&
			/^(-[a-zA-Z]*S|--split-string)/.test(words[i + 1] ?? '')
		)
			return true
	}
	const { at, wrapper } = commandIndex(words)
	// The value itself is the program to run (`env $ARGUMENTS`, `sudo $ARGUMENTS`,
	// `xargs $ARGUMENTS`, or a bare `$ARGUMENTS`): quoting it still lets it choose the program.
	if (mid ? at === words.length - 1 : at >= words.length && wrapper !== -1) return true
	const first = words[at]
	if (first === undefined) return false
	const rest = words.slice(at + 1)
	const name = baseName(first)
	// A first word that is not a literal cannot be shown not to be `eval`, `trap` or a shell.
	if (unknownWord(name)) return true
	if (wrapper !== -1 && wrappedRereads(words, wrapper, mid)) return true
	if (!first.includes('/') && REREAD_BUILTINS.has(name)) {
		if (name !== 'mapfile' && name !== 'readarray') return true
		if (mapfileTakesValue(rest, mid)) return true
	}
	if (REREAD_PROGRAMS.has(name)) return true
	if (name === 'printf' && /^-v/.test(rest[0] ?? '')) {
		// Only the word after `-v` is a name; later words are printed.
		const attached = (rest[0] as string).length > 2
		if (mid && rest.length === 1) return true
		if (!attached && (mid ? rest.length === 2 : rest.length === 1)) return true
	}
	if ((name === 'compgen' || name === 'complete') && rest.some((w) => /^-[a-zA-Z]*[CFW]/.test(w)))
		return true
	if (name === 'read') {
		// Every operand of `read` is a name, which the shell reads with its subscript; the
		// word after a redirection is a file.
		const redirectTarget =
			last !== undefined
				? REDIRECTION_WORD.test(last)
				: REDIRECTION_OPERATOR.test(words[words.length - 1] ?? '')
		if (!redirectTarget && !last?.startsWith('-')) return true
	}
	if ((name === '[' || name === 'test') && rest.some((w) => w === '-v' || w === '-R')) return true
	if (NAME_BUILTINS.has(name)) {
		if (rest.some((w) => /^-[a-zA-Z]*[inI]/.test(w))) return true
		// Where a value follows `=` it is a value; anywhere else it is a name.
		if (last === undefined || !last.includes('=')) return true
	}
	// A shell, or a program that runs a string like one, handed the value as its command string.
	if (SHELL_NAMES.has(name) || STRING_RUNNERS.has(name)) {
		if (runsValueAsScript(name, rest, mid)) return true
	}
	return false
}

/** Whether a statement, wherever it is, reads a variable it is given as shell text, a subscript or a name. */
function statementIsSink(words: readonly string[]): boolean {
	if (words.some((w) => SUBSCRIPT_ASSIGNMENT.test(w))) return true
	if (words[0] === '((') return true
	const { at, wrapper } = commandIndex(words)
	const first = words[at]
	if (first === undefined) return false
	const rest = words.slice(at + 1)
	const name = baseName(first)
	const computed = (w: string | undefined): boolean => w !== undefined && COMPUTED_WORD.test(w)
	if (wrapper !== -1) {
		for (let k = wrapper + 1; k < words.length; k++) {
			const n = baseName(words[k] as string)
			if (SHELL_NAMES.has(n) || STRING_RUNNERS.has(n) || REREAD_AFTER_WRAPPER.has(n)) return true
		}
	}
	if (!first.includes('/') && (name === 'source' || name === '.')) {
		return rest.some((w) => computed(w) || /^\/dev\//.test(w) || w === '-')
	}
	if (!first.includes('/') && (name === 'eval' || name === 'trap' || name === 'let')) {
		return rest.some((w) => computed(w))
	}
	if (SHELL_NAMES.has(name) || STRING_RUNNERS.has(name)) {
		let sawCommand = false
		let sawStdin = false
		let i = 0
		for (; i < rest.length; i++) {
			const w = rest[i] as string
			if (w === '--') {
				i += 1
				break
			}
			if (!/^[-+]./.test(w)) break
			if (COMMAND_STRING_FLAG.test(w)) sawCommand = true
			if (/^-[a-zA-Z]*s/.test(w)) sawStdin = true
			if (/^(?:[-+][a-zA-Z]*[oO]|--rcfile|--init-file)$/.test(w)) i += 1
		}
		const operand = rest[i]
		if (sawCommand) return operand === undefined || computed(operand)
		return sawStdin || operand === undefined || operand === '-' || /^\/dev\//.test(operand)
	}
	if (name === 'printf' && /^-v/.test(rest[0] ?? '')) return computed(rest[0]) || computed(rest[1])
	if (
		NAME_BUILTINS.has(name) ||
		name === 'unset' ||
		name === 'getopts' ||
		name === 'read' ||
		name === 'mapfile' ||
		name === 'readarray' ||
		name === 'compgen' ||
		name === 'complete' ||
		name === 'alias'
	) {
		// A name reference or integer reads the whole value as a name or arithmetic.
		if (rest.some((w) => /^-[a-zA-Z]*[inI]/.test(w)) && rest.some((w) => computed(w))) return true
		return rest.some((w) => computed((w.split('=')[0] as string) || undefined))
	}
	if ((name === '[' || name === 'test') && rest.some((w) => w === '-v' || w === '-R'))
		return rest.some((w) => computed(w))
	return false
}

/** Whether a statement runs something from a file or a shell: where a value written to a file would be read as commands. */
function statementRunsFile(words: readonly string[]): boolean {
	const { at } = commandIndex(words)
	const first = words[at]
	if (first === undefined) return false
	const name = baseName(first)
	return (
		SHELL_NAMES.has(name) ||
		STRING_RUNNERS.has(name) ||
		name === 'source' ||
		name === '.' ||
		name === 'chmod' ||
		name === 'exec'
	)
}

/** How a value goes on from where it sits: into a variable, a pipe, an input word or a file. */
interface Flow {
	data: boolean
	file: boolean
}

function flowOf(
	frames: ReadonlyArray<{ words: readonly string[]; mid: boolean }>,
	suffix: string,
): Flow {
	const flow: Flow = { data: false, file: false }
	for (const { words, mid } of frames) {
		const last = mid ? words[words.length - 1] : undefined
		if (last !== undefined && ASSIGNMENT_WORD.test(last)) flow.data = true
		if (words.some((w) => /^[A-Za-z_]\w*\+?=\(/.test(w))) flow.data = true
		const finished = words[(mid ? words.length - 1 : words.length) - 1]
		if (finished !== undefined && /^<<<$/.test(finished)) flow.data = true
		if (last !== undefined && /^<<</.test(last)) flow.data = true
		const { at } = commandIndex(words)
		const name = baseName(words[at] ?? '')
		if (name === 'set' || name === 'select' || (name === 'for' && words.includes('in')))
			flow.data = true
		if (name === 'tee' || words.some((w) => /^\d*>>?(?!&)/.test(w) && !/^\d*>&/.test(w)))
			flow.file = true
	}
	const stage = suffix.split(/\n|;|&&|\|\||\)/)[0] ?? ''
	if (/\|/.test(stage)) flow.data = true
	if (/(?:^|[^\d&>])>>?\s*[^&\s]/.test(stage) || /\btee\b/.test(stage)) flow.file = true
	return flow
}

/**
 * Whether the rest of a command, where a value has gone into a variable or a stream,
 * reads a variable as shell text, a name, a subscript, an offset or arithmetic.
 */
function rereadsLater(whole: string, suffix: string, flow: Flow): boolean {
	const statements: string[][] = []
	statementWordsAt(whole, statements)
	if (flow.data) {
		if (EVALUATES_LATER.test(suffix) || PARAM_REREAD.test(whole)) return true
		if (statements.some(statementIsSink)) return true
	}
	if (flow.file && statements.some(statementRunsFile)) return true
	return false
}

/**
 * Whether a value at the end of `rawPrefix` (with `rawSuffix` the rest of the same command)
 * would sit where the shell reads a word again: a subscript that is still open
 * (`a[`, `a[ `, `arr=( [`, `$[`), an arithmetic command or a `[[` test with an arithmetic
 * operator, a command that evaluates its arguments (`trap`, `eval`, `let`, `source`, `.`,
 * a shell run with `-c` however many options come first, `printf -v`, `read` names, `[ -v`),
 * one that takes names (`declare`, `unset`, `export` in the name position), a first word
 * that is not a literal, a wrapper in front of any of these, a shell that reads the value
 * from a pipe, an alias, or a variable the value was put into that is evaluated later.
 * Quoting cannot make a value data there, so the load is refused.
 *
 * Both texts are the command as {@link canonicalize} read it.
 */
function rereadsAt(prefix: string, suffix: string): boolean {
	const regions = regionsAt(prefix)
	if (regions.subscript || regions.arithmetic) return true
	if (regions.doubleBracketAt !== -1) {
		const close = suffix.search(/\s\]\]/)
		const region =
			prefix.slice(regions.doubleBracketAt) + (close === -1 ? suffix : suffix.slice(0, close))
		if (ARITHMETIC_TEST.test(region)) return true
	}
	const whole = `${prefix}x${suffix}`
	// An alias is expanded as a command word, so any word may be a re-reading builtin.
	if (/expand_aliases/.test(whole)) return true
	if (feedsShell(suffix)) return true
	const state = statementWordsAt(prefix)
	if (statementRereads(state.words, state.mid, prefix, suffix)) return true
	for (const ancestor of state.ancestors) {
		const { at } = commandIndex(ancestor.words)
		const name = baseName(ancestor.words[at] ?? '')
		if (ancestor.psub && ancestor.afterRedirect) {
			// `sh < <( ... )` reads the output as commands; any other program reads it as data.
			if (SHELL_NAMES.has(name) || unknownWord(name)) return true
			continue
		}
		if (ancestor.psub && SHELL_NAMES.has(name)) return true
		if (statementRereads(ancestor.words, true, prefix, suffix)) return true
	}
	const flow = flowOf(
		[
			{ words: state.words, mid: state.mid },
			...state.ancestors.map((a) => ({ words: a.words, mid: true })),
		],
		suffix,
	)
	return (flow.data || flow.file) && rereadsLater(whole, suffix, flow)
}

/**
 * Whether the command text defines a shell function (`name() { ... }`, `name ( )`,
 * `function name { ... }`). A function can hand its argument to `trap`, `declare -i`,
 * arithmetic or `eval` where this reader cannot follow it, so a value in any command that
 * defines one is refused. Text that merely looks like a definition inside quotes is
 * refused too: the quotes are not read, so a definition can never be hidden behind them.
 */
function definesFunction(whole: string): boolean {
	return (
		/(?:^|[;&|(){}\n]|\b(?:then|do|else)\b)\s*function\s+[^\s;&|(){}<>]/.test(whole) ||
		/[^\s;&|(){}<>$=`]\s*\(\s*\)/.test(whole)
	)
}

/** One word as the shell reads it literally. */
function shellQuoteWord(word: string): string {
	return `'${word.replaceAll("'", "'\\''")}'`
}

/**
 * The words a typed value holds, read as a person typed them: spaces separate,
 * a quote groups, a backslash keeps the next character. A quote that is never
 * closed is an ordinary character.
 */
function typedWords(value: string): string[] {
	const words: string[] = []
	let current = ''
	let inWord = false
	for (let i = 0; i < value.length; i++) {
		const c = value[i] as string
		if (/\s/.test(c)) {
			if (inWord) words.push(current)
			current = ''
			inWord = false
			continue
		}
		inWord = true
		if (c === '\\' && i + 1 < value.length) {
			current += value[i + 1]
			i += 1
			continue
		}
		if (c === "'" || c === '"') {
			let j = i + 1
			let body = ''
			let closed = false
			for (; j < value.length; j++) {
				const d = value[j] as string
				if (c === '"' && d === '\\' && (value[j + 1] === '"' || value[j + 1] === '\\')) {
					body += value[j + 1]
					j += 1
					continue
				}
				if (d === c) {
					closed = true
					break
				}
				body += d
			}
			if (closed) {
				current += body
				i = j
				continue
			}
		}
		current += c
	}
	if (inWord) words.push(current)
	return words
}

/**
 * A value as the text of a command holds it, so the shell reads it as data:
 *
 * - outside quotes each word of the value becomes one single-quoted word, so a
 *   value of `-n 5` is still two arguments while `;`, `|`, `&`, `$(`, a
 *   backtick, a redirection, a newline and `#` are plain characters;
 * - inside single or double quotes the value is escaped for that quote and
 *   stays one piece.
 *
 * A value with a backtick cannot go into a command at all (the backtick would
 * end the command where it is read), and neither can one where no quoting
 * holds (a here-document, `${...}`): the load is refused.
 */
function quoteForCommand(
	value: string,
	prefix: string,
	dialect: ShellDialect,
	whole = false,
	suffix = '',
): string {
	if (dialect === 'cmd') {
		// No quoting here is known to hold in the Windows command interpreter, so only words
		// made of characters it reads literally go in.
		const words = whole ? [value] : typedWords(value)
		if (words.every((word) => /^[\w.\\/:=+,@-]+$/.test(word))) return words.join(' ')
		throw new InlineShellError(
			'A value given to this skill or command has characters that cannot be put safely inside a command for the Windows command interpreter, so it was not loaded.',
			'injection',
		)
	}
	// Digits are one inert word wherever they stand, arithmetic and subscripts included:
	// nothing in them is shell syntax. Only a `$` or a backslash right before would join them.
	if (/^[0-9]+$/.test(value) && !/[$\\]$/.test(prefix)) return value
	const command = canonicalize(prefix, suffix)
	if (command.refuse) {
		throw new InlineShellError(
			'A value given to this skill or command would land in a shell command whose quotes, here-documents or groups cannot be read with certainty, so it was not loaded.',
			'injection',
		)
	}
	const context = shellContextAt(command.prefix)
	if (context === 'unsafe' || value.includes('`')) {
		throw new InlineShellError(
			context === 'unsafe'
				? 'A value given to this skill or command would land inside a here-document, a ${...} or arithmetic expansion, or right after a bare $ of a shell command, where it cannot be quoted, so it was not loaded.'
				: 'A value given to this skill or command contains a backtick, which cannot be put inside a shell command, so it was not loaded.',
			'injection',
		)
	}
	if (definesFunction(`${command.prefix}x${command.suffix}`)) {
		throw new InlineShellError(
			'A value given to this skill or command would land in a shell command that defines a shell function, which could hand the value to the shell to read again as code, so it was not loaded. Move the value out of the command that defines the function, or write the template without a function.',
			'injection',
		)
	}
	if (rereadsAt(command.prefix, command.suffix)) {
		throw new InlineShellError(
			'A value given to this skill or command would land where the shell reads it again as a command, a subscript or arithmetic (trap, eval, a subscript, a shell run with -c and the like), where it cannot be made safe, so it was not loaded.',
			'injection',
		)
	}
	if (context === 'single') return value.replaceAll("'", "'\\''")
	if (context === 'double') return value.replace(/[\\"$]/g, '\\$&')
	// A value that is already one word (a positional argument) stays one argument, even
	// when it holds spaces; the whole text a person typed is read back into its words.
	return whole ? shellQuoteWord(value) : typedWords(value).map(shellQuoteWord).join(' ')
}

/**
 * What a {@link PlaceholderReader} found at a position of the template: a token whose
 * value goes in (`whole` when the value is one word), or text that stands for itself
 * and replaces `length` characters of the template.
 */
export type PlaceholderRead =
	| { readonly kind: 'value'; readonly token: string; readonly whole?: boolean }
	| { readonly kind: 'literal'; readonly text: string; readonly length: number }

/** Reads the placeholder that starts at `at`, or answers `undefined` when none does. */
export type PlaceholderReader = (text: string, at: number) => PlaceholderRead | undefined

interface Occurrence {
	readonly whole: boolean
	readonly token: string
	/** Where the value goes in the neutral text. */
	readonly at: number
	readonly before: string
	readonly after: string
}

/**
 * Put values into a template, each escaped, and prove no value added a
 * command. `values` maps the token written in the text (`$ARGUMENTS`) to its
 * value.
 *
 * A value outside a command is rewritten so that no shape of it begins one
 * ({@link escapeInlineShell}). A value inside a command is quoted so the shell
 * reads it as data ({@link quoteForCommand}), by where it sits: a person's
 * `-n 5` stays two arguments, and `x; touch f #` stays words of an argument
 * list. Throws {@link InlineShellError} when a value cannot be made safe, or the
 * substituted text does not hold exactly the template's commands, in order.
 */
export function substituteEscaped(
	template: string,
	values: Readonly<Record<string, string>>,
	options: { readonly dialect?: ShellDialect; readonly reader?: PlaceholderReader } = {},
): string {
	const normalized = normalizeInlineShellText(template)
	const tokens = Object.keys(values).filter((token) => token.length > 0)
	if (tokens.length === 0 && options.reader === undefined) return normalized
	// Longest first, so `$ARGUMENTS_X` is never read as `$ARGUMENTS` plus a tail.
	tokens.sort((a, b) => b.length - a.length)
	const read: PlaceholderReader =
		options.reader ??
		((text, at) => {
			const token = tokens.find((candidate) => text.startsWith(candidate, at))
			return token === undefined ? undefined : { kind: 'value', token }
		})
	// The template with a word where each value goes: the commands the author wrote.
	let neutral = ''
	const pieces: Array<string | Occurrence> = []
	let text = ''
	let i = 0
	while (i < normalized.length) {
		const found = read(normalized, i)
		if (found === undefined) {
			text += normalized[i]
			neutral += normalized[i]
			i += 1
			continue
		}
		if (found.kind === 'literal') {
			text += found.text
			neutral += found.text
			i += found.length
			continue
		}
		const token = found.token
		if (text !== '') pieces.push(text)
		text = ''
		pieces.push({
			whole: found.whole === true,
			token,
			at: neutral.length,
			before: normalized[i - 1] ?? '',
			after: normalized[i + token.length] ?? '',
		})
		neutral += 'x'
		i += token.length
	}
	if (text !== '') pieces.push(text)
	const markers = findInlineShell(neutral)
	const commandAt = (at: number): { from: number; end: number } | undefined => {
		const marker = markers.find((m) => m.start <= at && at < m.end)
		if (marker === undefined) return undefined
		return marker.kind === 'inline'
			? { from: marker.start + 2, end: marker.end - 1 }
			: {
					from: neutral.indexOf('\n', marker.start) + 1,
					// Up to the line that closes the fence, which is not part of the command.
					end: marker.start + marker.raw.lastIndexOf('\n'),
				}
	}
	let out = ''
	// Where each value landed: its place in the neutral text (one character wide) and in the output.
	const landed: Array<{ at: number; outAt: number; length: number }> = []
	for (const piece of pieces) {
		if (typeof piece === 'string') {
			out += piece
			continue
		}
		const value = values[piece.token] as string
		const span = commandAt(piece.at)
		const from = span?.from
		const put =
			from === undefined || span === undefined
				? escapeBetween(value, piece.before, piece.after)
				: quoteForCommand(
						value,
						neutral.slice(from, piece.at),
						options.dialect ?? hostCommandShell().dialect,
						piece.whole,
						neutral.slice(piece.at + 1, span.end),
					)
		landed.push({ at: piece.at, outAt: out.length, length: put.length })
		out += put
	}
	// A neutral offset (a marker's edge) in the output text.
	const inOutput = (at: number): number => {
		let shift = 0
		for (const place of landed) {
			if (place.at >= at) break
			shift += place.length - 1
		}
		return at + shift
	}
	// The commands the author wrote, values quoted in, are what must be there: the same
	// ones, in the same order. A count would let a value that masks one command and
	// creates another through.
	const expected = markers.map(
		(m) => `${m.kind}\u0000${out.slice(inOutput(m.start), inOutput(m.end))}`,
	)
	const found = findInlineShell(out).map((m) => `${m.kind}\u0000${m.raw}`)
	if (expected.length !== found.length || expected.some((raw, index) => raw !== found[index])) {
		throw new InlineShellError(
			'A value given to this skill or command contains text that would start a shell command, so it was not loaded.',
			'injection',
		)
	}
	return out
}

export const SHELL_OFF_PLACEHOLDER =
	'[shell commands are turned off (disableSkillShellExecution), so this command was not run]'
export const SHELL_REMOTE_PLACEHOLDER =
	'[shell commands are not run in text that comes from a tool server or another remote source, so this command was not run]'
export const SHELL_UNTRUSTED_PLACEHOLDER =
	'[shell commands are not run until this folder is trusted, so this command was not run]'

export const SHELL_PRELOAD_PLACEHOLDER =
	'[shell commands in a skill preloaded into an agent are not run when the agent is set up, so this command was not run]'

/** Why a command in this text may not run at all, before any is tried. */
export type InlineShellBlock = 'off' | 'remote' | 'untrusted' | 'preload'

const PLACEHOLDERS: Readonly<Record<InlineShellBlock, string>> = {
	off: SHELL_OFF_PLACEHOLDER,
	remote: SHELL_REMOTE_PLACEHOLDER,
	untrusted: SHELL_UNTRUSTED_PLACEHOLDER,
	preload: SHELL_PRELOAD_PLACEHOLDER,
}

/** What a hook said about one command. */
export type InlineShellHookVerdict =
	| { readonly kind: 'run'; readonly warning?: string }
	/** Not this command; the rest of the text loads. */
	| { readonly kind: 'refuse'; readonly reason?: string; readonly warning?: string }
	/** The whole load stops. */
	| { readonly kind: 'stop'; readonly reason: string }

/** How the host ended one command. */
export type InlineShellOutcome =
	/** The permission rules said no, or would have asked a person who is not there. */
	| { readonly kind: 'denied'; readonly reason: string }
	/**
	 * Not run here: the session's auto-mode reviewer judges only the commands the model
	 * runs itself, so the text asks the model to run this one in its own `bash` call and
	 * the load goes on. Only a host with a model to hand it to answers this.
	 */
	| { readonly kind: 'handoff' }
	/** The hook, which runs after permission and before the shell, refused or stopped. */
	| { readonly kind: 'hook'; readonly verdict: Exclude<InlineShellHookVerdict, { kind: 'run' }> }
	| {
			readonly kind: 'ran'
			readonly stdout: string
			readonly stderr: string
			/** Zero is success. `null` when the command did not report one. */
			readonly exitCode: number | null
			readonly interrupted?: boolean
	  }

export interface InlineShellHost {
	/**
	 * Run one command: check permission, then call `beforeRun`, then start it.
	 * `beforeRun` must be called exactly when the permission check has allowed
	 * the command and the command has not started, and a verdict other than
	 * `run` must end the call with `{ kind: 'hook', verdict }`.
	 */
	run(
		command: string,
		beforeRun: () => Promise<InlineShellHookVerdict>,
	): Promise<InlineShellOutcome>
}

export interface InlineShellOptions {
	readonly host: InlineShellHost
	/** The skill or command, for the line a warning names. */
	readonly commandName: string
	/** Set when no command may run; each is replaced by the matching placeholder. */
	readonly block?: InlineShellBlock
	/** Absent when no hook is attached for the event: nothing is asked. */
	readonly hook?: (command: string) => Promise<InlineShellHookVerdict>
	/** A line for the person, for a refused command and a warning from a hook. */
	readonly warn?: (line: string) => void
	readonly signal?: AbortSignal
}

/** `/name` for a line a person reads. */
function shown(name: string): string {
	return `/${name}`
}

function cut(text: string, max: number): string {
	const flat = text.replace(/\s+/g, ' ').trim()
	return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** A command as one short line: its first line, and how many more lines a fenced block holds. */
function commandLine(command: string): string {
	const lines = command
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line !== '')
	const head = cut(lines[0] ?? '', INLINE_SHELL_COMMAND_SHOWN_CHARS)
	const more = lines.length - 1
	return more > 0 ? `${head} (+${more} more line${more === 1 ? '' : 's'})` : head
}

/** Trimmed standard output, then a `[stderr]` block when there is any standard error. */
export function shapeShellOutput(stdout: string, stderr: string): string {
	const out = stdout.trim()
	const err = stderr.trim()
	if (err === '') return out
	return out === '' ? `[stderr]\n${err}` : `${out}\n[stderr]\n${err}`
}

/**
 * Run every command in `text` and put each one's output where it was written.
 *
 * Commands run one after another, in order. A load fails (throws
 * {@link InlineShellError}) on: more than 256 commands, a command over 32 KB,
 * more than 4 MB of output in all, a permission refusal, a non-zero exit, an
 * interrupt, or a hook's request to stop. A hook that refuses one command
 * leaves `[not run: blocked by hook: <reason>]` in its place and loads the rest.
 */
export async function expandInlineShell(
	text: string,
	options: InlineShellOptions,
): Promise<string> {
	const source = normalizeInlineShellText(text)
	const markers = findInlineShell(source)
	if (markers.length === 0) return source
	if (options.block !== undefined) {
		const placeholder = PLACEHOLDERS[options.block]
		return replaceMarkers(source, markers, () => placeholder)
	}
	if (markers.length > INLINE_SHELL_MAX_COMMANDS) {
		throw new InlineShellError(
			`${shown(options.commandName)} has ${markers.length} shell commands, and at most ${INLINE_SHELL_MAX_COMMANDS} may run while it loads.`,
			'limit',
		)
	}
	for (const marker of markers) {
		if (marker.command.length > INLINE_SHELL_MAX_COMMAND_CHARS) {
			throw new InlineShellError(
				`A shell command in ${shown(options.commandName)} is ${marker.command.length} characters, and at most ${INLINE_SHELL_MAX_COMMAND_CHARS} may run while it loads.`,
				'limit',
			)
		}
	}

	// A string is the text for that spot; a number is the place of a hand-off, whose note
	// is final once the count is known. Never a marker inside the text, which could collide.
	const replacements: (string | number)[] = []
	const handedOff: string[] = []
	let total = 0
	for (const marker of markers) {
		options.signal?.throwIfAborted()
		const pattern = commandLine(marker.command)
		const beforeRun = async (): Promise<InlineShellHookVerdict> => {
			if (options.hook === undefined) return { kind: 'run' }
			return options.hook(marker.command)
		}
		const outcome = await options.host.run(marker.command, beforeRun)
		if (outcome.kind === 'denied') {
			throw new InlineShellError(
				`Shell command permission check failed for pattern "${pattern}": ${outcome.reason}`,
				'permission',
			)
		}
		if (outcome.kind === 'handoff') {
			handedOff.push(marker.command)
			replacements.push(handedOff.length - 1)
			continue
		}
		if (outcome.kind === 'hook') {
			const verdict = outcome.verdict
			if (verdict.kind === 'stop') {
				throw new InlineShellError(
					`${shown(options.commandName)} was stopped by a hook: ${cut(verdict.reason, INLINE_SHELL_REASON_CHARS)}`,
					'stopped',
				)
			}
			const reason =
				verdict.reason === undefined || verdict.reason.trim() === ''
					? undefined
					: cut(verdict.reason, INLINE_SHELL_REASON_CHARS)
			if (verdict.warning) options.warn?.(verdict.warning)
			options.warn?.(
				`Not run in ${shown(options.commandName)}: ${pattern} (blocked by hook${reason ? `: ${reason}` : ''})`,
			)
			replacements.push(`[not run: blocked by hook${reason ? `: ${reason}` : ''}]`)
			continue
		}
		if (outcome.interrupted === true) {
			throw new InlineShellError(
				`Shell command interrupted for pattern "${pattern}": [Command interrupted]`,
				'interrupted',
			)
		}
		if (outcome.exitCode !== 0) {
			const output = shapeShellOutput(outcome.stdout, outcome.stderr)
			throw new InlineShellError(
				`Shell command failed for pattern "${pattern}": ${output === '' ? `exit code ${outcome.exitCode ?? 'unknown'}` : output}`,
				'failed',
			)
		}
		const shaped = shapeShellOutput(outcome.stdout, outcome.stderr)
		total += shaped.length
		if (total > INLINE_SHELL_MAX_OUTPUT_CHARS) {
			throw new InlineShellError(
				`The shell commands in ${shown(options.commandName)} printed more than ${INLINE_SHELL_MAX_OUTPUT_CHARS} characters in all, which is the most a load may take in.`,
				'limit',
			)
		}
		replacements.push(shaped)
	}
	let n = 0
	if (handedOff.length === 0) {
		return replaceMarkers(source, markers, () => replacements[n++] as string)
	}
	const { header, spot } = handOffNotes(handedOff)
	const body = replaceMarkers(source, markers, () => {
		const r = replacements[n++] as string | number
		return typeof r === 'number' ? spot(r) : r
	})
	return header === '' ? body : `${header}\n\n${body}`
}

/** A command as it is written in a hand-off note: in backticks, or fenced when it holds a backtick or a newline. */
function fenced(command: string): string {
	const longest = Math.max(0, ...(command.match(/`+/g) ?? []).map((run) => run.length))
	const fence = '`'.repeat(Math.max(3, longest + 1))
	return `${fence}\n${command}\n${fence}`
}

/**
 * The hand-off notes for the commands a model is asked to run itself. One command: its
 * note stands where the command was. Several: a short numbered list goes first (the
 * header), and each spot names its number.
 */
function handOffNotes(commands: readonly string[]): {
	header: string
	spot: (index: number) => string
} {
	const plain = (command: string) => !/[`\n]/.test(command)
	if (commands.length === 1) {
		const command = commands[0] as string
		const lead = '[run this first, exactly as written, with the bash tool and use its output:'
		const note = plain(command) ? `${lead} \`${command}\`]` : `${lead}]\n${fenced(command)}`
		return { header: '', spot: () => note }
	}
	const head = `[Run these ${commands.length} commands first, exactly as written, with the bash tool, and use their output where each is named below. Run them one per call.]`
	const list = commands.map((command, i) =>
		plain(command) ? `${i + 1}. \`${command}\`` : `${i + 1}.\n${fenced(command)}`,
	)
	return {
		header: [head, ...list].join('\n'),
		spot: (i) => {
			const command = commands[i] as string
			return plain(command)
				? `[output of command ${i + 1}, \`${command}\`]`
				: `[output of command ${i + 1}]`
		},
	}
}

function replaceMarkers(
	source: string,
	markers: readonly InlineShellMarker[],
	replacement: (marker: InlineShellMarker) => string,
): string {
	let out = ''
	let at = 0
	for (const marker of markers) {
		out += source.slice(at, marker.start) + replacement(marker)
		at = marker.end
	}
	return out + source.slice(at)
}

/**
 * Turn the text of a bash tool result into its two streams. The tool labels
 * them `STDOUT:` and `STDERR:`; a result with neither label is all standard
 * output, and `(no output)` is nothing.
 */
export function splitShellToolOutput(output: string): { stdout: string; stderr: string } {
	if (output === '(no output)') return { stdout: '', stderr: '' }
	if (output.startsWith('STDERR:\n'))
		return { stdout: '', stderr: output.slice('STDERR:\n'.length) }
	if (!output.startsWith('STDOUT:\n')) return { stdout: output, stderr: '' }
	const body = output.slice('STDOUT:\n'.length)
	const split = body.indexOf('\n\nSTDERR:\n')
	if (split === -1) return { stdout: body, stderr: '' }
	return { stdout: body.slice(0, split), stderr: body.slice(split + '\n\nSTDERR:\n'.length) }
}
