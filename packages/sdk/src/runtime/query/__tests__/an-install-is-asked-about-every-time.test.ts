import { describe, expect, it, vi } from 'vitest'

import type { HITLDecisionRequest, ToolCallSummary } from '../../../types/hitl/index.js'
import type { CheckpointId, SessionId, TurnId } from '../../../types/ids/index.js'
import { type ToolReviewPrompt, createReviewHandler, mustAskPerson } from '../review-policy.js'

/**
 * A call the dangerous-command floor marked as installing software (an
 * install, an installer, a download that is run) is asked about every time in
 * `prompt` and `accept-edits`. "Allow for this conversation" is an answer about
 * ordinary calls and does not cover it; a skill's pre-approval does not either.
 * `bypass` and the unattended mode are what a person chose to stop asking in,
 * so they lift it like any other question of the floor.
 */

function review(...toolCalls: ToolCallSummary[]): HITLDecisionRequest {
	return {
		type: 'tool_review',
		sessionId: 's' as SessionId,
		turnId: 't' as TurnId,
		checkpointId: 'c' as CheckpointId,
		toolCalls,
	}
}

const ordinary: ToolCallSummary = {
	id: 'o1',
	name: 'bash',
	input: { command: 'echo hello > note.txt' },
	isDestructive: false,
	authorization: { decision: 'review' },
}

const install: ToolCallSummary = {
	id: 'i1',
	name: 'bash',
	input: { command: 'python -m pip install requests' },
	isDestructive: false,
	authorization: { decision: 'review', installs: true },
}

describe('an install under a remembered approve-all', () => {
	it('is part of mustAskPerson, so every host keeps the question', () => {
		expect(mustAskPerson(install)).toBe(true)
		expect(mustAskPerson(ordinary)).toBe(false)
	})

	it('still answers an ordinary call without asking', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt, remembered: { all: true } })
		expect(await handler(review(ordinary))).toEqual({ action: 'approve_tools' })
		expect(prompt).not.toHaveBeenCalled()
	})

	it.each(['prompt', 'accept-edits'] as const)(
		'is asked about in %s even after approve-all',
		async (mode) => {
			const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
			const handler = createReviewHandler({ mode, prompt, remembered: { all: true } })
			expect(await handler(review(install))).toEqual({ action: 'approve_tools' })
			expect(prompt).toHaveBeenCalledTimes(1)
			expect(prompt.mock.calls[0]?.[0].toolCalls[0]?.input).toEqual(install.input)
		},
	)

	it('is asked about when it shares a batch with ordinary calls', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'reject', feedback: 'no' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt, remembered: { all: true } })
		expect(await handler(review(ordinary, install))).toMatchObject({ action: 'reject_tools' })
		expect(prompt).toHaveBeenCalledTimes(1)
	})

	it('is not what an approve-all to it remembers: the next ordinary call is still asked', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve-all' }))
		const remembered = { all: false }
		const handler = createReviewHandler({ mode: 'prompt', prompt, remembered })
		await handler(review(install))
		expect(remembered.all).toBe(false)
		await handler(review(ordinary))
		expect(prompt).toHaveBeenCalledTimes(2)
	})

	it('is not pre-approved by a skill whose allowed-tools names the tool', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'prompt', prompt })
		const granted: ToolCallSummary = {
			...install,
			skillGrant: { skill: 'setup', pattern: 'bash' } as never,
		}
		await handler(review(granted))
		expect(prompt).toHaveBeenCalledTimes(1)
	})

	it('is refused in strict mode and in plan mode without asking, like every other question', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		for (const mode of ['strict', 'plan'] as const) {
			const handler = createReviewHandler({ mode, prompt })
			expect(await handler(review(install))).toMatchObject({ action: 'reject_tools' })
		}
		expect(prompt).not.toHaveBeenCalled()
	})

	it('is lifted by bypass, which is what a person chose to stop asking in', async () => {
		const prompt = vi.fn<ToolReviewPrompt>(async () => ({ kind: 'approve' }))
		const handler = createReviewHandler({ mode: 'bypass', prompt })
		expect(await handler(review(install))).toEqual({ action: 'approve_tools' })
		expect(prompt).not.toHaveBeenCalled()
	})
})
