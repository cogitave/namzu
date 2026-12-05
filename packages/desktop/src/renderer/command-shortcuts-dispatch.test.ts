import { expect, it } from 'vitest'
import { paneChord } from '../shared/pane-keys.js'
import { decideComposerKey } from './composer-keys.js'
import { conversationShortcut } from './conversation-actions.js'
import { isTerminalAppChord } from './terminal-keys.js'

const mods = { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false }
const old = { ...mods, key: 'F', code: 'KeyF', shiftKey: true }
const rebound = { ...mods, key: 'F9', code: 'F9' }

it('replaces the pane chord in the window and in the terminal handoff', () => {
	const overrides = { 'toggle-files': 'Ctrl+F9' }
	expect(paneChord(old, false, overrides)).toBeUndefined()
	expect(paneChord(rebound, false, overrides)).toBe('files')
	expect(isTerminalAppChord(old, false, overrides)).toBe(false)
	expect(isTerminalAppChord(rebound, false, overrides)).toBe(true)
	expect(paneChord(old, false, {})).toBe('files')
})

it('dispatches a rebound conversation action and releases the previous chord', () => {
	const overrides = { 'rename-conversation': 'Ctrl+F9' }
	const event = { ...rebound, getModifierState: () => false }
	expect(conversationShortcut(event, false, overrides)).toBe('rename')
	expect(
		conversationShortcut({ ...event, altKey: true, code: 'KeyR' }, false, overrides),
	).toBeNull()
})

it('lets the suggestions and composer use different bindings in their own contexts', () => {
	const input = {
		...rebound,
		composing: false,
		value: '',
		selectionStart: 0,
		selectionEnd: 0,
		hasDraft: false,
		editableQueued: false,
		editingPending: false,
		hasHistory: false,
		walking: false,
		canHold: false,
		overrides: { 'composer-menu-pick': 'Ctrl+F9', 'send-message': 'Ctrl+F9' },
	}
	expect(decideComposerKey(input)).toEqual({ action: 'send' })
	expect(decideComposerKey({ ...input, menu: 'mention' })).toEqual({ action: 'menu', step: 'pick' })
})
