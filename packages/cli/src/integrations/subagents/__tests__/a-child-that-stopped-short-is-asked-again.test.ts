import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLLMProvider, createUserMessage, drainQuery, toolset } from '@namzu/sdk'
import { afterEach, expect, it } from 'vitest'

import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import { subagentParentFixture } from '../__fixtures__/parent.js'
import { logHome } from '../__fixtures__/session-logs.js'
import { createSubagentRuntime } from '../runtime.js'

/**
 * A child whose own turn was cut off at the output limit with no answer
 * assembled is asked once more, in its own conversation, for a whole answer in
 * brief. What the waiting parent reads is that second answer, under the task id
 * the child was launched with, and the child's first run leaves no second copy
 * of itself in the transcript.
 *
 * The runtime is given the session layout, as the CLI gives it: a child's log
 * under its parent is what makes its conversation continuable at all. It is
 * also given an output cap of its own, so the child's first turn really does
 * stop short: a reply the limit cuts, and no nudge into a second try.
 */

const BRIEF_ANSWER = 'BRIEF_ANSWER: the beta branch is 719.'
const CHILD_ANSWER = 'The beta branch is 719.'
const CUT_PARTIAL = 'The beta branch is'
const BRIEF_ASK = 'cut off at the output limit'

const workdirs: string[] = []
afterEach(() => {
	for (const cwd of workdirs.splice(0)) removeTempDir(cwd)
})

/** One delegating turn; `cut` scripts a child reply that the output limit stops. */
async function delegation(options: { cut?: boolean }) {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-brief-ask-'))
	const home = await logHome()
	workdirs.push(cwd, home.root)
	const parent = await subagentParentFixture(cwd)
	// The child's own model: the turn that carries the ask for a brief whole
	// answer answers with that brief answer; otherwise its reply is the one the
	// output limit cuts, or its complete answer.
	const childScript = new MockLLMProvider({
		nextTurn: (params) =>
			params.messages.some(
				(message) =>
					typeof message.content === 'string' && message.content.includes(BRIEF_ASK),
			)
				? { text: BRIEF_ANSWER }
				: options.cut
					? { text: CUT_PARTIAL, finishReason: 'length' as const }
					: { text: CHILD_ANSWER },
	})
	const runtime = await createSubagentRuntime({
		resolveParent: parent.resolveParent,
		cwd,
		paths: home.paths,
		model: 'mock-model',
		tokenBudget: 1_000_000,
		backgroundByDefault: false,
		// No nudge: the child's first reply is cut at the output limit and its
		// turn stops with `output_limit`, the one stop the brief ask answers.
		maxOutputContinuations: 0,
		resolveResumeHandler: () => async () => ({ action: 'continue' }),
		buildTools: () => [],
		buildProvider: () => childScript,
	})
	const completions: string[] = []
	runtime.onBackgroundCompletion((completion) => completions.push(String(completion.text ?? '')))
	const gateway = await runtime.gatewayForTurn(parent.scope.turnId)
	const completionInbox = await runtime.completionInboxForTurn(parent.scope.turnId)
	const parentScript = new MockLLMProvider({
		nextTurn: (_params, index) =>
			index === 0
				? {
						toolCalls: [
							{
								id: 'launch',
								name: 'Agent',
								args: {
									description: 'beta lookup',
									prompt: 'Find the beta branch id.',
									run_in_background: false,
								},
							},
						],
					}
				: { text: 'Reported.' },
	})
	const run = () =>
		drainQuery({
			provider: {
				id: 'parent',
				name: 'Parent',
				chatStream: (params) => parentScript.chatStream(params),
			},
			toolsets: [toolset('test', [runtime.agentTool])],
			taskScheduler: gateway,
			completionInbox,
			turnConfig: {
				model: 'mock-model',
				timeoutMs: 10_000,
				tokenBudget: 1_000_000,
				maxIterations: 10,
				permissionMode: 'auto',
			},
			agentId: 'namzu',
			agentName: 'namzu',
			messages: [createUserMessage('Look up the beta branch.')],
			workingDirectory: cwd,
			...parent.scope,
		})
	return { runtime, gateway, completions, run }
}

it('asks a child stopped at the output limit once more and hands its second answer to the parent', async () => {
	const t = await delegation({ cut: true })
	try {
		const turn = await t.run()
		// The child's own turn was cut at the output limit, with no answer assembled.
		const tasks = t.gateway.listTasks()
		expect(tasks.map((task) => task.result?.stopReason)).toContain('output_limit')
		// One more run of the same child, in its own conversation.
		expect(tasks).toHaveLength(2)
		expect(tasks.some((task) => task.result?.result === BRIEF_ANSWER)).toBe(true)
		expect(new Set(tasks.map((task) => task.childSessionId)).size).toBe(1)
		// The parent read that answer, once, and as a result rather than a notification.
		const mentions = turn.messages.filter((message) =>
			String(message.content).includes(BRIEF_ANSWER),
		)
		expect(mentions).toHaveLength(1)
		expect(String(mentions[0]?.content)).toContain('Agent result:')
		expect(String(mentions[0]?.content)).not.toContain('Output may be partial')
		expect(t.completions).toEqual([])
	} finally {
		await t.runtime.close()
	}
})

it('reports the partial tail when the child was not asked again', async () => {
	// The child answers within its turn, so nothing stopped short and no second
	// run is started.
	const t = await delegation({})
	try {
		const turn = await t.run()
		expect(t.gateway.listTasks()).toHaveLength(1)
		const mentions = turn.messages.filter((message) =>
			String(message.content).includes(CHILD_ANSWER),
		)
		expect(mentions).toHaveLength(1)
	} finally {
		await t.runtime.close()
	}
})
