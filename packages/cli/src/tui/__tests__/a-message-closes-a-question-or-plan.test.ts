import { describe, expect, it, vi } from 'vitest'

import type { PlanApprovalFn } from '../../plan/approval.js'
import type { QuestionFn, UserQuestion } from '../agent.js'
import {
	PLAN_CLOSED_BY_MESSAGE,
	planApprovalClosedByMessage,
	questionClosedByMessage,
} from '../message-closes-ask.js'

/**
 * A person who writes instead of answering a question, or deciding on a plan, has settled it:
 * the card comes down and the model is told nothing was picked and nothing assumed.
 */

function box() {
	const waiters = new Set<() => void>()
	let waiting = false
	return {
		arrive() {
			waiting = true
			for (const wake of [...waiters]) wake()
		},
		wait: (signal: AbortSignal): Promise<void> => {
			if (signal.aborted) return Promise.reject(signal.reason)
			if (waiting) return Promise.resolve()
			return new Promise((resolve, reject) => {
				const wake = () => {
					waiters.delete(wake)
					resolve()
				}
				waiters.add(wake)
				signal.addEventListener(
					'abort',
					() => {
						waiters.delete(wake)
						reject(signal.reason)
					},
					{ once: true },
				)
			})
		},
	}
}

const question = { question: 'Which one?', options: [] } as unknown as UserQuestion
const plan = { plan: 'Do it', planPath: '/p', bypassAvailable: false }

describe('a message written while a question is open', () => {
	it('closes the card (its signal fires) and answers "talk it over"', async () => {
		const inbox = box()
		let seen: AbortSignal | undefined
		const ask: QuestionFn = (_q, signal) =>
			new Promise(() => {
				seen = signal
			})
		const wrapped = questionClosedByMessage(ask, inbox.wait)
		const answered = wrapped(question)
		await Promise.resolve()
		await Promise.resolve()
		expect(seen?.aborted).toBe(false)
		inbox.arrive()
		expect(await answered).toEqual({ kind: 'discuss' })
		expect(seen?.aborted).toBe(true)
	})

	it('is not shown when the message was already waiting', async () => {
		const inbox = box()
		inbox.arrive()
		const ask = vi.fn<QuestionFn>(async () => ({ kind: 'skip' }))
		expect(await questionClosedByMessage(ask, inbox.wait)(question)).toEqual({ kind: 'discuss' })
		expect(ask).not.toHaveBeenCalled()
	})

	it('keeps the answer the person gave first', async () => {
		const inbox = box()
		const ask: QuestionFn = async () => ({ kind: 'answer', selectedOptionIds: ['a'] })
		expect(await questionClosedByMessage(ask, inbox.wait)(question)).toEqual({
			kind: 'answer',
			selectedOptionIds: ['a'],
		})
	})

	it('treats a stopped turn as the turn ending, not as a message', async () => {
		const inbox = box()
		const turn = new AbortController()
		const ask: QuestionFn = (_q, signal) =>
			new Promise((_resolve, reject) => {
				signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
			})
		const answered = questionClosedByMessage(ask, inbox.wait)(question, turn.signal)
		await Promise.resolve()
		await Promise.resolve()
		turn.abort(new Error('stopped'))
		await expect(answered).rejects.toThrow('stopped')
	})
})

describe('a message written while a plan waits for approval', () => {
	it('keeps planning and says nobody decided', async () => {
		const inbox = box()
		const ask: PlanApprovalFn = () => new Promise(() => {})
		const answered = planApprovalClosedByMessage(ask, inbox.wait)(plan)
		await Promise.resolve()
		await Promise.resolve()
		inbox.arrive()
		expect(await answered).toEqual({ kind: 'keep-planning', feedback: PLAN_CLOSED_BY_MESSAGE })
		expect(PLAN_CLOSED_BY_MESSAGE).toMatch(/neither approved nor turned down/)
	})
})
