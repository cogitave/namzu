/**
 * Messages typed while a reply runs, kept on disk so a quit or a crash does not
 * lose them.
 *
 * What waits is the queue (Tab) and the messages a running reply has accepted
 * but not read yet (Return). Every change to that set is written to
 * `<session-id>/pending-input.json` beside the session log, as a whole new
 * snapshot, so the file always says what is waiting now and nothing else: a
 * message that was sent has left the set and the file with it. A resume reads
 * the file and puts the messages back in the box, in the order they were sent,
 * where the person decides; nothing is sent by itself, so a message is never
 * sent twice.
 *
 * Only a message the person typed is kept (the ones `isRecallableHumanPrompt`
 * names). A slash command, a peer's mail, a notice and a goal round have their
 * own records.
 */

import { readFileSync, rmSync } from 'node:fs'
import type { MessageAttachment } from '@namzu/sdk'

import { type QueuedPrompt, isRecallableHumanPrompt } from '../rounds/types.js'
import { writeJsonAtomic } from '../schedule/store/atomic.js'

/** A file larger than this is not read: it is not one this program wrote. */
const MAX_BYTES = 32 * 1024 * 1024

interface StoredMessage {
	readonly text: string
	readonly attachments?: readonly MessageAttachment[]
	readonly triggers?: readonly string[]
}

interface PendingInputFile {
	readonly v: 1
	readonly kind: 'pending-input'
	readonly messages: readonly StoredMessage[]
}

/** What a resume gives back: the box's content. */
export interface RestoredInput {
	readonly count: number
	readonly text: string
	readonly attachments: readonly MessageAttachment[]
	readonly triggers: readonly string[]
}

export const PENDING_INPUT_FILE = 'pending-input.json'

function messagesOf(prompts: readonly QueuedPrompt[]): StoredMessage[] {
	const out: StoredMessage[] = []
	for (const prompt of prompts) {
		if (!isRecallableHumanPrompt(prompt) || prompt.command === true) continue
		const text = prompt.recallText ?? prompt.text
		const attachments = prompt.attachments ?? []
		if (text.length === 0 && attachments.length === 0) continue
		out.push({
			text,
			...(attachments.length > 0 ? { attachments } : {}),
			...(prompt.triggers && prompt.triggers.length > 0 ? { triggers: prompt.triggers } : {}),
		})
	}
	return out
}

/** What is stored in `file`, or null when there is nothing (or nothing readable). */
export function readPendingInput(file: string): RestoredInput | null {
	let parsed: PendingInputFile
	try {
		const raw = readFileSync(file)
		if (raw.length > MAX_BYTES) return null
		parsed = JSON.parse(raw.toString('utf8')) as PendingInputFile
	} catch {
		return null
	}
	if (parsed?.kind !== 'pending-input' || parsed.v !== 1 || !Array.isArray(parsed.messages)) {
		return null
	}
	const messages = parsed.messages.filter(
		(m): m is StoredMessage => typeof m?.text === 'string' || Array.isArray(m?.attachments),
	)
	if (messages.length === 0) return null
	return {
		count: messages.length,
		text: messages.map((m) => (typeof m.text === 'string' ? m.text : '')).join('\n'),
		attachments: messages.flatMap((m) => (Array.isArray(m.attachments) ? m.attachments : [])),
		triggers: [
			...new Set(
				messages.flatMap((m) =>
					Array.isArray(m.triggers) ? m.triggers.filter((t) => typeof t === 'string') : [],
				),
			),
		],
	}
}

/**
 * Keeps one conversation's file equal to what is waiting.
 *
 * `sync` is called with the file of the conversation on screen and the whole
 * waiting set after each change. The first call for a file only adopts it: a
 * conversation that was just resumed starts with an empty queue, and writing
 * that would erase what the file still holds for the person to take back. A
 * file with nothing to say is removed, so a conversation that never queued
 * anything has no such file.
 */
export class PendingInputStore {
	#file: string | undefined
	/** The set last seen for `#file`; the file is touched only when the set differs from it. */
	#seen = '[]'
	/** The file of a conversation just left; empty sets for it are not written. */
	#left: string | undefined

	/** The conversation is being left with its messages still waiting: save them, and stop touching its file. */
	leave(file: string | undefined, prompts: readonly QueuedPrompt[]): void {
		if (!file) return
		const messages = messagesOf(prompts)
		// An empty set says nothing: the file may hold what a resume put in the box.
		if (messages.length > 0) this.#write(file, messages)
		this.#left = file
		this.#file = undefined
		this.#seen = '[]'
	}

	sync(file: string | undefined, prompts: readonly QueuedPrompt[]): void {
		if (!file) return
		const messages = messagesOf(prompts)
		const key = JSON.stringify(messages)
		if (file !== this.#file) {
			if (file === this.#left && messages.length === 0) return
			this.#file = file
			this.#left = undefined
			// A file adopted with an empty set keeps whatever it holds.
			this.#seen = '[]'
		}
		if (key === this.#seen) return
		this.#seen = key
		this.#write(file, messages)
	}

	#write(file: string, messages: readonly StoredMessage[]): void {
		try {
			if (messages.length === 0) rmSync(file, { force: true })
			else {
				writeJsonAtomic(file, {
					v: 1,
					kind: 'pending-input',
					messages,
				} satisfies PendingInputFile)
			}
		} catch {
			// A message that cannot be kept is still in the queue; the screen goes on.
		}
	}
}
