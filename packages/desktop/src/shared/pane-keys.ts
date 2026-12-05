import { type CommandKey, type CommandShortcuts, commandPressed } from './commands.js'

export type PaneKeyEvent = CommandKey & { key: string; code: string }

const PANE_COMMANDS = [
	['terminal', 'toggle-terminal'],
	['browser', 'toggle-browser'],
	['files', 'toggle-files'],
] as const

/** The panes a toggle chord can name; a subset of the renderer's grid kinds. */
export type PaneChordKind = (typeof PANE_COMMANDS)[number][0]

export function paneChord(
	event: PaneKeyEvent,
	mac: boolean,
	overrides?: CommandShortcuts,
): PaneChordKind | undefined {
	return PANE_COMMANDS.find(([, id]) => commandPressed(id, event, mac, overrides))?.[0]
}

export const PANE_FOCUS_ACTIONS = [
	{ id: 'next-pane', label: 'Next pane', key: 'J' },
	{ id: 'previous-pane', label: 'Previous pane', key: 'H' },
	{ id: 'focus-conversation', label: 'Focus conversation', key: 'M' },
] as const

export type PaneFocusAction = (typeof PANE_FOCUS_ACTIONS)[number]['id']
export const BROWSER_PANE_FOCUS_EVENT = 'namzu-browser-pane-focus'

export function paneFocusChord(event: PaneKeyEvent, mac: boolean): PaneFocusAction | undefined {
	const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
	if (!primary || !event.shiftKey || event.altKey || event.getModifierState?.('AltGraph'))
		return undefined
	return PANE_FOCUS_ACTIONS.find(({ key }) => event.code === `Key${key}`)?.id
}
