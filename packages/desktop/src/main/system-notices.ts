import { FINISHED_NOTICE_AFTER_MS } from '../shared/settings-protocol.js'

export type NoticeKind = 'needs-you' | 'finished' | 'failed'

/** What the system is asked to show. Only a single finished reply's opening words come from a conversation. */
export interface NoticePayload {
	/** The project's name, or "Namzu" for several conversations at once. */
	title: string
	/** One of the fixed sentences below, or, for one finished reply, its opening words. */
	body: string
	silent: boolean
}

export interface NoticeSettings {
	/** Only `banner` shows a system notification; `badge` is the icon count, which is not this class's. */
	permission: 'off' | 'badge' | 'banner'
	question: 'off' | 'badge' | 'banner'
	finished: 'off' | 'banner'
	failed: 'off' | 'banner'
	sound: boolean
}

export interface NoticeHost {
	/** The platform can show notifications; when it cannot, the icon badge is all there is. */
	supported(): boolean
	/** Some Namzu window has focus. */
	windowFocused(): boolean
	/** Shows one notification; `onClick` runs when the person clicks it. */
	show(payload: NoticePayload, onClick: () => void): { close(): void } | undefined
	now(): number
	/** Runs `run` after `ms`; returns a cancel. */
	schedule(ms: number, run: () => void): () => void
	/** How long events fold into one notification; defaults to `FOLD_MS`. */
	foldMs?(): number
	/** A turn must run at least this long to be worth a "finished" notification; defaults to `FINISHED_NOTICE_AFTER_MS` (a turn that ran exactly that long counts). */
	finishedAfterMs?(): number
	/** Read on every event: the settings can change while the app runs. */
	settings(): NoticeSettings
	/** The name of the project a conversation belongs to. */
	projectName(conversationId: string): string | undefined
	/** Focus a window and show that conversation. */
	open(conversationId: string): void
}

/** The only sentences a notification body can hold. */
export const NOTICE_SENTENCES: Record<NoticeKind, string> = {
	'needs-you': 'A conversation needs your answer',
	finished: 'Finished',
	failed: 'Stopped with an error',
}

/** How many characters of a finished reply a notification shows. */
export const PREVIEW_CHARS = 80

/**
 * The opening of a reply as one line for a notification: runs of whitespace (line breaks included)
 * become one space, the text is trimmed, and a reply longer than {@link PREVIEW_CHARS} characters is
 * cut there and ends in an ellipsis. Counted in characters, not code units, so a cut never splits an
 * emoji. A reply with nothing to show (empty, or only whitespace) gives `undefined`.
 */
export function replyPreview(reply: string | undefined): string | undefined {
	const line = reply?.replace(/\s+/g, ' ').trim()
	if (!line) return undefined
	const characters = Array.from(line)
	return characters.length <= PREVIEW_CHARS
		? line
		: `${characters.slice(0, PREVIEW_CHARS).join('').trimEnd()}…`
}

/** Events arriving within this long of the first one are shown as one notification. */
export const FOLD_MS = 3000

const GROUP_SENTENCES: Record<NoticeKind, (count: number) => string> = {
	'needs-you': (count) => `${count} conversations need your answer`,
	finished: (count) => `${count} conversations finished`,
	failed: (count) => `${count} conversations stopped with an error`,
}

const FALLBACK_TITLE = 'Namzu'

/**
 * A system notification for the three moments that matter while the person is somewhere else: a
 * conversation needs an answer, a turn finished, a turn stopped with an error. It shows only while
 * no Namzu window is focused, says the project's name and one fixed sentence, except that one
 * finished reply says its first {@link PREVIEW_CHARS} characters in the sentence's place (never a
 * file name, a command or a tool's output; a turn that ended with no reply text keeps the sentence),
 * shows a conversation at most once per
 * kind until the person comes back, and folds events that arrive close together into one. It uses
 * the platform's own notification, so the system's do-not-disturb applies. Pure: no Electron, no
 * real clock; the host is injected.
 */
export class SystemNotices {
	private waitingPermission = new Set<string>()
	private waitingQuestion = new Set<string>()
	private started = new Map<string, number>()
	private previews = new Map<string, string>()
	private batch = new Map<NoticeKind, string[]>()
	private cancelFold: (() => void) | undefined
	private shown = new Set<string>()
	private open: { close(): void }[] = []

	constructor(private readonly host: NoticeHost) {}

