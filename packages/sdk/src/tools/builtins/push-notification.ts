import { z } from 'zod'
import type { ToolDefinition } from '../../types/tool/index.js'
import { defineTool } from '../defineTool.js'

export const PUSH_NOTIFICATION_TOOL_NAME = 'push_notification'

/** The longest message one notification carries; the rest is cut. */
export const PUSH_NOTIFICATION_MAX_CHARS = 200

/** The least time between two notifications from one session. */
export const PUSH_NOTIFICATION_MIN_INTERVAL_MS = 60_000

const inputSchema = z.object({
	message: z
		.string()
		.min(1)
		.describe(
			`The notification text. One short line, under ${PUSH_NOTIFICATION_MAX_CHARS} characters; a longer one is cut. Say what finished or what you need. Never put a secret, a token or file contents in it.`,
		),
})

/** What the host did with one request. */
export type PushNotificationOutcome =
	| { readonly status: 'sent' }
	/** The person is at the terminal already, so a notification would repeat what they see. */
	| { readonly status: 'user-present' }
	/** The person turned notifications from the model off. */
	| { readonly status: 'disabled' }
	| { readonly status: 'unavailable'; readonly detail: string }

export interface PushNotificationToolOptions {
	/** Raise one notification. The message is already one safe line. */
	readonly notify: (message: string) => PushNotificationOutcome | Promise<PushNotificationOutcome>
	/** The clock, in milliseconds; a test hands its own. */
	readonly now?: () => number
	/** Overrides {@link PUSH_NOTIFICATION_MIN_INTERVAL_MS}. */
	readonly minIntervalMs?: number
}

function isStripped(code: number): boolean {
	return (
		code <= 0x1f ||
		(code >= 0x7f && code <= 0x9f) ||
		code === 0xad ||
		code === 0x061c ||
		code === 0x180e ||
		(code >= 0x200b && code <= 0x200f) ||
		(code >= 0x2028 && code <= 0x202e) ||
		(code >= 0x2060 && code <= 0x206f) ||
		code === 0xfeff ||
		(code >= 0xfff9 && code <= 0xfffb)
	)
}

/**
 * One safe line: control, format and bidirectional characters removed (a
 * terminal reads escape sequences in what it is shown), whitespace runs
 * collapsed, cut at the cap with an ellipsis.
 */
export function pushNotificationLine(text: string): string {
	let out = ''
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0
		if (code === 0x09 || code === 0x0a || code === 0x0d) out += ' '
		else if (!isStripped(code)) out += ch
	}
	out = out.replace(/\s+/g, ' ').trim()
	const chars = [...out]
	return chars.length > PUSH_NOTIFICATION_MAX_CHARS
		? `${chars.slice(0, PUSH_NOTIFICATION_MAX_CHARS - 1).join('')}…`
		: out
}

const DESCRIPTION = `Send a desktop notification to the person's terminal, to pull their attention back. Use it only when a long task has finished or you need a decision and they have probably walked away, or they asked for notifications. Do not use it for routine progress, for a quick task, or while they are in the conversation: it is not sent when they are at the terminal, and at most one goes out a minute. One short line; never a secret.`

/**
 * Raises a notification through the host. The host owns delivery (the tool
 * knows no terminal); the tool owns the message (one cleaned line, capped) and
 * the pace (one a minute per session, counted only for notifications sent).
 * Build it only where a person can see a notification; a host with nobody to
 * notify does not offer it.
 */
export function createPushNotificationTool(
	options: PushNotificationToolOptions,
): ToolDefinition<z.infer<typeof inputSchema>> {
	const now = options.now ?? Date.now
	const interval = options.minIntervalMs ?? PUSH_NOTIFICATION_MIN_INTERVAL_MS
	let lastSentAt: number | undefined
	return defineTool({
		name: PUSH_NOTIFICATION_TOOL_NAME,
		description: DESCRIPTION,
		inputSchema,
		category: 'custom',
		permissions: [],
		readOnly: true,
		destructive: false,
		concurrencySafe: false,
		presentCall: (input) => ({
			kind: 'generic',
			label: `Notify · ${pushNotificationLine(input.message)}`,
			presentation: 'activity',
		}),
		async execute(input) {
			const message = pushNotificationLine(input.message)
			if (message === '') {
				const text = 'Not sent: the message is empty once control characters are removed.'
				return { success: false, output: text, error: text }
			}
			const at = now()
			if (lastSentAt !== undefined && at - lastSentAt < interval) {
				const wait = Math.ceil((interval - (at - lastSentAt)) / 1000)
				return {
					success: true,
					output: `Not sent: a notification went out a moment ago (one a minute). Try again in ${wait}s only if it still matters.`,
				}
			}
			const outcome = await options.notify(message)
			switch (outcome.status) {
				case 'sent':
					lastSentAt = at
					return { success: true, output: 'Notification sent.', data: { message } }
				case 'user-present':
					return {
						success: true,
						output:
							'Not sent: the person is at the terminal, so your reply here already reaches them.',
					}
				case 'disabled':
					return {
						success: true,
						output: 'Not sent: the person has turned notifications from the model off.',
					}
				case 'unavailable':
					return { success: true, output: `Not sent: ${outcome.detail}` }
			}
		},
	})
}
