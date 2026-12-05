import {
	type CommandId,
	type CommandShortcuts,
	commandHint,
	menuAccelerator,
} from '../shared/commands.js'
import type { TabCommand } from '../shared/protocol.js'

export interface TabMenuItem {
	label: string
	accelerator?: string
	registerAccelerator: false
	click: () => void
}

/** The renderer owns key dispatch, including when a settings control records a chord. */
export function commandMenuKeys(
	platform: NodeJS.Platform,
	id: CommandId,
	label: string,
	overrides?: CommandShortcuts,
): Pick<TabMenuItem, 'label' | 'accelerator' | 'registerAccelerator'> {
	if (platform === 'darwin') {
		// The native menu cannot show an accelerator without registering it on this platform.
		const hint = commandHint(id, true, overrides)
		return { label: hint ? `${label} (${hint})` : label, registerAccelerator: false }
	}
	return { label, accelerator: menuAccelerator(id, overrides), registerAccelerator: false }
}

/** The File menu's tab entries. Each one asks the focused window to run its own tab action. */
export function tabMenuItems(
	platform: NodeJS.Platform,
	send: (command: TabCommand) => void,
	overrides?: CommandShortcuts,
): TabMenuItem[] {
	return [
		{ label: 'Close tab', id: 'close-tab' as const, command: 'close' as const },
		{ label: 'Next tab', id: 'next-tab' as const, command: 'next' as const },
		{ label: 'Previous tab', id: 'previous-tab' as const, command: 'previous' as const },
	].map(({ label, id, command }) => ({
		...commandMenuKeys(platform, id, label, overrides),
		click: () => send(command),
	}))
}

/** The id of the View menu's tab-strip switch, so a change made in Settings can find it. */
export const SHOW_TABS_MENU_ID = 'show-conversation-tabs'

/** The View menu's switch for the strip of conversation tabs. It keeps what Settings keeps. */
export function showTabsMenuItem(
	checked: boolean,
	change: (show: boolean) => void,
): {
	id: string
	label: string
	type: 'checkbox'
	checked: boolean
	click: (item: { checked: boolean }) => void
} {
	return {
		id: SHOW_TABS_MENU_ID,
		label: 'Show conversation tabs',
		type: 'checkbox',
		checked,
		click: (item) => change(item.checked),
	}
}
