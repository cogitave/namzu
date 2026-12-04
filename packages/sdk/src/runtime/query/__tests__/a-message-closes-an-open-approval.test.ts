import { describe, expect, it, vi } from 'vitest'

import type { HITLDecisionRequest, ToolCallSummary } from '../../../types/hitl/index.js'
import type { CheckpointId, SessionId, TurnId } from '../../../types/ids/index.js'
import { type ToolReviewPrompt, createReviewHandler } from '../review-policy.js'

/**
 * A person who writes instead of answering has not answered. The approval that was open (or about
 * to be shown) is closed, the call does not run, and the model is told nobody refused it.
 */

const call: ToolCallSummary = { id: 'c1', name: 'deploy', input: {}, isDestructive: false }

const request: HITLDecisionRequest = {
	type: 'tool_review',
	sessionId: 's' as SessionId,
	turnId: 't' as TurnId,
	checkpointId: 'k' as CheckpointId,
	toolCalls: [call],
}

/** A message box whose arrival the test controls. */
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

const transcript = () => []

describe('a message written while an approval is open', () => {
	it("closes the question, hands the prompt a closing signal, and refuses the call in nobody's name", async () => {
		const inbox = box()
		let seen: AbortSignal | undefined
		const prompt = vi.fn<ToolReviewPrompt>(
			(asked) =>
				new Promise(() => {
					seen = asked.signal
				}),
		)
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		const decided = handler(request, { transcript, waitForOperator: inbox.wait })
		await Promise.resolve()
		await Promise.resolve()
		expect(prompt).toHaveBeenCalledTimes(1)
		expect(seen?.aborted).toBe(false)
		inbox.arrive()
		const decision = await decided
		expect(seen?.aborted).toBe(true)
		expect(decision.action).toBe('reject_tools')
		if (decision.action !== 'reject_tools') return
		expect(decision.feedback).toMatch(/^\[Tool call not completed: a message from the user arrived/)
		expect(decision.feedback).toMatch(/Nobody refused it, so this is not the user's decision/)
		// Not the person's No: no decline is recorded and the turn goes on.
		expect(decision.declined).toBeUndefined()
		expect(decision.endTurn).toBeUndefined()
	})

	it('is not shown at all when the message was already waiting', async () => {
		const inbox = box()
		inbox.arrive()
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		const decision = await handler(request, { transcript, waitForOperator: inbox.wait })
		expect(prompt).not.toHaveBeenCalled()
		expect(decision.action).toBe('reject_tools')
	})

	it('leaves an answer the person gave first as their answer', async () => {
		const inbox = box()
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		const decision = await handler(request, { transcript, waitForOperator: inbox.wait })
		expect(decision).toEqual({ action: 'approve_tools' })
		// The wait was released with the answer: a message written later closes nothing.
		inbox.arrive()
	})

	it('asks as before when the host has no message box', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		expect(await handler(request, { transcript })).toEqual({ action: 'approve_tools' })
		expect(prompt.mock.calls[0]?.[0].signal).toBeUndefined()
	})

	it('a stopped turn ends the wait without turning it into a message', async () => {
		const inbox = box()
		const turn = new AbortController()
		const prompt = vi.fn<ToolReviewPrompt>(
			(asked) =>
				new Promise((_resolve, reject) => {
					asked.signal?.addEventListener('abort', () => reject(asked.signal?.reason), {
						once: true,
					})
				}),
		)
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		const decided = handler(request, {
			transcript,
			signal: turn.signal,
			waitForOperator: inbox.wait,
		})
		await Promise.resolve()
		await Promise.resolve()
		turn.abort(new Error('stopped'))
		await expect(decided).rejects.toThrow('stopped')
	})
})
