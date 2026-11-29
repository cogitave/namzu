/**
 * `tui.terminalProgressBar`: the terminal's own progress indicator (OSC 9;4,
 * understood by Windows Terminal, ConEmu, iTerm2 and others) shows an
 * indeterminate bar while a turn runs and clears when it settles. Off unless
 * turned on; nothing is written to a stream that is not a terminal.
 */

/** Indeterminate progress. */
export const PROGRESS_RUNNING_SEQUENCE = '\u001b]9;4;3;\u0007'
/** Removes the indicator. */
export const PROGRESS_CLEAR_SEQUENCE = '\u001b]9;4;0;\u0007'

export function terminalProgressSequence(working: boolean): string {
	return working ? PROGRESS_RUNNING_SEQUENCE : PROGRESS_CLEAR_SEQUENCE
}

export function terminalProgressEnabled(
	setting: boolean | undefined,
	isTTY: boolean | undefined,
): boolean {
	return setting === true && isTTY === true
}