	/**
	 * The conversations waiting on the person changed: `permission` for an approval, `question` for
	 * a question. Only a conversation that was not waiting for that before is an event; one that
	 * was already waiting when the window lost focus is not.
	 */
	needsYou(permission: readonly string[], question: readonly string[] = []): void {
		const settings = this.host.settings()
		const beforePermission = this.waitingPermission
		const beforeQuestion = this.waitingQuestion
		this.waitingPermission = new Set(permission)
		this.waitingQuestion = new Set(question)
		for (const id of this.waitingPermission)
			if (!beforePermission.has(id) && settings.permission === 'banner') this.raise('needs-you', id)
		for (const id of this.waitingQuestion)
			if (!beforeQuestion.has(id) && settings.question === 'banner') this.raise('needs-you', id)
	}

	/** A turn began; the clock starts for the "finished" threshold. */
	turnStarted(id: string): void {
		this.started.set(id, this.host.now())
	}

	/**
	 * A turn ended. `outcome` is what the app knows, not what the model said: `finished` for a
	 * normal end, `failed` for an error, `other` for a stop the person asked for. A Pal's turn
	 * is background work and never notifies when it ends. `reply` is the final answer's text, read
	 * only for a finished turn.
	 */
	turnEnded(
		id: string,
		outcome: 'finished' | 'failed' | 'other',
		pal: boolean,
		reply?: string,
	): void {
		const began = this.started.get(id)
		this.started.delete(id)
		if (pal || outcome === 'other') return
		if (outcome === 'finished') {
			if (
				began === undefined ||
				this.host.now() - began < (this.host.finishedAfterMs?.() ?? FINISHED_NOTICE_AFTER_MS)
			)
				return
			const preview = replyPreview(reply)
			if (preview === undefined) this.previews.delete(id)
			else this.previews.set(id, preview)
			this.raise('finished', id)
		} else this.raise('failed', id)
	}

	/** A conversation is gone: it keeps nothing here. */
	forget(id: string): void {
		this.waitingPermission.delete(id)
		this.waitingQuestion.delete(id)
		this.started.delete(id)
		this.previews.delete(id)
		for (const kind of Object.keys(NOTICE_SENTENCES) as NoticeKind[])
			this.shown.delete(`${kind}:${id}`)
	}

	/** A window gained focus: whatever was waiting to be shown or was shown is moot. */
	focused(): void {
		this.cancelFold?.()
		this.cancelFold = undefined
		this.batch.clear()
		this.previews.clear()
		this.shown.clear()
		const open = this.open.splice(0)
		for (const notice of open) notice.close()
	}

	private enabled(kind: NoticeKind): boolean {
		const settings = this.host.settings()
		// A waiting conversation was already checked against its own level when it arrived.
		return kind === 'needs-you'
			? true
			: (kind === 'failed' ? settings.failed : settings.finished) === 'banner'
	}

	private raise(kind: NoticeKind, id: string): void {
		if (!this.host.supported() || !this.enabled(kind) || this.host.windowFocused()) return
		const key = `${kind}:${id}`
		if (this.shown.has(key)) return
		const ids = this.batch.get(kind) ?? []
		if (ids.includes(id)) return
		ids.push(id)
		this.batch.set(kind, ids)
		if (!this.cancelFold)
			this.cancelFold = this.host.schedule(this.host.foldMs?.() ?? FOLD_MS, () => this.flush())
	}

	private flush(): void {
		this.cancelFold = undefined
		const batch = [...this.batch.entries()]
		this.batch.clear()
		// The person may have come back while the events were folding.
		if (this.host.windowFocused()) return
		const silent = !this.host.settings().sound
		for (const [kind, ids] of batch) {
			for (const id of ids) this.shown.add(`${kind}:${id}`)
			const first = ids[0]
			if (first === undefined) continue
			const single = ids.length === 1
			const payload: NoticePayload = {
				title: single ? (this.host.projectName(first) ?? FALLBACK_TITLE) : FALLBACK_TITLE,
				body: single
					? ((kind === 'finished' ? this.previews.get(first) : undefined) ?? NOTICE_SENTENCES[kind])
					: GROUP_SENTENCES[kind](ids.length),
				silent,
			}
			const notice = this.host.show(payload, () => this.host.open(first))
			if (notice) this.open.push(notice)
		}
		this.previews.clear()
	}
}
