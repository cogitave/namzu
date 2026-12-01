/**
 * How a skill or a command file receives the text typed (or sent) after its name.
 *
 * The placeholders a body may hold:
 *
 * - `$ARGUMENTS`, the whole text;
 * - `$0`, `$1`, ... and `$ARGUMENTS[0]`, `$ARGUMENTS[1]`, ..., one word each, where
 *   the words are read the way a shell reads a command line (spaces separate, a
 *   quote groups, a backslash keeps the next character). A word that does not
 *   exist leaves its placeholder as written. `$1` right before a letter, digit or
 *   underscore (`$1st`) is not a placeholder.
 * - `\$ARGUMENTS` and `\$1` stand for the text itself, without the backslash.
 *
 * When the text holds none of them and arguments were given, the arguments are
 * appended as a last line, `ARGUMENTS: <value>`, so what was typed is never
 * dropped. That line is plain prompt text: when the body holds shell commands the
 * value goes through the same escaping as every other value, so it can neither
 * start a command nor hide one.
 */

import type { ShellDialect } from '../types/tool/index.js'
import {
	type PlaceholderRead,
	type PlaceholderReader,
	findInlineShell,
	normalizeInlineShellText,
	substituteEscaped,
} from './inline-shell.js'

/** Past this many characters the arguments are split on whitespace instead of read like a shell line. */
export const SKILL_ARGUMENTS_SHELL_READ_MAX_CHARS = 10_000

const ALL = '$ARGUMENTS'
/** Marks the line that carries arguments no placeholder took. */
export const SKILL_ARGUMENTS_LINE_LABEL = 'ARGUMENTS: '

/**
 * The words of the arguments. Whitespace separates them; single quotes keep
 * everything inside as it is; double quotes group, and a backslash inside them keeps
 * the quote from ending the group; outside quotes a backslash keeps the next
 * character. A quote that never closes, or a text over
 * {@link SKILL_ARGUMENTS_SHELL_READ_MAX_CHARS}, is read by plain whitespace instead.
 */
export function splitSkillArguments(input: string): string[] {
	const text = input.trim()
	if (text === '') return []
	const plain = (): string[] => text.split(/\s+/).filter((word) => word !== '')
	if (text.length > SKILL_ARGUMENTS_SHELL_READ_MAX_CHARS) return plain()
	const words: string[] = []
	let current = ''
	let inWord = false
	for (let i = 0; i < text.length; i++) {
		const c = text[i] as string
		if (/\s/.test(c)) {
			if (inWord) words.push(current)
			current = ''
			inWord = false
			continue
		}
		inWord = true
		if (c === '\\' && i + 1 < text.length) {
			current += text[i + 1]
			i += 1
			continue
		}
		if (c === "'" || c === '"') {
			let j = i + 1
			let closed = false
			for (; j < text.length; j++) {
				const d = text[j] as string
				if (c === '"' && d === '\\' && j + 1 < text.length) {
					j += 1
					continue
				}
				if (d === c) {
					closed = true
					break
				}
			}
			if (!closed) return plain()
			current += text.slice(i + 1, j)
			i = j
			continue
		}
		current += c
	}
	if (inWord) words.push(current)
	return words
}

const WORD_CHAR = /[A-Za-z0-9_]/

/** The placeholder reader for a body, given the words of its arguments. */
function readerFor(
	words: readonly string[],
	variables: Readonly<Record<string, string>>,
): PlaceholderReader {
	const names = Object.keys(variables)
		.filter((name) => name.length > 0)
		.sort((a, b) => b.length - a.length)
	return (text, at): PlaceholderRead | undefined => {
		const c = text[at]
		if (c === '\\') {
			// `\$ARGUMENTS` and `\$1` are the text itself, unless the backslash is itself escaped.
			if (text[at + 1] !== '$' || text[at - 1] === '\\') return undefined
			if (text.startsWith(ALL, at + 1) || /\d/.test(text[at + 2] ?? '')) {
				return { kind: 'literal', text: '$', length: 2 }
			}
			return undefined
		}
		if (c !== '$') return undefined
		if (text.startsWith(ALL, at)) {
			const subscriptAt = /\[(\d+)\]/y
			subscriptAt.lastIndex = at + ALL.length
			const subscript = subscriptAt.exec(text)
			// A subscript is never the whole text followed by brackets: a word that does not
			// exist leaves `$ARGUMENTS[7]` as written.
			if (subscript) {
				const written = `${ALL}${subscript[0]}`
				return words[Number(subscript[1])] === undefined
					? { kind: 'literal', text: written, length: written.length }
					: { kind: 'value', token: written, whole: true }
			}
			return { kind: 'value', token: ALL }
		}
		const digits = /^\d+/.exec(text.slice(at + 1, at + 25))
		if (digits) {
			const after = text[at + 1 + digits[0].length] ?? ''
			if (WORD_CHAR.test(after) || words[Number(digits[0])] === undefined) {
				// Not a placeholder, or one with no word to take: it stays as written, and what
				// follows is read on its own.
				return { kind: 'literal', text: `$${digits[0]}`, length: 1 + digits[0].length }
			}
			return { kind: 'value', token: `$${digits[0]}`, whole: true }
		}
		const name = names.find((candidate) => text.startsWith(candidate, at))
		return name === undefined ? undefined : { kind: 'value', token: name }
	}
}

