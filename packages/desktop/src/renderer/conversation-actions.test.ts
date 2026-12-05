import { describe, expect, it } from 'vitest'
import type { ChatMessage, ConversationView } from '../shared/protocol.js'
import {
	type ConversationActionId,
	type ConversationActionInput,
	type ShortcutEvent,
	ariaShortcut,
	conversationActionGroups,
	conversationShortcut,
	conversationSources,
	lastReplyText,
	shortcutLabel,
} from './conversation-actions.js'

const view: ConversationView = {
	id: 's',
	projectId: 'p',
	title: 'T',
	updatedAt: '2026-10-01T00:00:00Z',
}
const can = {
	rename: true,
	pin: true,
	fork: true,
	sideChat: true,
	markdown: true,
	copy: true,
	archive: true,
	moveRight: true,
	moveWindow: true,
}
function input(overrides: Partial<ConversationActionInput> = {}): ConversationActionInput {
	return {
		view,
		isPal: false,
		running: false,
		queued: 0,
		permissions: 0,
		backgroundRunning: 0,
		hasMessages: true,
		hasReply: true,
		hasProjectPath: true,
		canMoveRight: true,
		can,
		...overrides,
	}
}
const ids = (value: ConversationActionInput) =>
	conversationActionGroups(value)
		.flat()
		.flatMap((entry) => [entry.id, ...(entry.children?.map((child) => child.id) ?? [])])
const find = (value: ConversationActionInput, id: ConversationActionId) =>
	conversationActionGroups(value)
		.flat()
		.flatMap((entry) => [entry, ...(entry.children ?? [])])
		.find((entry) => entry.id === id)

describe('the actions matrix', () => {
	it('offers everything for a Namzu conversation, in the fixed order', () => {
		const groups = conversationActionGroups(input())
		expect(groups.map((group) => group.map((entry) => entry.id))).toEqual([
			['rename', 'pin'],
			['side-chat', 'fork'],
			['copy'],
			['move-right', 'move-window'],
			['archive'],
		])
		expect(ids(input())).toContain('copy-markdown')
		expect(ids(input())).toContain('copy-path')
	})
	it('offers to mark unread or read only where the host keeps the markers', () => {
		const withMarkers = { ...can, unread: true }
		expect(find(input({ can: withMarkers }), 'mark-unread')).toMatchObject({
			label: 'Mark as unread',
			icon: 'mark-unread',
		})
		expect(find(input({ can: withMarkers, unread: true }), 'mark-unread')).toMatchObject({
			label: 'Mark as read',
			icon: 'mark-read',
		})
		expect(ids(input())).not.toContain('mark-unread')
		expect(ids(input({ can: withMarkers, hasReply: false }))).not.toContain('mark-unread')
		expect(ids(input({ can: withMarkers, hasReply: false, unread: true }))).toContain('mark-unread')
		expect(ids(input({ can: withMarkers, isPal: true }))).not.toContain('mark-unread')
	})
	it('hides rename, fork and Markdown for the Codex and Claude Code engines', () => {
		for (const harness of ['codex-cli', 'claude-code'] as const) {
			const result = ids(input({ view: { ...view, harness } }))
			expect(result).toEqual(
				expect.arrayContaining(['pin', 'copy-reply', 'copy-id', 'move-right', 'archive']),
			)
			for (const hidden of ['rename', 'side-chat', 'fork', 'copy-markdown'])
				expect(result).not.toContain(hidden)
		}
	})
	it('gives a Pal conversation only its move items', () => {
		expect(ids(input({ isPal: true, view: { ...view, palId: 'pal' } }))).toEqual([
			'move-right',
			'move-window',
		])
	})
	it('hides what the host cannot do', () => {
		const result = ids(
			input({
				can: { ...can, rename: false, fork: false, sideChat: false, markdown: false, copy: false },
			}),
		)
		for (const hidden of ['rename', 'fork', 'side-chat', 'copy', 'copy-markdown'])
			expect(result).not.toContain(hidden)
	})
	it('labels pin by state', () => {
		expect(find(input(), 'pin')?.label).toBe('Pin')
		expect(find(input({ view: { ...view, pinned: true } }), 'pin')?.label).toBe('Unpin')
	})
	it('says why a fork is refused', () => {
		expect(find(input({ running: true }), 'fork')?.reason).toBe('Wait for the reply to finish.')
		expect(find(input({ running: true }), 'side-chat')?.reason).toBeUndefined()
		expect(find(input({ hasMessages: false }), 'fork')?.reason).toBe(
			'There is nothing to fork yet.',
		)
		expect(find(input(), 'side-chat')?.reason).toBeUndefined()
	})
	it('disables moving right when the pane holds one conversation', () => {
		expect(find(input({ canMoveRight: false }), 'move-right')?.reason).toBe(
			'Open another conversation in this pane first.',
		)
	})
	it('keeps the archive rules and names the blocker', () => {
		expect(find(input({ running: true }), 'archive')?.reason).toMatch(/Stop the reply/)
		expect(find(input({ permissions: 1 }), 'archive')?.reason).toMatch(/approval/)
		expect(find(input({ queued: 2 }), 'archive')?.reason).toMatch(/queued/)
		expect(find(input({ backgroundRunning: 1 }), 'archive')?.reason).toMatch(/background/)
		expect(find(input(), 'archive')?.reason).toBeUndefined()
		expect(find(input(), 'archive')?.label).toBe('Archive')
	})
	it('drops the project path when there is none and disables an empty copy', () => {
		expect(ids(input({ hasProjectPath: false }))).not.toContain('copy-path')
		expect(find(input({ hasReply: false }), 'copy-reply')?.reason).toBeDefined()
		expect(find(input({ hasMessages: false }), 'copy-markdown')?.reason).toBeDefined()
	})
	it('offers Open in only with a project folder and a host that can open it', () => {
		const openIn = { ...can, openIn: true }
		expect(ids(input())).not.toContain('open-in')
		expect(ids(input({ can: openIn, hasProjectPath: false }))).not.toContain('open-in')
		expect(ids(input({ can: openIn, isPal: true }))).not.toContain('open-in')
		expect(ids(input({ can: openIn }))).toEqual(
			expect.arrayContaining(['open-in', 'open-file-manager', 'open-terminal']),
		)
		expect(ids(input({ can: openIn }))).not.toContain('open-editor')
	})
	it('names the editor the host will use', () => {
		const result = find(
			input({ can: { ...can, openIn: true }, editorLabel: 'VS Code' }),
			'open-editor',
		)
		expect(result?.label).toBe('VS Code')
	})
})

