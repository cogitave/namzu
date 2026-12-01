/**
 * `tui.terminalProgressBar`: the terminal's own progress indicator (OSC 9;4,
 * understood by Windows Terminal, ConEmu, iTerm2 and others) shows an
 * indeterminate bar while a turn runs and clears when it settles. On by
 * default in every interactive terminal except under tmux or screen and on a
 * dumb terminal; nothing is written to a stream that is not a terminal.
 */

/** Indeterminate progress. */
export const PROGRESS_RUNNING_SEQUENCE = '\u001b]9;4;3;\u0007'
/** Removes the indicator. */
export const PROGRESS_CLEAR_SEQUENCE = '\u001b]9;4;0;\u0007'

export function terminalProgressSequence(working: boolean): string {
	return working ? PROGRESS_RUNNING_SEQUENCE : PROGRESS_CLEAR_SEQUENCE
}

/**
 * Where an unset setting leaves the indicator off: under a multiplexer, which
 * would pass the sequence on or show it as text, and on a `dumb` terminal.
 * Every other terminal either draws OSC 9;4 or ignores it.
 */
export function terminalDrawsProgress(env: Readonly<Record<string, string | undefined>>): boolean {
	if (env.TMUX || env.STY) return false
	return env.TERM !== 'dumb'
}

/**
 * On in every interactive terminal unless `tui.terminalProgressBar` is `false`;
 * `true` also turns it on under a multiplexer or a dumb terminal. Nothing is
 * written to a stream that is not a terminal.
 */
export function terminalProgressEnabled(
	setting: boolean | undefined,
	isTTY: boolean | undefined,
	env: Readonly<Record<string, string | undefined>> = {},
): boolean {
	if (isTTY !== true || setting === false) return false
	return setting === true || terminalDrawsProgress(env)
}
