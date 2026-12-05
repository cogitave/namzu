import {
	type CommandId,
	type CommandKey,
	type CommandShortcuts,
	commandKeyAllowed,
	commandPressed,
} from '../shared/commands.js'
import { caretAtEdge } from './composer-history.js'
import { menuKeyStep } from './composer-menu-model.js'

/** What a key press in the message box means. */
export type ComposerKey =
	| { action: 'none' }
	| { action: 'edit-queued' }
	| { action: 'recall'; direction: 'older' | 'newer' }
	| { action: 'queue' }
	| { action: 'send' }
	/** A list above the box ("/" or "@") is open and owns this key. */
	| { action: 'menu'; step: 'up' | 'down' | 'page-up' | 'page-down' | 'pick' | 'close' }
	/** The add-files chord. */
	| { action: 'attach' }

export interface ComposerKeyInput extends CommandKey {
	overrides?: CommandShortcuts
	key: string
	shiftKey: boolean
	altKey: boolean
	ctrlKey: boolean
	metaKey: boolean
	/** The browser flag, or the legacy key code 229 some input methods send instead. */
	composing: boolean
	value: string
	selectionStart: number
	selectionEnd: number
	hasDraft: boolean
	/** A waiting message can be taken back to edit. */
	editableQueued: boolean
	editingPending: boolean
	/** Earlier messages exist to walk through. */
	hasHistory: boolean
	/** The box shows a message recalled from the history. */
	walking: boolean
	/** A reply is running and the engine takes a new message into it, so a message can be held. */
	canHold: boolean
	/** Which list is open above the box, if any. It takes its keys before anything else. */
	menu?: 'slash' | 'mention' | null
	/** Files can be added from here, so Ctrl+U (Cmd+U on a Mac) opens the picker. */
	canAttach?: boolean
	mac?: boolean
}

/**
 * An input method that is composing text owns every key: Enter confirms the candidate, the arrows
 * pick one. The flag is not always set on the confirming key, which then reports key code 229.
 */
export function isComposing(event: {
	isComposing?: boolean
	keyCode?: number
	nativeEvent?: { isComposing?: boolean; keyCode?: number }
}): boolean {
	return (
		event.isComposing === true ||
		event.nativeEvent?.isComposing === true ||
		event.keyCode === 229 ||
		event.nativeEvent?.keyCode === 229
	)
}

/**
 * Decides one key press in the message box. The hold chord (Ctrl or Cmd with Enter) lives here,
 * on the box, and nowhere wider: the approval card has its own Ctrl+Enter, which answers it, and
 * a key pressed in the box must never reach it.
 */
export function decideComposerKey(input: ComposerKeyInput): ComposerKey {
	if (input.composing || !commandKeyAllowed(input)) return { action: 'none' }
	if (input.menu) {
		const step = menuKeyStep(input.key, input, input.mac, input.overrides)
		if (step) return { action: 'menu', step }
	}
	const pressed = (id: CommandId) => commandPressed(id, input, Boolean(input.mac), input.overrides)
	if (input.canAttach && pressed('attach-files')) return { action: 'attach' }
	if (pressed('composer-older')) {
		// An empty box takes the newest waiting message back first; the history comes after.
		if (!input.hasDraft && input.editableQueued && !input.editingPending)
			return { action: 'edit-queued' }
		if (
			input.hasHistory &&
			caretAtEdge(input.value, input.selectionStart, input.selectionEnd, 'older')
		)
			return { action: 'recall', direction: 'older' }
		return { action: 'none' }
	}
	if (
		pressed('composer-newer') &&
		input.walking &&
		caretAtEdge(input.value, input.selectionStart, input.selectionEnd, 'newer')
	)
		return { action: 'recall', direction: 'newer' }
	if (input.canHold && pressed('queue-message')) return { action: 'queue' }
	if (pressed('send-message')) return { action: 'send' }
	// Modified Enter historically falls back to Send when it cannot queue.
	if (
		input.overrides?.['send-message'] === undefined &&
		input.overrides?.['queue-message'] === undefined &&
		input.key === 'Enter' &&
		!input.shiftKey
	)
		return { action: 'send' }
	return { action: 'none' }
}
