import type { TerminalNotificationEvent, TerminalNotificationMethod } from '../../config/schema.js'
import { sanitizeLine } from './desktop/sanitize.js'

/** A semantic TUI moment, before it is rendered for a terminal protocol. */
export type TerminalNotification =
	| { readonly kind: 'approval-required' }
	/** A finished turn left alone for a minute; see `idle.ts`. */
	| { readonly kind: 'idle-prompt' }
	| {
			readonly kind: 'turn-settled'
			readonly outcome: 'completed' | 'stopped' | 'failed'
	  }

export interface TerminalNotificationOutput {
	readonly isTTY?: boolean
	readonly write: (data: string) => void
}

export type TerminalNotificationResult =
	| { readonly kind: 'request-sent' }
	| { readonly kind: 'unavailable'; readonly detail: string }
	| { readonly kind: 'write-failed'; readonly detail: string }

/**
 * What an unset `tui.notifications` sends: the notices that bring you back to
 * Namzu. `agent-message` (the model's own `push_notification`) is never in it.
 */
export const DEFAULT_TERMINAL_NOTIFICATIONS: readonly TerminalNotificationEvent[] = [
	'turn-settled',
	'approval-required',
	'idle-prompt',
]

/** Whether one configured setting includes this semantic event. */
export function terminalNotificationEnabled(
	setting: boolean | readonly TerminalNotificationEvent[] | undefined,
	notification: TerminalNotification,
): boolean {
	// Unset means the three notices that bring you back; `false` is none.
	// `true` keeps meaning the two moments it always meant, without the idle
	// notice, which a list asks for by name: `['idle-prompt']`.
	if (setting === undefined) return DEFAULT_TERMINAL_NOTIFICATIONS.includes(notification.kind)
	if (setting === true) return notification.kind !== 'idle-prompt'
	if (!Array.isArray(setting)) return false
	return setting.includes(notification.kind)
}

/** Whether the setting lets the model raise a notification (`agent-message`, by name). */
export function agentNotificationEnabled(
	setting: boolean | readonly TerminalNotificationEvent[] | undefined,
): boolean {
	return Array.isArray(setting) && setting.includes('agent-message')
}

/**
 * Send one fixed, content-free notification request through Ink's stdout.
 *
 * Neither protocol acknowledges that a terminal displayed anything. Success
 * therefore means only that the request was written, never that a desktop
 * notification appeared or a bell was audible.
 */
export function writeTerminalNotification(
	notification: TerminalNotification,
	method: TerminalNotificationMethod,
	output: TerminalNotificationOutput,
): TerminalNotificationResult {
	if (!output.isTTY) {
		return { kind: 'unavailable', detail: 'stdout is not an interactive terminal' }
	}

	return emitTerminalNotification(notificationText(notification), method, output)
}

/**
 * Send one line the model wrote (the `push_notification` tool) through the same
 * protocols. The line is made safe first: an escape or bell inside it would end
 * the request early and let the rest run as terminal input.
 */
export function writeAgentTerminalNotification(
	message: string,
	method: TerminalNotificationMethod,
	output: TerminalNotificationOutput,
): TerminalNotificationResult {
	if (!output.isTTY) {
		return { kind: 'unavailable', detail: 'stdout is not an interactive terminal' }
	}
	const text = sanitizeLine(message, 200)
	if (text === '') return { kind: 'unavailable', detail: 'the message is empty' }
	return emitTerminalNotification(text, method, output)
}

function emitTerminalNotification(
	text: string,
	method: TerminalNotificationMethod,
	output: TerminalNotificationOutput,
): TerminalNotificationResult {
	try {
		if (method === 'bel') output.write('\x07')
		else if (method === 'kitty') {
			// Kitty's notification protocol (OSC 99): title, body, then a request
			// to focus the window when the notice is clicked, all under one id.
			const id = nextKittyId()
			output.write(`\x1b]99;i=${id}:d=0:p=title;${TITLE}\x07`)
			output.write(`\x1b]99;i=${id}:p=body;${text}\x07`)
			output.write(`\x1b]99;i=${id}:d=1:a=focus;\x07`)
		} else if (method === 'ghostty') output.write(`\x1b]777;notify;${TITLE};${text}\x07`)
		else output.write(`\x1b]9;${TITLE}: ${text}\x07`)
		return { kind: 'request-sent' }
	} catch (err) {
		return {
			kind: 'write-failed',
			detail: err instanceof Error ? err.message : String(err),
		}
	}
}

const TITLE = 'Namzu'

let kittyId = 0
/** Kitty groups the three writes of one notice by a small integer id. */
function nextKittyId(): number {
	kittyId = (kittyId + 1) % 10_000
	return kittyId
}

function notificationText(notification: TerminalNotification): string {
	if (notification.kind === 'approval-required') return 'approval required'
	if (notification.kind === 'idle-prompt') return 'waiting for your input'
	switch (notification.outcome) {
		case 'completed':
			return 'turn completed'
		case 'stopped':
			return 'turn needs attention'
		case 'failed':
			return 'turn failed'
	}
}
