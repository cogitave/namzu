import { afterEach, describe, expect, it, vi } from 'vitest'

import { MockLLMProvider } from '../../../provider/mock.js'
import { SessionTokenBudget } from '../../../store/budget/index.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { testToolset } from '../../../test-support/toolset.js'
import { buildAskUserQuestionTool } from '../../../tools/coordinator/ask-user-question.js'
import type { HITLResumeDecision, ResumeContext } from '../../../types/hitl/index.js'
import {
	generateProjectId,
	generateSessionId,
	generateTenantId,
	generateTopicId,
	generateTurnId,
} from '../../../utils/id.js'
import { DEFAULT_TOOL_TIMEOUT_MS } from '../executor.js'
import { drainQuery } from '../index.js'

/**
 * A question is a person's to answer, and a person takes as long as they
 * take. The executor's two-minute bound is for a tool call: at the bound it
 * gave up on the question, the model was told it timed out and ended the
 * turn, the card stayed on screen, and the answers the person then typed
 * went to a call nobody was waiting on. These tests run a real turn through
 * the executor with a fake clock past that bound.
 */

afterEach(() => {
	vi.useRealTimers()
})

const QUESTIONS = {
	questions: [
		{
			header: 'Approach',
			question: 'Which approach?',
			options: [
				{ label: 'Small', description: 'one file' },
				{ label: 'Large', description: 'many files' },
			],
		},
		{
			header: 'Colour',
			question: 'Which colour?',
			options: [
				{ label: 'Red', description: 'warm' },
				{ label: 'Blue', description: 'cool' },
			],
		},
	],
}

async function runTurn(opts: {
	handler: (signal: AbortSignal | undefined) => Promise<HITLResumeDecision>
	signal?: AbortSignal
}) {
	const seenSignals: (AbortSignal | undefined)[] = []
	const tool = buildAskUserQuestionTool({
		resumeHandler: async (_request, context?: ResumeContext) => {
			seenSignals.push(context?.signal)
			return opts.handler(context?.signal)
		},
	})
	const provider = new MockLLMProvider({
		turns: [
			{ toolCalls: [{ id: 'q1', name: 'ask_user_question', args: QUESTIONS }] },
			{ text: 'Thanks, carrying on.' },
		],
	})
	const turnId = generateTurnId()
	const sessionId = generateSessionId()
	const run = drainQuery({
		turnId,
		provider,
		toolsets: [testToolset(tool)],
		budget: SessionTokenBudget.create(100_000, { rootSessionId: sessionId, rootTurnId: turnId }),
		sessionLog: new InMemorySessionLog({ sessionId }),
		projectId: generateProjectId(),
		sessionId,
		topicId: generateTopicId(),
		tenantId: generateTenantId(),
		workingDirectory: process.cwd(),
		agentId: 'asker',
		agentName: 'Asker',
		messages: [{ role: 'user', content: 'ask me' }],
		...(opts.signal ? { signal: opts.signal } : {}),
		turnConfig: {
			model: 'mock',
			timeoutMs: 24 * 60 * 60_000,
			tokenBudget: 100_000,
			maxIterations: 3,
			permissionMode: 'auto',
		},
	})
	return { run, provider, seenSignals }
}

describe('a question waits for the person', () => {
	it('declares no deadline, so the executor default does not apply', () => {
		const tool = buildAskUserQuestionTool({ resumeHandler: async () => ({ action: 'continue' }) })
		expect(tool.timeoutMs).toBe(Number.POSITIVE_INFINITY)
	})

	it('delivers answers given long after the tool-call deadline', async () => {
		vi.useFakeTimers()
		let answer: ((decision: HITLResumeDecision) => void) | undefined
		const { run, provider } = await runTurn({
			handler: () =>
				new Promise<HITLResumeDecision>((resolve) => {
					answer = resolve
				}),
		})
		// Past the executor's deadline, then some: nothing may have moved.
		await vi.advanceTimersByTimeAsync(DEFAULT_TOOL_TIMEOUT_MS * 3)
		expect(provider.requests).toHaveLength(1)

		answer?.({
			action: 'answer_question',
			questionId: 'q1',
			selectedOptionIds: [],
			answers: [
				{ questionId: 'q1#0', selectedOptionIds: [], freeText: 'in my own words' },
				{ questionId: 'q1#1', selectedOptionIds: [], freeText: 'a bit late' },
			],
		})
		await vi.advanceTimersByTimeAsync(10)
		const result = await run
		expect(result.status).toBe('completed')
		expect(provider.requests).toHaveLength(2)
		const toolText = JSON.stringify(provider.requests[1]?.messages)
		expect(toolText).toContain('a bit late')
		expect(toolText).not.toContain('timed out')
	})

	it('hands the tool call its abort signal to the host, and a stopped turn closes the question', async () => {
		const caller = new AbortController()
		let seen: AbortSignal | undefined
		let closed = false
		const { run, seenSignals } = await runTurn({
			signal: caller.signal,
			handler: (signal) =>
				new Promise<HITLResumeDecision>((resolve) => {
					seen = signal
					signal?.addEventListener('abort', () => {
						closed = true
						resolve({ action: 'abort', reason: 'turn stopped' })
					})
				}),
		})
		await vi.waitFor(() => expect(seenSignals).toHaveLength(1))
		expect(seen).toBeDefined()
		caller.abort(new Error('person pressed Esc'))
		await run
		expect(closed).toBe(true)
	})
})
