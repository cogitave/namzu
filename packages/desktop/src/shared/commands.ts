import { type PressedKey, commandAccelerator } from './shortcuts.js'

type Scope = 'Window' | 'Composer' | 'Composer menu' | 'Terminal'
interface Command {
	label: string
	scope: Scope
	defaults: readonly string[]
	terminal?: boolean
	windowAlternates?: readonly string[]
	logicalDefault?: boolean
}

function command(label: string, scope: Scope, defaults: string[], terminal = false): Command {
	return { label, scope, defaults, terminal }
}

export const COMMANDS = {
	'command-palette': {
		...command('Open command palette', 'Window', ['Primary+K']),
		windowAlternates: [
			'Ctrl+K',
			'Super+K',
			'Ctrl+Super+K',
			'Ctrl+Shift+K',
			'Shift+Super+K',
			'Ctrl+Shift+Super+K',
		],
		logicalDefault: true,
	},
	'toggle-sidebar': {
		...command('Toggle sidebar', 'Window', ['Primary+B']),
		windowAlternates: ['Ctrl+B', 'Super+B', 'Ctrl+Super+B'],
		logicalDefault: true,
	},
	'new-conversation': {
		...command('New conversation', 'Window', ['Primary+N']),
		windowAlternates: ['Ctrl+N', 'Super+N', 'Ctrl+Super+N'],
		logicalDefault: true,
	},
	'new-terminal': {
		...command('New terminal', 'Window', ['Primary+Shift+`'], true),
		windowAlternates: ['Ctrl+Shift+`', 'Shift+Super+`', 'Ctrl+Shift+Super+`'],
	},
	'terminal-right': command('New terminal to the right', 'Window', ['Primary+Shift+\\'], true),
	'open-settings': {
		...command('Open Settings', 'Window', ['Primary+,'], true),
		windowAlternates: ['Ctrl+,', 'Super+,', 'Ctrl+Super+,'],
	},
	'open-project': {
		...command('Add project from existing folder', 'Window', ['Primary+O']),
		windowAlternates: ['Ctrl+O', 'Super+O', 'Ctrl+Super+O'],
		logicalDefault: true,
	},
	'open-support-logs': command('Open support logs', 'Window', ['Primary+Shift+L'], true),
	'dismiss-or-cancel': command('Dismiss or stop reply', 'Window', ['Escape']),
	'edit-queued': command('Edit queued message', 'Window', ['Alt+Up']),
	'rename-conversation': command('Rename conversation', 'Window', ['Primary+Alt+R']),
	'pin-conversation': command('Pin or unpin conversation', 'Window', ['Primary+Alt+P']),
	'archive-conversation': command('Archive conversation', 'Window', ['Primary+Shift+A']),
	'side-chat': command('New side chat', 'Window', ['Primary+Alt+S', 'Primary+;']),
	'toggle-terminal': command('Toggle Terminal pane', 'Window', ["Primary+'"], true),
	'toggle-browser': command('Toggle Browser pane', 'Window', ['Primary+Shift+B'], true),
	'toggle-files': command('Toggle Files pane', 'Window', ['Primary+Shift+F'], true),
	'reopen-closed-tab': command('Reopen closed tab', 'Window', ['Primary+Shift+T'], true),
	'close-tab': command('Close tab', 'Window', ['Primary+W', 'Ctrl+F4'], true),
	'next-tab': command('Next tab', 'Window', ['Ctrl+Tab', 'Ctrl+PageDown'], true),
	'previous-tab': command('Previous tab', 'Window', ['Ctrl+Shift+Tab', 'Ctrl+PageUp'], true),
	'move-tab-left': command('Move tab left', 'Window', ['Ctrl+Shift+PageUp'], true),
	'move-tab-right': command('Move tab right', 'Window', ['Ctrl+Shift+PageDown'], true),
	'select-tab-1': command('Select first tab', 'Window', ['Primary+1'], true),
	'select-tab-2': command('Select second tab', 'Window', ['Primary+2'], true),
	'select-tab-3': command('Select third tab', 'Window', ['Primary+3'], true),
	'select-tab-4': command('Select fourth tab', 'Window', ['Primary+4'], true),
	'select-tab-5': command('Select fifth tab', 'Window', ['Primary+5'], true),
	'select-tab-6': command('Select sixth tab', 'Window', ['Primary+6'], true),
	'select-tab-7': command('Select seventh tab', 'Window', ['Primary+7'], true),
	'select-tab-8': command('Select eighth tab', 'Window', ['Primary+8'], true),
	'select-tab-9': command('Select last tab', 'Window', ['Primary+9'], true),
	'attach-files': { ...command('Attach files', 'Composer', ['Primary+U']), logicalDefault: true },
	'composer-older': command('Recall older message or edit queued message', 'Composer', ['Up']),
	'composer-newer': command('Recall newer message', 'Composer', ['Down']),
	'queue-message': command('Queue message', 'Composer', [
		'Tab',
		'Ctrl+Enter',
		'Super+Enter',
		'Ctrl+Super+Enter',
	]),
	'send-message': command('Send message', 'Composer', ['Enter']),
	'composer-menu-up': command('Previous suggestion', 'Composer menu', ['Up']),
	'composer-menu-down': command('Next suggestion', 'Composer menu', ['Down']),
	'composer-menu-page-up': command('Previous page of suggestions', 'Composer menu', ['PageUp']),
	'composer-menu-page-down': command('Next page of suggestions', 'Composer menu', ['PageDown']),
	'composer-menu-pick': command('Choose suggestion', 'Composer menu', ['Enter', 'Tab']),
	'composer-menu-close': command('Close suggestions', 'Composer menu', ['Escape']),
	'find-in-terminal': {
		...command('Find in terminal', 'Terminal', ['Primary+F']),
		logicalDefault: true,
	},
	'terminal-copy': {
		...command('Copy terminal selection', 'Terminal', ['Primary+C', 'Ctrl+Shift+C']),
		logicalDefault: true,
	},
	'terminal-paste': {
		...command('Paste into terminal', 'Terminal', ['Primary+V', 'Ctrl+Shift+V']),
		logicalDefault: true,
	},
	'terminal-close-ended': command('Close ended terminal', 'Terminal', ['Enter']),
	'terminal-restart': {
		...command('Restart ended terminal', 'Terminal', ['R']),
		logicalDefault: true,
	},
} satisfies Record<string, Command>

