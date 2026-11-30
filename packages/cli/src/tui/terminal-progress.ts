/**
 * `tui.terminalProgressBar`: the terminal's own progress indicator (OSC 9;4,
 * understood by Windows Terminal, ConEmu, iTerm2 and others) shows an
 * indeterminate bar while a turn runs and clears when it settles. On by
 * default in terminals known to draw it, off elsewhere unless turned on; nothing is written to a stream that is not a terminal.
 */

/** Indeterminate progress. */
export const PROGRESS_RUNNING_SEQUENCE = '\u001b]9;4;3;\u0007'
/** Removes the indicator. */
export const PROGRESS_CLEAR_SEQUENCE = '\u001b]9;4;0;\u0007'

export function terminalProgressSequence(working: boolean): string {
	return working ? PROGRESS_RUNNING_SEQUENCE : PROGRESS_CLEAR_SEQUENCE
}

/**
 * Terminals known to draw OSC 9;4. An unset setting turns the indicator on
 * only in these, and never under a multiplexer, which would pass it on or
 * show it as text; `true` turns it on anywhere that is a terminal.
 */
export function terminalDrawsProgress(env: Readonly<Record<string, string | undefined>>): boolean {
	if (env.TMUX || env.STY) return false
	return Boolean(
		env.WT_SESSION ||
			env.ConEmuPID ||
			env.TERM_PROGRAM === 'iTerm.app' ||
			env.TERM_PROGRAM === 'ghostty',
	)
}

export function terminalProgressEnabled(
	setting: boolean | undefined,
	isTTY: boolean | undefined,
	env: Readonly<Record<string, string | undefined>> = {},
): boolean {
	if (isTTY !== true || setting === false) return false
	return setting === true || terminalDrawsProgress(env)
}
