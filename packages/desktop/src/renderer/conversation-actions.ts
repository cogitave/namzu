import {
	type CommandId,
	type CommandShortcuts,
	commandAria,
	commandHint,
	commandPressed,
} from '../shared/commands.js'
import type { AttachmentView, ChatMessage, ConversationView } from '../shared/protocol.js'
import { lastReplyText } from '../shared/reply.js'

export type ConversationActionId =
	| 'rename'
	| 'pin'
	| 'mark-unread'
	| 'side-chat'
	| 'fork'
	| 'copy'
	| 'copy-reply'
	| 'copy-markdown'
	| 'copy-id'
	| 'copy-path'
	| 'open-in'
	| 'open-editor'
	| 'open-file-manager'
	| 'open-terminal'
	| 'move-right'
	| 'move-window'
	| 'archive'

export type ConversationIconId =
	| 'rename'
	| 'pin'
	| 'unpin'
	| 'mark-unread'
	| 'mark-read'
	| 'side-chat'
	| 'fork'
	| 'copy'
	| 'reply'
	| 'markdown'
	| 'id'
	| 'path'
	| 'open-in'
	| 'editor'
	| 'folder-open'
	| 'terminal'
	| 'move-right'
	| 'move-window'
	| 'archive'

export interface ConversationActionEntry {
	id: ConversationActionId
	label: string
	icon: ConversationIconId
	/** Present when the entry is shown but cannot run; the text says why. */
	reason?: string
	/** Items of a submenu. */
	children?: ConversationActionEntry[]
	destructive?: boolean
}

/** What the host and this window can do; an absent capability hides its item. */
export interface ConversationActionCapabilities {
	rename: boolean
	pin: boolean
	fork: boolean
	sideChat?: boolean
	markdown: boolean
	copy: boolean
	archive: boolean
	moveRight: boolean
	moveWindow: boolean
	/** The host can open a project folder in an editor, the file manager or a terminal. */
	openIn?: boolean
	/** The host keeps unread markers, so the menu can set or clear one. */
	unread?: boolean
}

export interface ConversationActionInput {
	view: ConversationView
	isPal: boolean
	running: boolean
	queued: number
	permissions: number
	backgroundRunning: number
	hasMessages: boolean
	hasReply: boolean
	/**
	 * This window holds the conversation's own messages. When false, `hasMessages` and `hasReply`
	 * come from what main says about the row, and an action that needs the content asks the person
	 * to open the conversation first. Absent means loaded.
	 */
	loaded?: boolean
	/** The reply's text is in this window, so Copy can use it. Absent means it is when there is a reply. */
	replyReadable?: boolean
	hasProjectPath: boolean
	/** A finished turn here has not been looked at. */
	unread?: boolean
	/** Name of the editor the host opens a folder in; absent when none was found. */
	editorLabel?: string
	/** A pane that holds a single conversation cannot give one of them a split. */
	canMoveRight: boolean
	can: ConversationActionCapabilities
}

export function archiveBlockedReason(
	input: Pick<ConversationActionInput, 'running' | 'queued' | 'permissions' | 'backgroundRunning'>,
): string | undefined {
	if (input.running) return 'Stop the reply before archiving.'
	if (input.permissions > 0) return 'Answer the pending approval first.'
	if (input.queued > 0) return 'Clear the queued messages first.'
	if (input.backgroundRunning > 0) return 'Stop the background work first.'
	return undefined
}

export function forkBlockedReason(input: ConversationActionInput): string | undefined {
	if (input.running) return 'Wait for the reply to finish.'
	// Main refuses these for a row that has a tab in another window, and this window cannot see
	// that, so a row it has not loaded asks to be opened first, which is true either way.
	if (input.loaded === false) return OPEN_FIRST
	if (!input.hasMessages) return 'There is nothing to fork yet.'
	return undefined
}

const OPEN_FIRST = 'Open the conversation first.'

