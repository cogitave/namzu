import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { applyEvent, emptyThread } from '../shared/projection.js'
import { CONTINUE_STOPPED_PROMPT, stoppedWorkSummary, turnNotice } from './transcript-layout.js'
import { livePhaseLabel } from './transcript-motion.js'
import { Transcript, redirectNotes } from './transcript.js'

const started = () => {
	const thread = applyEvent(emptyThread(), {
		kind: 'prompt',
		sessionId: 's',
		prompt: 'Clean up',
	})
	return applyEvent(thread, {
		kind: 'update',
		sessionId: 's',
		projectId: 'p',
		update: {
			kind: 'tool_call',
			toolCallId: 'c1',
			title: 'bash',
			status: 'pending',
			view: { kind: 'terminal', command: 'rm -rf build', output: '' },
		},
	})
}
const ended = (thread: ReturnType<typeof started>) => ({
	...thread,
	running: false,
	stopReason: 'cancelled',
})

it('shows the pane fallback notice outside the tool details', () => {
	const thread = applyEvent(started(), {
		kind: 'update',
		sessionId: 's',
		projectId: 'p',
		update: {
			kind: 'tool_call',
			toolCallId: 'browser',
			title: 'browser',
			status: 'completed',
			view: {
				kind: 'terminal',
				output: 'Fixture page',
				paneFallback: { reason: 'no-window' },
			},
		},
	})
	const html = renderToStaticMarkup(createElement(Transcript, { thread: ended(thread) }))
	expect(html).toContain('data-pane-fallback="no-window"')
	expect(html).toContain('The Browser pane couldn’t open. Namzu opened its own browser.')
})

describe('the notice under a stopped turn', () => {
	it('says an action that was waiting for an answer did not run', () => {
		let thread = applyEvent(started(), {
			kind: 'permission',
			request: {
				id: 'r1',
				sessionId: 's',
				projectId: 'p',
				calls: [
					{ id: 'c1', name: 'bash', input: { command: 'rm -rf build' }, isDestructive: true },
				],
			},
		})
		thread = applyEvent(thread, { kind: 'permission-cleared', sessionId: 's' })
		expect(turnNotice(ended(thread))).toBe(
			'Stopped. The command waiting for your answer was not run.',
		)
	})

	it('stays a bare Stopped when nothing was waiting', () => {
		expect(turnNotice(ended(started()))).toBe('Stopped.')
	})

	it('names the cause when the window was closed under the reply', () => {
		expect(turnNotice(ended(started()), true)).toBe('Stopped because Namzu was closed.')
		expect(turnNotice({ ...ended(started()), stopReason: 'end_turn' }, true)).toBeUndefined()
	})

	it('names the closing too when the engine only learned of the lost host on the next start', () => {
		// The host went away before it could write a stop; the next start closes the turn as failed.
		const lost = { ...ended(started()), stopReason: 'error', turns: { 1: { reason: 'error' } } }
		expect(turnNotice(lost as never, true)).toBe('Stopped because Namzu was closed.')
		expect(turnNotice(lost as never)).toBe('This reply could not finish.')
	})

	it('names the closing when the history only shows a turn with no recorded end', () => {
		const unfinished = {
			...ended(started()),
			stopReason: 'interrupted',
			turns: { 1: { reason: 'interrupted' } },
		}
		expect(turnNotice(unfinished as never, true)).toBe('Stopped because Namzu was closed.')
	})
})

describe('what a person said when they declined and asked for something else', () => {
	it('is listed so the transcript can show it in their words', () => {
		const thread = applyEvent(
			applyEvent(emptyThread(), {
				kind: 'prompt',
				sessionId: 's',
				prompt: 'Make a page',
			}),
			{
				kind: 'update',
				sessionId: 's',
				projectId: 'p',
				update: {
					kind: 'tool_call',
					toolCallId: 'c9',
					title: 'write',
					status: 'failed',
					view: { kind: 'generic', label: 'index.html', declined: { note: 'call it home.html' } },
				},
			},
		)
		expect(redirectNotes(thread, thread.timeline)).toEqual([
			expect.objectContaining({ text: 'call it home.html' }),
		])
	})
})

describe('the live line before the first action', () => {
	it('says Namzu is reading the message, then names the work once there is some', () => {
		const sent = applyEvent(
			applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'Make a page' }),
			{ kind: 'state', sessionId: 's', running: true, queued: [] },
		)
		expect(livePhaseLabel(sent)).toBe('Reading your message')
		expect(
			livePhaseLabel(
				applyEvent(started(), { kind: 'state', sessionId: 's', running: true, queued: [] }),
			),
		).toBe('Working')
	})
})

