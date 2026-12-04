import type { ThreadState } from '../shared/projection.js'
import type { AttachmentView } from '../shared/protocol.js'

/**
 * Messages typed while a reply runs, as the rows drawn at the end of the conversation. The ones sent
 * into the running reply come first, then the ones that wait for it to finish, in the order they will
 * be used, as the terminal draws them.
 */
export interface PendingRow {
	id: string
	kind: 'steer' | 'queued'
	text: string
	attachments?: AttachmentView[]
	/** What the row says about itself in plain words, under the message. */
	note: string
	/** A message already handed to the reply cannot be taken back or changed. */
	editable: boolean
}

export interface PendingMessages {
	rows: PendingRow[]
	/** Why waiting messages are not starting, once the reply that held them has stopped. */
	hold?: string
}

export const SENDING_NOTE = 'Sending to this reply'
export const UNCONFIRMED_NOTE = 'Delivery not confirmed'
export const AFTER_REPLY_NOTE = 'After this reply'
export const WAITING_NOTE = 'Waiting'
/**
 * A message that cannot reach the running reply (an engine that takes no new message, an attachment)
 * waits behind it, and a request open on the person stays open until they answer it.
 */
export const BEHIND_OPEN_REQUEST_NOTE =
	'After this reply. The request above stays open until you answer it'

function holdText(thread: Pick<ThreadState, 'stopReason'>): string {
	return thread.stopReason === 'error'
		? 'Paused after the failed reply · send a message to run them'
		: 'Paused after the stopped reply · send a message to run them'
}

export function pendingMessages(
	thread: Pick<ThreadState, 'running' | 'stopReason' | 'liveInputs' | 'queuedItems'> &
		Partial<Pick<ThreadState, 'permissions'>>,
): PendingMessages {
	const parked =
		!thread.running && thread.queuedItems.length > 0 && thread.stopReason !== 'end_turn'
	const steers: PendingRow[] = thread.running
		? thread.liveInputs
				.filter((item) => item.status !== 'delivered')
				.map((item) => ({
					id: item.id,
					kind: 'steer' as const,
					text: item.prompt,
					note: item.status === 'unknown' ? UNCONFIRMED_NOTE : SENDING_NOTE,
					editable: false,
				}))
		: []
	const behindOpenRequest = thread.running && (thread.permissions?.length ?? 0) > 0
	const queued: PendingRow[] = thread.queuedItems.map((item) => ({
		id: item.id,
		kind: 'queued' as const,
		text: item.prompt,
		...(item.attachments?.length ? { attachments: item.attachments } : {}),
		note: parked ? WAITING_NOTE : behindOpenRequest ? BEHIND_OPEN_REQUEST_NOTE : AFTER_REPLY_NOTE,
		editable: true,
	}))
	return {
		rows: [...steers, ...queued],
		...(parked ? { hold: holdText(thread) } : {}),
	}
}