/** The menu as groups; a separator sits between groups. Empty groups are dropped. */
export function conversationActionGroups(
	input: ConversationActionInput,
): ConversationActionEntry[][] {
	const engine = input.view.harness ?? 'namzu'
	const namzu = engine === 'namzu' && !input.isPal
	const groups: ConversationActionEntry[][] = []
	if (!input.isPal) {
		const first: ConversationActionEntry[] = []
		if (namzu && input.can.rename) first.push({ id: 'rename', label: 'Rename…', icon: 'rename' })
		if (input.can.pin)
			first.push({
				id: 'pin',
				label: input.view.pinned ? 'Unpin' : 'Pin',
				icon: input.view.pinned ? 'unpin' : 'pin',
			})
		// Nothing to come back to before the first reply; a marker already set can always be cleared.
		if (input.can.unread && (input.unread || input.hasReply))
			first.push({
				id: 'mark-unread',
				label: input.unread ? 'Mark as read' : 'Mark as unread',
				icon: input.unread ? 'mark-read' : 'mark-unread',
			})
		groups.push(first)
		const sideActions: ConversationActionEntry[] = []
		if (namzu && input.can.sideChat)
			sideActions.push({
				id: 'side-chat',
				label: 'New side chat',
				icon: 'side-chat',
				...(input.loaded === false ? { reason: OPEN_FIRST } : {}),
			})
		if (namzu && input.can.fork) {
			const reason = forkBlockedReason(input)
			sideActions.push({
				id: 'fork',
				label: 'Fork',
				icon: 'fork',
				reason,
				children: [
					{
						id: 'fork',
						label: 'Into a new conversation',
						icon: 'fork',
						reason,
					},
				],
			})
		}
		groups.push(sideActions)
		if (input.can.copy) {
			const children: ConversationActionEntry[] = [
				{
					id: 'copy-reply',
					label: 'Last reply',
					icon: 'reply',
					reason: !input.hasReply
						? 'There is no reply to copy yet.'
						: input.replyReadable === false
							? OPEN_FIRST
							: undefined,
				},
			]
			if (namzu && input.can.markdown)
				children.push({
					id: 'copy-markdown',
					label: 'Conversation as Markdown',
					icon: 'markdown',
					reason:
						input.loaded === false
							? OPEN_FIRST
							: input.hasMessages
								? undefined
								: 'There is nothing to copy yet.',
				})
			children.push({ id: 'copy-id', label: 'Conversation ID', icon: 'id' })
			if (input.hasProjectPath)
				children.push({ id: 'copy-path', label: 'Project path', icon: 'path' })
			groups.push([{ id: 'copy', label: 'Copy', icon: 'copy', children }])
		}
	}
	if (!input.isPal && input.hasProjectPath && input.can.openIn) {
		const children: ConversationActionEntry[] = []
		if (input.editorLabel)
			children.push({ id: 'open-editor', label: input.editorLabel, icon: 'editor' })
		children.push(
			{ id: 'open-file-manager', label: 'Show in folder', icon: 'folder-open' },
			{ id: 'open-terminal', label: 'Open terminal here', icon: 'terminal' },
		)
		groups.push([{ id: 'open-in', label: 'Open in', icon: 'open-in', children }])
	}
	const move: ConversationActionEntry[] = []
	if (input.can.moveRight)
		move.push({
			id: 'move-right',
			label: 'Move to right pane',
			icon: 'move-right',
			reason: input.canMoveRight ? undefined : 'Open another conversation in this pane first.',
		})
	if (input.can.moveWindow)
		move.push({ id: 'move-window', label: 'Move to new window', icon: 'move-window' })
	groups.push(move)
	if (!input.isPal && input.can.archive)
		groups.push([
			{
				id: 'archive',
				label: 'Archive',
				icon: 'archive',
				reason: archiveBlockedReason(input),
				destructive: true,
			},
		])
	return groups.filter((group) => group.length > 0)
}

const SHORTCUTS: Readonly<Partial<Record<ConversationActionId, CommandId>>> = {
	rename: 'rename-conversation',
	pin: 'pin-conversation',
	'side-chat': 'side-chat',
	archive: 'archive-conversation',
}

export function shortcutLabel(
	id: ConversationActionId,
	mac: boolean,
	overrides?: CommandShortcuts,
): string | undefined {
	const command = SHORTCUTS[id]
	const hint = command && commandHint(command, mac, overrides)
	if (!hint || !mac) return hint
	const symbols: Readonly<Record<string, string>> = { Cmd: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' }
	const parts = hint.split('+')
	const key = parts.pop()
	return [
		...Object.keys(symbols)
			.reverse()
			.filter((part) => parts.includes(part))
			.map((part) => symbols[part]),
		key,
	].join('')
}

export function ariaShortcut(
	id: ConversationActionId,
	mac: boolean,
	overrides?: CommandShortcuts,
): string | undefined {
	const command = SHORTCUTS[id]
	return command && commandAria(command, mac, overrides)
}

export interface ShortcutEvent {
	code: string
	ctrlKey: boolean
	metaKey: boolean
	altKey: boolean
	shiftKey: boolean
	isComposing?: boolean
	keyCode?: number
	getModifierState(key: string): boolean
}

/**
 * The action a key chord asks for. Matching uses the physical key, and an AltGr chord (which
 * many layouts, Turkish Q among them, report as Ctrl+Alt) never counts, so typing a character
 * never runs an action. Nothing fires during IME composition.
 */
export function conversationShortcut(
	event: ShortcutEvent,
	mac: boolean,
	overrides?: CommandShortcuts,
	/** In a text field a remapped chord is ignored, so a rebinding never takes a key from typing. */
	typing = false,
): ConversationActionId | null {
	for (const [id, command] of Object.entries(SHORTCUTS)) {
		if (typing && overrides?.[command] !== undefined) continue
		if (commandPressed(command, event, mac, overrides)) return id as ConversationActionId
	}
	return null
}

export { lastReplyText }

export interface ConversationSource {
	key: string
	attachment: AttachmentView
}

/** Files and images sent in this conversation, newest first. */
export function conversationSources(messages: readonly ChatMessage[]): ConversationSource[] {
	const sources: ConversationSource[] = []
	for (let index = messages.length - 1; index >= 0; index--) {
		const attachments = messages[index]?.attachments
		if (!attachments) continue
		for (let item = attachments.length - 1; item >= 0; item--) {
			const attachment = attachments[item]
			if (attachment) sources.push({ key: `${index}:${attachment.id}`, attachment })
		}
	}
	return sources
}

export type ConversationBatchAction = 'pin' | 'unpin' | 'archive' | 'restore'

export function conversationBatchMessage(
	action: ConversationBatchAction,
	succeeded: number,
	running: number,
	other: number,
): string {
	const verb = { pin: 'Pinned', unpin: 'Unpinned', archive: 'Archived', restore: 'Restored' }[
		action
	]
	const parts = [`${verb} ${succeeded}`]
	if (running) parts.push(`${running} ${running === 1 ? 'is' : 'are'} still running`)
	if (other) parts.push(`${other} could not be updated`)
	return `${parts.join(', ')}.`
}
