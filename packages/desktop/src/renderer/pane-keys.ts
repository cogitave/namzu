import { type CommandKey, type CommandShortcuts, commandPressed } from '../shared/commands.js'
import type { GridKind } from './pane-grid.js'

export type PaneKeyEvent = CommandKey & { key: string; code: string }

const PANE_COMMANDS = [
	['terminal', 'toggle-terminal'],
	['browser', 'toggle-browser'],
	['files', 'toggle-files'],
] as const

export function paneChord(
	event: PaneKeyEvent,
	mac: boolean,
	overrides?: CommandShortcuts,
): GridKind | undefined {
	return PANE_COMMANDS.find(([, id]) => commandPressed(id, event, mac, overrides))?.[0]
}
