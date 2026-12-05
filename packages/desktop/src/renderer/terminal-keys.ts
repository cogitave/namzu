import {
	type CommandKey,
	type CommandShortcuts,
	commandKeyAllowed,
	commandPressed,
} from '../shared/commands.js'
import { paneChord, paneFocusChord } from '../shared/pane-keys.js'
import { tabChord } from './tab-keys.js'

/**
 * What a key chord means inside a terminal view.
 *
 * Almost every chord belongs to the program in the terminal, including the ones the rest of the app
 * uses (Ctrl+K, Ctrl+N, Escape). The exceptions are few and named: copy and paste, find, and the
 * chords that open another terminal or settings and the ones that move between tabs.
 */
export type TerminalKeyAction =
	/** Copy the selection. */
	| 'copy'
	/** Let the browser paste into the terminal's input. */
	| 'paste'
	/** Open the find bar. */
	| 'find'
	/** The application's own chord: not for the program, and it must reach the window. */
	| 'app'
	/** Leave it to the program. */
	| 'send'

export type TerminalKeyEvent = CommandKey & { key: string; code: string }

export function isTerminalAppChord(
	event: TerminalKeyEvent,
	mac: boolean,
	overrides?: CommandShortcuts,
): boolean {
	return Boolean(
		tabChord(event, { mac, overrides }) ||
			paneChord(event, mac, overrides) ||
			paneFocusChord(event, mac) ||
			commandPressed('new-terminal', event, mac, overrides, true) ||
			commandPressed('open-settings', event, mac, overrides, true) ||
			commandPressed('open-support-logs', event, mac, overrides, true),
	)
}

export function terminalKeyAction(
	event: TerminalKeyEvent,
	state: { hasSelection: boolean; mac: boolean; overrides?: CommandShortcuts },
): TerminalKeyAction {
	if (!commandKeyAllowed(event)) return 'send'
	const { mac, overrides } = state
	if (isTerminalAppChord(event, mac, overrides)) return 'app'
	if (commandPressed('terminal-copy', event, mac, overrides)) {
		return state.hasSelection || event.shiftKey || overrides?.['terminal-copy'] ? 'copy' : 'send'
	}
	if (commandPressed('terminal-paste', event, mac, overrides)) return 'paste'
	if (commandPressed('find-in-terminal', event, mac, overrides)) return 'find'
	return 'send'
}
