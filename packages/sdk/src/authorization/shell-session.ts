import type { ShellDialect } from '../types/tool/index.js'
import { lexShellCommandLine } from './shell-lexer.js'
import { noteShellAttributes } from './shell-session-state.js'

/**
 * Records what `line` gives the integer attribute to, for the session that is
 * about to run it. Called by the `bash` tool before the line runs: a line that
 * fails half way may still have declared a name. The line is read without the
 * session's earlier attributes, which only add to what it declares.
 */
export function recordShellCommand(
	sessionId: string | undefined,
	line: string,
	dialect: ShellDialect = 'bash',
): void {
	if (sessionId === undefined) return
	const lexed = lexShellCommandLine(line, { dialect })
	noteShellAttributes(sessionId, {
		integers: lexed.integerNames,
		// A line that cannot be read to the end may declare anything.
		unknown: lexed.integerNamesUnknown || !lexed.complete,
	})
}
