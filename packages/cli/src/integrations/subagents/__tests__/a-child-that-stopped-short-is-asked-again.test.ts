import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
	MockLLMProvider,
	type Toolset,
	createUserMessage,
	defineTool,
	drainQuery,
	mcpJsonSchemaToZod,
	toolset,
} from '@namzu/sdk'
import { afterEach, expect, it } from 'vitest'

import { removeTempDir } from '../../../__fixtures__/temp-dir.js'
import { subagentParentFixture } from '../__fixtures__/parent.js'
import { logHome } from '../__fixtures__/session-logs.js'
import { createSubagentRuntime } from '../runtime.js'

/**
 * A child whose own turn stopped short — a limit ended it with no answer
 * assembled — is asked once more, in its own conversation, for a whole answer
 * in brief. What the waiting parent reads is that second answer, under the task
 * id the child was launched with, and the child's first run leaves no second
 * copy of itself in the transcript.
 *
 * The runtime is given the session layout, as the CLI gives it: a child's log
 * under its parent is what makes its conversation continuable at all.
 */

const BRIEF_ANSWER = 'BRIEF_ANSWER: the beta branch is 719.'
const CHILD_ANSWER = 'The beta branch is 719.'
const BRIEF_ASK = 'cut off at the output limit'

const workdirs: string[] = []
afterEach(() => {
	for (const cwd of workdirs.splice(0)) removeTempDir(cwd)
})

/** The one read-only tool the child is given, so its first turn has work in it. */
const observe = defineTool({
	name: 'observe',
	description: 'A read-only observation.',
	inputSchema: mcpJsonSchemaToZod({ type: 'object', properties: {} }),
	category: 'custom',
	permissions: [],
	readOnly: true,
	destructive: false,
	concurrencySafe: true,
	async execute() {
		return { success: true, output: 'observation' }
	},
})

const OBSERVE_TURN = { toolCalls: [{ id: 'observe-1', name: 'observe', args: {} }] }

/**
 * One delegating turn. `maxIterations` holds the child to a single step, so its
 * first run spends itself on a tool call and ends at the step limit; without it
 * the child answers on the turn after the tool call.
 */
async function delegation(options: { maxIterations?: number }) {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-brief-ask-'))
	const home = await logHome()
	workdirs.push(cwd, home.root)
	const parent = await subagentParentFixture(cwd)
	// The child's own model: the turn that carries the ask for a brief whole
	// answer answers with that brief answer; otherwise its first turn spends
	// itself on a tool call and its second is its own answer.
	const childScript = new MockLLMProvider({
		nextTurn: (params, index) =>
			params.messages.some(
				(message) => typeof message.content === 'string' && message.content.includes(BRIEF_ASK),
			)
				? { text: BRIEF_ANSWER }
				: index === 0
					? OBSERVE_TURN
					: { text: CHILD_ANSWER },
	})
	const runtime = await createSubagentRuntime({
		resolveParent: parent.resolveParent,
		cwd,
		paths: home.paths,
		model: 'mock-model',
		tokenBudget: 1_000_000,
		backgroundByDefault: false,
		...(options.maxIterations === undefined ? {} : { maxIterations: options.maxIterations }),
		resolveResumeHandler: () => async () => ({ action: 'continue' }),
		buildTools: (): readonly Toolset[] => [toolset('test', [observe])],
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

it('asks a child that stopped short once more and hands its second answer to the parent', async () => {
	const t = await delegation({ maxIterations: 1 })
	try {
		const turn = await t.run()
		// The child's own turn ended at its step limit, with no answer assembled.
		const tasks = t.gateway.listTasks()
		expect(tasks.map((task) => task.result?.stopReason)).toContain('max_iterations')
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
	// The child answers on the turn after its tool call, so nothing stopped
	// short and no second run is started.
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
