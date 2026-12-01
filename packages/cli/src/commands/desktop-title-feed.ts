import type { SessionEvent, SessionId, TurnId } from '@namzu/sdk'
import { createTitleAttempts, generateTitle } from '../integrations/sessions/ai-title.js'
import type { SideModel } from '../integrations/small-model/side-model.js'

/**
 * The name the small model gives a conversation, told to the desktop so its
 * sidebar and header can show it in place of the first words typed.
 *
 * The terminal asks for the same name on each message until the conversation
 * has one (`ai-title.ts`); this is the desktop host following the same rule
 * through the same `createTitleAttempts`: beside a turn, one request at a time
 * per conversation, saying the result as one `namzu/` notification. A request
 * that gives nothing says nothing: the desktop keeps what it already shows and
 * the next message asks again.
 */
export const TITLE_NOTIFICATION = 'namzu/session/title'

/** Longest title the desktop is sent, in characters. */
export const TITLE_NOTIFICATION_MAX = 60

export interface TitleNotification {
	readonly sessionId: string
	/** One line, at most {@link TITLE_NOTIFICATION_MAX} characters, in the language of the message. */
	readonly title: string
}

/** A title cut to the length the desktop takes, on a word edge when one is near. */
export function fitTitle(title: string): string {
	if (title.length <= TITLE_NOTIFICATION_MAX) return title
	const cut = title.slice(0, TITLE_NOTIFICATION_MAX - 1)
	const space = cut.lastIndexOf(' ')
	const kept = space >= TITLE_NOTIFICATION_MAX / 2 ? cut.slice(0, space) : cut
	return `${kept.trimEnd()}…`
}

export interface TitleFeedOptions {
	readonly notify: (method: string, params: Record<string, unknown>) => void
	/** The small model of the conversation, or `undefined` when it has none. */
	readonly sideModel: (sessionId: string) => SideModel | undefined
	/** Whether the conversation already has a name worth keeping. */
	readonly hasTitle: (sessionId: string) => Promise<boolean>
	/** Saves the title in the conversation's record; rejects while a turn holds the log. */
	readonly save: (sessionId: string, title: string) => Promise<unknown>
	/** Whether no turn of the conversation is running or about to start; the log is only written then. */
	readonly idle: (sessionId: string) => boolean
	/** Longest a request may take. */
	readonly timeoutMs?: number
}

export interface TitleFeed {
	/** A message of a conversation that may have no name yet: the next `turn_started` of that conversation asks for it. */
	expect(sessionId: string, message: string): void
	/** Every event of the conversation; starts the request at its turn's start. */
	observe(sessionId: string, event: SessionEvent): void
	/** Tries to save names that were told but not yet kept; call when a turn ends. */
	flush(sessionId: string): Promise<void>
	/** Settles once a save under way for the conversation is over; a turn waits for it before it claims the log. */
	saved(sessionId: string): Promise<void>
}

export function createTitleFeed(options: TitleFeedOptions): TitleFeed {
	const waiting = new Map<string, string>()
	const attempts = createTitleAttempts()
	const unsaved = new Map<string, string>()
	const saving = new Map<string, Promise<void>>()
	const flush = async (sessionId: string): Promise<void> => {
		const title = unsaved.get(sessionId)
		// A save claims the conversation's log for a moment; a turn that starts in that moment would be
		// refused it, so a save only begins while no turn is running, and a turn waits for one under way.
		if (title === undefined || saving.has(sessionId) || !options.idle(sessionId)) return
		const run = (async () => {
			try {
				await options.save(sessionId, title)
				if (unsaved.get(sessionId) === title) unsaved.delete(sessionId)
			} catch {
				/* A turn holds the log; the next turn's end tries again. */
			}
		})()
		saving.set(sessionId, run)
		await run
		saving.delete(sessionId)
	}
	return {
		expect(sessionId, message) {
			if (attempts.isSettled(sessionId)) return
			waiting.set(sessionId, message)
		},
		observe(sessionId, event) {
			if (event.type !== 'turn_started') return
			const message = waiting.get(sessionId)
			if (message === undefined) return
			waiting.delete(sessionId)
			const side = options.sideModel(sessionId)
			if (!side || !attempts.begin(sessionId)) return
			void (async () => {
				try {
					if (await options.hasTitle(sessionId)) {
						attempts.settle(sessionId)
						return
					}
					const generated = await generateTitle({
						sideModel: side,
						sessionId: sessionId as SessionId,
						turnId: event.turnId as TurnId,
						message,
						signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
					})
					if (generated === undefined) {
						attempts.fail(sessionId)
						return
					}
					attempts.settle(sessionId)
					const title = fitTitle(generated)
					unsaved.set(sessionId, title)
					const body: TitleNotification = { sessionId, title }
					options.notify(TITLE_NOTIFICATION, { ...body })
					await flush(sessionId)
				} catch {
					attempts.fail(sessionId)
				}
			})()
		},
		flush,
		saved: async (sessionId) => {
			await saving.get(sessionId)
		},
	}
}
