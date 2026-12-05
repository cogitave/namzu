import type { Message, RuntimeContextMessageKind, RuntimeContextMessageSource } from '@namzu/sdk'
import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'

/**
 * How the record of a `!` command is marked in the log: host context
 * (`host-observation`, a kind every engine knows) with this key. An engine that
 * does not know the key reads it as plain host context and writes it back
 * unchanged; none reads `key` on any kind but `turn-context`. A new kind would
 * be refused by an older engine's reader, so the mark is the key.
 */
export const OPERATOR_SHELL_KEY = 'operator-shell'

/** The source a `!` command's record carries. */
export const OPERATOR_SHELL_SOURCE = {
	type: 'runtime-context',
	kind: 'host-observation',
	key: OPERATOR_SHELL_KEY,
} as const satisfies RuntimeContextMessageSource

/** Whether a message is the record of a command the operator ran with `!`. */
export function isOperatorShellMessage(message: {
	readonly role: string
	readonly source?: unknown
}): boolean {
	if (message.role !== 'user') return false
	const source = message.source as RuntimeContextMessageSource | undefined
	return (
		source?.type === 'runtime-context' &&
		source.kind === 'host-observation' &&
		source.key === OPERATOR_SHELL_KEY
	)
}

const FILE_ATTACHMENT_KEY_PREFIX = 'file-attachment-'

/** Record the live count independently of any tag-like text inside an attachment. */
export function fileAttachmentSource(count: number): RuntimeContextMessageSource {
	return {
		type: 'runtime-context',
		kind: 'host-observation',
		key: `${FILE_ATTACHMENT_KEY_PREFIX}${count}`,
	}
}

/** The display count for inlined mention context, or undefined for other messages. */
export function fileAttachmentCount(message: Message): number | undefined {
	if (
		message.role !== 'user' ||
		message.source?.type !== 'runtime-context' ||
		message.source.kind !== 'host-observation'
	) {
		return undefined
	}
	const { key, deliveryRef } = message.source
	if (deliveryRef) return undefined
	if (key !== undefined) {
		if (!key.startsWith(FILE_ATTACHMENT_KEY_PREFIX)) return undefined
		const count = key.slice(FILE_ATTACHMENT_KEY_PREFIX.length)
		return /^\d{1,3}$/.test(count) ? Number(count) : undefined
	}
	// Older CLI sessions used an unkeyed observation. Their file frames start
	// at the first character, and each following file starts after a closing tag.
	if (message.content.startsWith('<file path="') && message.content.includes('\n</file>')) {
		return 1 + Array.from(message.content.matchAll(/\n<\/file>\n\n<file path="/g)).length
	}
	return undefined
}

export function isFileAttachmentMessage(message: Message): boolean {
	return fileAttachmentCount(message) !== undefined
}

/** Human label for provider-user-role context authored by the runtime. */
export function runtimeContextLabel(kind: RuntimeContextMessageKind): string {
	switch (kind) {
		case 'step-context':
			return 'Context for the next step'
		case 'advisory':
			return 'Second opinion'
		case 'answer-review':
			return 'Reviewed the answer'
		case 'auto-continuation':
			return 'Continued automatically'
		case 'hook-feedback':
			return 'Hook feedback'
		case 'job-exit':
			return 'Background command ended'
		case 'limit-finalization':
			return 'Wrapped up at a limit'
		case 'peer-message':
			return 'Message from another Namzu window'
		case 'person-message':
			return 'Message from another terminal of this account'
		case 'host-observation':
			return 'Pal activity'
		case 'channel-message':
			return 'Message from a connected channel'
		case 'peer-notice':
			return 'Notice from another Namzu window'
		case 'progress-nudge':
			return 'Asked to act'
		case 'reminder':
			return 'Reminder'
		case 'refusal-retry':
			return 'Retried after a stopped reply'
		case 'repeat-call':
			return 'Repeated call warning'
		case 'steering':
			return 'Guidance from Namzu'
		case 'structured-output':
			return 'Asked again for the required format'
		case 'task-completion':
			return 'Task finished'
		case 'turn-context':
			return 'Earlier context'
	}
}

/**
 * Whether a message is context the runtime wrote for the model alone: a hidden
 * reminder, inlined attachment data or the context a turn recorded.
 * Nothing the person reads (the live transcript, exports, a host's history
 * view) shows these.
 */
export function isModelOnlyContext(message: Message): boolean {
	return (
		message.role === 'user' &&
		message.source?.type === 'runtime-context' &&
		(message.source.kind === 'reminder' ||
			message.source.kind === 'turn-context' ||
			isFileAttachmentMessage(message))
	)
}

/** The longest a person's words are drawn on their one transcript line; the model and the log hold all of it. */
const PERSON_ROW_MAX = 400

/**
 * The words inside a recorded person message frame, or undefined when the content is not one. The frame is
 * the kernel's: tag, fixed header, closing statement, a blank line, the words, the closing tag with its
 * nonce on the last line. Anything else is not read as a person's words.
 */
export function personMessageWords(content: string): string | undefined {
	const lines = content.split('\n')
	const open = /^<person-message-([A-Za-z0-9]+) origin="another-terminal"/.exec(lines[0] ?? '')
	if (!open || lines.length < 5 || lines[3] !== '') return undefined
	if (lines[lines.length - 1] !== `</person-message-${open[1]}>`) return undefined
	return lines.slice(4, -1).join('\n')
}

/**
 * The transcript line for a recorded runtime-context message: the kernel's label, and for the person's own
 * message their words after it as one safe line (no line break, control or direction character), so a
 * reopened conversation and the watcher show what was said, as the live terminal does.
 */
export function runtimeContextRowLabel(message: Message): string {
	const kind =
		message.role === 'user' && message.source?.type === 'runtime-context'
			? message.source.kind
			: undefined
	if (kind === undefined) return ''
	if (isOperatorShellMessage(message)) return 'Shell command you ran'
	const label = runtimeContextLabel(kind)
	if (kind !== 'person-message') return label
	const words =
		message.role === 'user' && typeof message.content === 'string'
			? personMessageWords(message.content)
			: undefined
	return words === undefined ? label : `${label}: ${sanitizeLine(words, PERSON_ROW_MAX)}`
}
