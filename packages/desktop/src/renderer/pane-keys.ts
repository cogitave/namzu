import type { GridKind } from './pane-grid.js'

export interface PaneKeyEvent {
	key: string
	code: string
	ctrlKey: boolean
	metaKey: boolean
	shiftKey: boolean
	altKey: boolean
	getModifierState?(modifier: string): boolean
}

/**
 * The pane a key chord toggles, if any: Terminal on Ctrl+' (Cmd on a Mac), Browser on Ctrl+Shift+B and
 * Files on Ctrl+Shift+F. Changes and the Session pane have no key. Plain Ctrl+B stays the sidebar's and
 * plain Ctrl+F stays find, so each of these needs the Shift or the quote it names.
 */
export function paneChord(event: PaneKeyEvent, mac: boolean): GridKind | undefined {
	const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
	if (!primary || event.altKey) return undefined
	if (!event.shiftKey) return event.code === 'Quote' || event.key === "'" ? 'terminal' : undefined
	if (event.code === 'KeyB') return 'browser'
	if (event.code === 'KeyF') return 'files'
	return undefined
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