export type CommandId = keyof typeof COMMANDS
export type CommandShortcuts = Readonly<Partial<Record<CommandId, string>>>
export const COMMAND_IDS = Object.keys(COMMANDS) as CommandId[]

export function commandBindings(
	id: CommandId,
	mac: boolean,
	overrides?: CommandShortcuts,
	terminal = false,
): readonly string[] {
	const override = overrides?.[id]
	if (override !== undefined) return override ? [override] : []
	const { defaults, windowAlternates } = COMMANDS[id]
	const bindings =
		mac && (id === 'terminal-copy' || id === 'terminal-paste') ? defaults.slice(0, 1) : defaults
	const resolved = bindings.map((binding) => {
		if (!binding.startsWith('Primary+')) return binding
		const parts = binding.split('+').slice(1)
		const key = parts.pop()
		return mac ? [...parts, 'Super', key].join('+') : ['Ctrl', ...parts, key].join('+')
	})
	return terminal || !windowAlternates ? resolved : [...new Set([...resolved, ...windowAlternates])]
}

export type CommandKey = Omit<PressedKey, 'code'> & {
	code?: string
	key?: string
	isComposing?: boolean
	keyCode?: number
	getModifierState?(key: 'AltGraph'): boolean
}

/** A real KeyboardEvent keeps its fields on the prototype, so a spread would lose every one. */
function typedKey(event: CommandKey, key = event.key): Omit<PressedKey, 'code'> & { key?: string } {
	return {
		key,
		ctrlKey: event.ctrlKey,
		altKey: event.altKey,
		shiftKey: event.shiftKey,
		metaKey: event.metaKey,
	}
}

