import { expect, it, vi } from 'vitest'
import {
	KEEP_WORKING,
	type MessageDialog,
	QUIT_AND_STOP,
	RunningReplyGuard,
	stopQuestion,
} from './running-reply-guard.js'

const dialogAnswering = (response: number) => {
	const showMessageBox = vi.fn(async () => ({ response }))
	return { dialog: { showMessageBox } satisfies MessageDialog, showMessageBox }
}

it('lets the app close without asking when nothing is running', () => {
	const { dialog, showMessageBox } = dialogAnswering(KEEP_WORKING)
	expect(new RunningReplyGuard(dialog).confirm({ replies: 0, jobs: 0 })).toBeUndefined()
	expect(showMessageBox).not.toHaveBeenCalled()
})

it('keeps working on cancellation and asks again on a later quit', async () => {
	const { dialog, showMessageBox } = dialogAnswering(KEEP_WORKING)
	const guard = new RunningReplyGuard(dialog)
	const work = { replies: 0, jobs: 1 }
	await expect(guard.confirm(work)).resolves.toBe(false)
	showMessageBox.mockResolvedValueOnce({ response: QUIT_AND_STOP })
	await expect(guard.confirm(work)).resolves.toBe(true)
	expect(guard.confirm(work)).toBeUndefined()
	expect(showMessageBox).toHaveBeenCalledTimes(2)
})

it('joins an open question even when the second snapshot is idle', async () => {
	let answer!: (result: { response: number }) => void
	const pending = new Promise<{ response: number }>((resolve) => {
		answer = resolve
	})
	const showMessageBox = vi.fn(() => pending)
	const guard = new RunningReplyGuard({ showMessageBox })
	const first = guard.confirm({ replies: 2, jobs: 1 })
	const second = guard.confirm({ replies: 0, jobs: 0 })
	expect(second).toBe(first)
	expect(showMessageBox).toHaveBeenCalledTimes(1)
	answer({ response: KEEP_WORKING })
	await expect(Promise.all([first, second])).resolves.toEqual([false, false])
})

it('says what quitting does to replies and keeps Keep working as the default', () => {
	const one = stopQuestion({ replies: 1, jobs: 0 })
	expect(one.title).toBe('A reply is still running')
	expect(one.message).toBe('A reply is still running.')
	expect(one.detail).toContain('stopped because Namzu was closed')
	expect(one.buttons[one.defaultId]).toBe('Keep working')
	expect(one.buttons[one.cancelId]).toBe('Keep working')
	expect(one.buttons[QUIT_AND_STOP]).toBe('Quit and stop')
	expect(stopQuestion({ replies: 3, jobs: 0 }).message).toBe('3 replies are still running.')
})

it('describes one or several background tasks', () => {
	expect(stopQuestion({ replies: 0, jobs: 1 })).toMatchObject({
		message: 'A background task is still running.',
		detail: 'If you quit now, Namzu stops it.',
	})
	expect(stopQuestion({ replies: 0, jobs: 2 })).toMatchObject({
		message: '2 background tasks are still running.',
		detail: 'If you quit now, Namzu stops them.',
	})
})

it('describes both kinds of work in the same question', () => {
	expect(stopQuestion({ replies: 2, jobs: 1 })).toMatchObject({
		title: 'Work is still running',
		message: '2 replies are still running. A background task is still running.',
		detail:
			'If you quit now, Namzu stops them. Each conversation will say it was stopped because Namzu was closed.',
	})
})
