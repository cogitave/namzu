/** What the window needs from Electron's dialog, so the question can be tested without Electron. */
export interface MessageDialog {
	showMessageBox(options: {
		type: 'warning'
		title: string
		message: string
		detail: string
		buttons: string[]
		defaultId: number
		cancelId: number
		noLink: boolean
	}): Promise<{ response: number }>
}

export const KEEP_WORKING = 0
export const QUIT_AND_STOP = 1

interface ShutdownWork {
	replies: number
	jobs: number
}

/** The wording, kept in one place so the question and its tests agree. */
export function stopQuestion({ replies, jobs }: ShutdownWork) {
	const reply =
		replies === 1 ? 'A reply is still running.' : `${replies} replies are still running.`
	const background =
		jobs === 1
			? 'A background task is still running.'
			: `${jobs} background tasks are still running.`
	const message = replies ? (jobs ? `${reply} ${background}` : reply) : background
	const consequence = `If you quit now, Namzu stops ${replies + jobs === 1 ? 'it' : 'them'}.`
	const replyRecord =
		replies === 1
			? 'The conversation will say it was stopped because Namzu was closed.'
			: 'Each conversation will say it was stopped because Namzu was closed.'
	return {
		type: 'warning' as const,
		title: replies && jobs ? 'Work is still running' : message.slice(0, -1),
		message,
		detail: replies ? `${consequence} ${replyRecord}` : consequence,
		buttons: ['Keep working', 'Quit and stop'],
		defaultId: KEEP_WORKING,
		cancelId: KEEP_WORKING,
		noLink: true,
	}
}

/**
 * Asks before quitting while work runs. A second close request joins the open question.
 */
export class RunningReplyGuard {
	private asking: Promise<boolean> | undefined
	private confirmed = false
	constructor(private readonly dialog: MessageDialog) {}
	/** Returns undefined when quitting can proceed without a question. */
	confirm(work: ShutdownWork): Promise<boolean> | undefined {
		if (this.asking) return this.asking
		if (this.confirmed || (work.replies === 0 && work.jobs === 0)) return
		this.asking = this.dialog
			.showMessageBox(stopQuestion(work))
			.then((result) => {
				this.confirmed = result.response === QUIT_AND_STOP
				return this.confirmed
			})
			.finally(() => {
				this.asking = undefined
			})
		return this.asking
	}
}