export function commandKeyAllowed(event: CommandKey): boolean {
	return !event.isComposing && event.keyCode !== 229 && !event.getModifierState?.('AltGraph')
}

export function commandPressed(
	id: CommandId,
	event: CommandKey,
	mac: boolean,
	overrides?: CommandShortcuts,
	terminal = false,
): boolean {
	if (!commandKeyAllowed(event)) return false
	const bindings = commandBindings(id, mac, overrides, terminal)
	const logical = overrides?.[id] === undefined && COMMANDS[id].logicalDefault
	const input = logical && event.key !== undefined ? typedKey(event) : event
	if (bindings.includes(commandAccelerator(input) ?? '')) return true
	if (overrides?.[id] !== undefined) return false
	// These defaults also accept the produced character on alternate layouts.
	if (id === 'toggle-terminal' || id === 'new-terminal' || id === 'open-settings') {
		const key = event.key === '~' ? '`' : event.key
		return bindings.includes(commandAccelerator(typedKey(event, key)) ?? '')
	}
	return false
}

export function shortcutConflict(
	id: CommandId,
	overrides: CommandShortcuts,
	mac: boolean,
): CommandId | undefined {
	const source = COMMANDS[id]
	return COMMAND_IDS.find((other) => {
		if (other === id) return false
		const target = COMMANDS[other]
		const terminal = source.scope === 'Terminal' || target.scope === 'Terminal'
		const overlaps =
			source.scope === target.scope ||
			(source.terminal && target.scope === 'Terminal') ||
			(target.terminal && source.scope === 'Terminal')
		return (
			overlaps &&
			commandBindings(other, mac, overrides, terminal).some((binding) =>
				commandBindings(id, mac, overrides, terminal).includes(binding),
			)
		)
	})
}

export function readCommandShortcuts(value: unknown): CommandShortcuts {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
	return Object.fromEntries(
		COMMAND_IDS.flatMap((id) => {
			const binding = (value as Record<string, unknown>)[id]
			if (binding === '') return [[id, binding]]
			if (typeof binding !== 'string' || binding.length > 40) return []
			const parts = binding.split('+')
			const key = parts.pop()
			const normalized = commandAccelerator({
				key,
				ctrlKey: parts.includes('Ctrl'),
				altKey: parts.includes('Alt'),
				shiftKey: parts.includes('Shift'),
				metaKey: parts.includes('Super'),
			})
			return normalized === binding ? [[id, binding]] : []
		}),
	)
}

export function commandHint(
	id: CommandId,
	mac: boolean,
	overrides?: CommandShortcuts,
): string | undefined {
	const binding = commandBindings(id, mac, overrides)[0]
	if (!binding || !mac) return binding
	const parts = binding.split('+')
	return parts.includes('Super')
		? ['Cmd', ...parts.filter((part) => part !== 'Super')].join('+')
		: binding
}

export function commandAria(
	id: CommandId,
	mac: boolean,
	overrides?: CommandShortcuts,
): string | undefined {
	const binding = commandBindings(id, mac, overrides)[0]
	if (!binding) return undefined
	const parts = binding
		.split('+')
		.map((part) => (part === 'Super' ? 'Meta' : part === 'Ctrl' ? 'Control' : part))
	if (parts.includes('Meta')) return ['Meta', ...parts.filter((part) => part !== 'Meta')].join('+')
	return parts.join('+')
}

/** Native menus show the same first binding as the renderer and retain the platform token. */
export function menuAccelerator(id: CommandId, overrides?: CommandShortcuts): string | undefined {
	const binding = overrides?.[id] ?? COMMANDS[id].defaults[0]
	return binding?.replace('Primary', 'CmdOrCtrl') || undefined
}
