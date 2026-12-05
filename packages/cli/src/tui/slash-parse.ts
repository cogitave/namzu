/** Reading one typed slash line, with no screen code behind it. */

import { foldForSearch } from './triggers/fold.js'

/** Resolve a typed name while preferring the original spelling. */
export function findSlashCommand<T extends { readonly name: string }>(
	commands: readonly T[],
	name: string,
): T | undefined {
	const exact = commands.find((command) => command.name === name)
	if (exact) return exact
	const folded = foldForSearch(name)
	return commands.find((command) => foldForSearch(command.name) === folded)
}

export interface ParsedSlash {
	readonly name: string
	readonly args: readonly string[]
}

/**
 * Commands spelled as keywords: the command is the first word and the second
 * word picks what it does, so `/add dir` is the command `add dir`.
 */
export const KEYWORD_COMMANDS: readonly { readonly first: string; readonly second: string }[] = [
	{ first: 'add', second: 'dir' },
	{ first: 'release', second: 'notes' },
	{ first: 'terminal', second: 'setup' },
]

/** Returns null when the line is not a slash command. */
export function parseSlash(line: string): ParsedSlash | null {
	const trimmed = line.trim()
	if (!trimmed.startsWith('/')) return null
	const [word, ...rest] = trimmed.slice(1).split(/\s+/)
	if (!word) return null
	const foldedWord = foldForSearch(word)
	for (const { first, second } of KEYWORD_COMMANDS) {
		if (foldedWord === first && foldForSearch(rest[0] ?? '') === second) {
			return { name: `${first} ${second}`, args: rest.slice(1) }
		}
	}
	return { name: word, args: rest }
}