function key(
	code: string,
	overrides: Partial<ShortcutEvent> & { altGraph?: boolean } = {},
): ShortcutEvent {
	const { altGraph = false, ...rest } = overrides
	return {
		code,
		ctrlKey: true,
		metaKey: false,
		altKey: true,
		shiftKey: false,
		getModifierState: (name) => altGraph && name === 'AltGraph',
		...rest,
	}
}

describe('shortcuts', () => {
	it('keeps the default chords while typing and ignores a remapped one there', () => {
		const rename = key('KeyR', { altKey: true })
		expect(conversationShortcut(rename, false, undefined, true)).toBe('rename')
		expect(
			conversationShortcut(rename, false, { 'rename-conversation': 'Ctrl+F10' }, true),
		).toBeNull()
		const remapped = {
			...key('F10', { altKey: false }),
			key: 'F10',
		}
		const overrides = { 'rename-conversation': 'Ctrl+F10' } as const
		expect(conversationShortcut(remapped, false, overrides, true)).toBeNull()
		expect(conversationShortcut(remapped, false, overrides, false)).toBe('rename')
	})
	it('opens a side chat on Ctrl+; as well, and on no other modifier mix', () => {
		expect(conversationShortcut(key('Semicolon', { altKey: false }), false)).toBe('side-chat')
		expect(
			conversationShortcut(
				key('Semicolon', { altKey: false, ctrlKey: false, metaKey: true }),
				true,
			),
		).toBe('side-chat')
		expect(conversationShortcut(key('Semicolon', { altKey: true }), false)).toBeNull()
		expect(
			conversationShortcut(key('Semicolon', { altKey: false, shiftKey: true }), false),
		).toBeNull()
	})
	it('maps the four chords by physical key', () => {
		expect(conversationShortcut(key('KeyR'), false)).toBe('rename')
		expect(conversationShortcut(key('KeyP'), false)).toBe('pin')
		expect(conversationShortcut(key('KeyS'), false)).toBe('side-chat')
		expect(conversationShortcut(key('KeyA', { altKey: false, shiftKey: true }), false)).toBe(
			'archive',
		)
	})
	it('uses Cmd on a Mac and ignores Ctrl there', () => {
		expect(conversationShortcut(key('KeyR', { ctrlKey: false, metaKey: true }), true)).toBe(
			'rename',
		)
		expect(conversationShortcut(key('KeyR'), true)).toBeNull()
		expect(conversationShortcut(key('KeyR', { ctrlKey: false, metaKey: true }), false)).toBeNull()
	})
	it('ignores AltGr, which many layouts report as Ctrl+Alt', () => {
		expect(conversationShortcut(key('KeyR', { altGraph: true }), false)).toBeNull()
		expect(conversationShortcut(key('KeyS', { altGraph: true }), false)).toBeNull()
	})
	it('ignores IME composition', () => {
		expect(conversationShortcut(key('KeyR', { isComposing: true }), false)).toBeNull()
		expect(conversationShortcut(key('KeyR', { keyCode: 229 }), false)).toBeNull()
	})
	it('ignores near misses', () => {
		expect(conversationShortcut(key('KeyR', { altKey: false }), false)).toBeNull()
		expect(conversationShortcut(key('KeyR', { shiftKey: true }), false)).toBeNull()
		expect(conversationShortcut(key('KeyA'), false)).toBeNull()
		expect(conversationShortcut(key('KeyX'), false)).toBeNull()
	})
	it('prints the hints for both platforms', () => {
		expect(shortcutLabel('rename', false)).toBe('Ctrl+Alt+R')
		expect(shortcutLabel('archive', false)).toBe('Ctrl+Shift+A')
		expect(shortcutLabel('pin', true)).toBe('⌥⌘P')
		expect(ariaShortcut('side-chat', false)).toBe('Control+Alt+S')
		expect(ariaShortcut('archive', true)).toBe('Meta+Shift+A')
		expect(shortcutLabel('copy', false)).toBeUndefined()
	})
})