interface Plan {
	readonly values: Record<string, string>
	/** Whether the body has a placeholder that takes arguments. */
	readonly takes: boolean
	readonly reader: PlaceholderReader
}

/** The values the body's placeholders take, by token. */
function planFor(
	template: string,
	trimmed: string,
	words: readonly string[],
	variables: Readonly<Record<string, string>>,
): Plan {
	const reader = readerFor(words, variables)
	const values: Record<string, string> = {}
	let takes = false
	let i = 0
	while (i < template.length) {
		const found = reader(template, i)
		if (found === undefined) {
			i += 1
			continue
		}
		if (found.kind === 'literal') {
			i += found.length
			continue
		}
		const token = found.token
		if (token in variables) {
			values[token] = variables[token] as string
		} else if (token === ALL) {
			values[token] = trimmed
			takes = true
		} else {
			const index = /\d+/.exec(token)
			values[token] = words[Number(index?.[0])] as string
			takes = true
		}
		i += token.length
	}
	return { values, takes, reader }
}

export interface FillArgumentsOptions {
	/**
	 * Other tokens and the text they stand for, such as the skill's folder. They are
	 * put in like the arguments (escaped inside a shell command) but never count as
	 * taking them.
	 */
	readonly variables?: Readonly<Record<string, string>>
	/** Append `ARGUMENTS: <value>` when no placeholder took them. The default is `true`. */
	readonly append?: boolean
	/** The shell that reads the commands in the body; the default is the host's. */
	readonly dialect?: ShellDialect
	/**
	 * Escape values for the shell commands in the body. The default is `true`. A host
	 * that will not run any command passes `false`: the values go in as plain text, and
	 * a value that could not be put inside a command refuses nothing.
	 */
	readonly escape?: boolean
}

/** Whether the body has a placeholder that takes arguments (so they need not be appended). */
export function takesSkillArguments(body: string, args: string | undefined): boolean {
	const trimmed = (args ?? '').trim()
	return planFor(normalizeInlineShellText(body), trimmed, splitSkillArguments(trimmed), {}).takes
}

/**
 * The body with the arguments put in. Throws `InlineShellError` when the body holds
 * shell commands and a value cannot be made safe for them.
 */
export function fillArguments(
	body: string,
	args: string | undefined,
	options: FillArgumentsOptions = {},
): string {
	const variables = options.variables ?? {}
	const trimmed = (args ?? '').trim()
	const words = splitSkillArguments(trimmed)
	const hasShell = options.escape !== false && findInlineShell(body).length > 0
	const base = hasShell ? normalizeInlineShellText(body) : body
	const first = planFor(base, trimmed, words, variables)
	const append = options.append !== false && !first.takes && trimmed !== ''
	const template = append ? `${base}\n\n${SKILL_ARGUMENTS_LINE_LABEL}${ALL}` : base
	const { values, reader } = append ? planFor(template, trimmed, words, variables) : first
	if (hasShell) {
		return substituteEscaped(template, values, {
			...(options.dialect !== undefined ? { dialect: options.dialect } : {}),
			reader,
		})
	}
	let out = ''
	let i = 0
	while (i < template.length) {
		const found = reader(template, i)
		if (found === undefined) {
			out += template[i]
			i += 1
		} else if (found.kind === 'literal') {
			out += found.text
			i += found.length
		} else {
			out += values[found.token] as string
			i += found.token.length
		}
	}
	return out
}