describe('what Namzu closing leaves in the conversation', () => {
	const finishedCall = (thread: ReturnType<typeof started>, id: string) =>
		applyEvent(thread, {
			kind: 'update',
			sessionId: 's',
			projectId: 'p',
			update: {
				kind: 'tool_call',
				toolCallId: id,
				title: 'bash',
				status: 'completed',
				view: { kind: 'terminal', command: 'ls', output: 'a' },
			},
		})
	const html = (thread: ReturnType<typeof started>, onContinueStopped?: () => void) =>
		renderToStaticMarkup(
			createElement(Transcript, { thread, closedWhileRunning: true, onContinueStopped }),
		)

	it('says what finished and what did not, from the reply’s own actions', () => {
		expect(stoppedWorkSummary(ended(started()))).toBe('The last action did not finish.')
		expect(stoppedWorkSummary(ended(finishedCall(started(), 'c1')))).toBe(
			'1 action finished before it stopped.',
		)
		const mixed = finishedCall(
			applyEvent(finishedCall(started(), 'c1'), {
				kind: 'update',
				sessionId: 's',
				projectId: 'p',
				update: {
					kind: 'tool_call',
					toolCallId: 'c2',
					title: 'bash',
					status: 'pending',
					view: { kind: 'terminal', command: 'x', output: '' },
				},
			}),
			'c3',
		)
		expect(stoppedWorkSummary(ended(mixed))).toBe(
			'2 actions finished before it stopped; 1 did not.',
		)
		expect(
			stoppedWorkSummary(
				ended(applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'Hi' })),
			),
		).toBeUndefined()
	})

	it('does not call an action that failed finished', () => {
		const failedCall = (thread: ReturnType<typeof started>, id: string) =>
			applyEvent(thread, {
				kind: 'update',
				sessionId: 's',
				projectId: 'p',
				update: {
					kind: 'tool_call',
					toolCallId: id,
					title: 'bash',
					status: 'failed',
					view: { kind: 'terminal', command: 'x', output: 'denied' },
				},
			})
		expect(stoppedWorkSummary(ended(failedCall(started(), 'c1')))).toBe(
			'1 action failed before it stopped.',
		)
		expect(stoppedWorkSummary(ended(failedCall(finishedCall(started(), 'c1'), 'c2')))).toBe(
			'1 action finished and 1 failed before it stopped.',
		)
	})

	it('offers one honest way forward: a new message, since the stopped reply cannot be resumed', () => {
		const out = html(ended(started()), () => {})
		expect(out).toContain('Stopped because Namzu was closed.')
		expect(out).toContain('Ask Namzu to continue')
		expect(out).toContain('This sends a new message. The stopped reply cannot be resumed.')
		expect(out).toContain('The last action did not finish.')
		expect(CONTINUE_STOPPED_PROMPT).toBe('Please continue from where you stopped.')
	})

	it('offers nothing to press where a message cannot be sent now, and nothing after an ordinary stop', () => {
		expect(html(ended(started()))).not.toContain('Ask Namzu to continue')
		const ordinary = renderToStaticMarkup(
			createElement(Transcript, { thread: ended(started()), onContinueStopped: () => {} }),
		)
		expect(ordinary).not.toContain('Ask Namzu to continue')
	})
})

describe('a turn a tool handed to the person', () => {
	it('has no "Paused." line and does not count the handing-off call as a failed command', async () => {
		const { turnAttention } = await import('./turn-attention.js')
		const at = (thread: ReturnType<typeof emptyThread>, update: unknown) =>
			applyEvent(thread, {
				kind: 'update',
				sessionId: 's',
				projectId: 'p',
				update,
				at: 2000,
			} as Parameters<typeof applyEvent>[1])
		let thread = applyEvent(
			applyEvent(emptyThread(), { kind: 'prompt', sessionId: 's', prompt: 'Go', at: 1000 }),
			{ kind: 'state', sessionId: 's', running: true, queued: [] },
		)
		const view = { kind: 'terminal', command: 'open the login page', output: '' }
		thread = at(thread, {
			kind: 'tool_call',
			toolCallId: 'call',
			title: 'bash',
			status: 'pending',
			view,
		})
		thread = at(thread, {
			kind: 'tool_call',
			toolCallId: 'call',
			title: 'bash',
			status: 'failed',
			view,
		})
		thread = { ...thread, running: false, stopReason: 'paused' }
		thread.turns[thread.turn] = { ...thread.turns[thread.turn], reason: 'paused' }
		const entries = thread.timeline.filter((entry) => entry.kind === 'tool')
		expect(turnNotice(thread)).toBe('Paused.')
		expect(turnAttention(thread, entries).failedCommands).toBe(1)
		thread.handoff = {
			turnId: 't1',
			checkpointId: 'c1',
			reason: 'Sign in to example.test',
			tool: 'bash',
		}
		expect(turnNotice(thread)).toBeUndefined()
		expect(turnAttention(thread, entries).failedCommands).toBe(0)
	})
})