describe('reply and sources', () => {
	const messages: ChatMessage[] = [
		{
			role: 'user',
			text: 'q',
			attachments: [{ id: 'a', name: 'a.md', kind: 'text', size: 1, mediaType: 'text/markdown' }],
		},
		{ role: 'assistant', text: 'first', phase: 'final_answer', status: 'completed' },
		{
			role: 'user',
			text: 'q2',
			attachments: [
				{ id: 'b', name: 'b.png', kind: 'image', size: 1, mediaType: 'image/png' },
				{ id: 'c', name: 'c.txt', kind: 'text', size: 1, mediaType: 'text/plain' },
			],
		},
		{ role: 'assistant', text: 'thinking', phase: 'commentary' },
		{ role: 'assistant', text: 'streaming', status: 'pending' },
	]
	it('copies the last completed answer, never commentary or a pending reply', () => {
		expect(lastReplyText(messages)).toBe('first')
		expect(lastReplyText([])).toBeUndefined()
		expect(lastReplyText(messages.slice(0, 1))).toBeUndefined()
	})
	it('lists sent attachments newest first', () => {
		expect(conversationSources(messages).map((source) => source.attachment.name)).toEqual([
			'c.txt',
			'b.png',
			'a.md',
		])
		expect(conversationSources([{ role: 'user', text: 'x' }])).toEqual([])
	})
})

describe('a conversation this window has not loaded', () => {
	const withMarkers = { ...can, unread: true }
	const unloaded = (overrides: Partial<ConversationActionInput> = {}) =>
		input({
			can: withMarkers,
			loaded: false,
			hasMessages: false,
			hasReply: false,
			replyReadable: false,
			...overrides,
		})
	it('offers Mark as unread when main says it has a reply, and not when it has none', () => {
		expect(find(unloaded({ hasMessages: true, hasReply: true }), 'mark-unread')).toMatchObject({
			label: 'Mark as unread',
		})
		expect(find(unloaded(), 'mark-unread')).toBeUndefined()
		// A marker already set can always be cleared.
		expect(find(unloaded({ unread: true }), 'mark-unread')).toMatchObject({ label: 'Mark as read' })
	})
	it('asks for the conversation to be opened for Fork, side chat and Markdown, replied or not', () => {
		// Main refuses these while another window holds a tab for the row, so an unloaded row
		// never offers them as if they would run; the reason is true whether or not it has a reply.
		for (const row of [unloaded({ hasMessages: true, hasReply: true }), unloaded()]) {
			expect(find(row, 'fork')?.reason).toBe('Open the conversation first.')
			expect(find(row, 'side-chat')?.reason).toBe('Open the conversation first.')
			expect(find(row, 'copy-markdown')?.reason).toBe('Open the conversation first.')
		}
		// The same row, loaded and empty, is honestly empty; loaded with a reply it can fork.
		expect(find(input({ hasMessages: false, hasReply: false }), 'fork')?.reason).toBe(
			'There is nothing to fork yet.',
		)
		expect(find(input({ hasMessages: true, hasReply: true }), 'fork')?.reason).toBeUndefined()
	})
	it('keeps Copy last reply unavailable until the text is here, with a true reason', () => {
		const replied = unloaded({ hasMessages: true, hasReply: true })
		expect(find(replied, 'copy-reply')?.reason).toBe('Open the conversation first.')
		expect(find({ ...replied, replyReadable: true }, 'copy-reply')?.reason).toBeUndefined()
		expect(find(unloaded(), 'copy-reply')?.reason).toBe('There is no reply to copy yet.')
	})
})
