import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'

import { MockLLMProvider } from '../../../provider/mock.js'
import { testToolset } from '../../../test-support/toolset.js'
import { BashTool } from '../../../tools/builtins/bash.js'
import { GlobTool } from '../../../tools/builtins/glob.js'
import { ReadFileTool } from '../../../tools/builtins/read-file.js'
import type { SessionId, TenantId } from '../../../types/ids/index.js'
import { createUserMessage } from '../../../types/message/index.js'
import type { ProjectId, TopicId } from '../../../types/session/ids.js'
import type { ToolDefinition } from '../../../types/tool/index.js'
import { drainQuery } from '../index.js'
import { FORCED_STEP_MESSAGE } from '../turn/stall-monitor.js'

/**
 * Forcing a tool is the one step-shaping knob that can hang an agent.
 *
 * A forced choice that PERSISTS makes the model call a tool, read the
 * result, and be forced again — forever. The peer SDK that puts
 * `tool_choice` on persistent model settings carries three moving parts to
 * undo that: a tool-use tracker, an opt-out flag, and a reset applied at
 * two separate call sites. Its flag defaults to on precisely because
 * turning it off hangs the agent.
 *
 * Putting the knob on `prepareStep` removes the failure instead of
 * managing it: the next step is prepared from scratch, so a force cannot
 * outlive the step that asked for it. There is no flag to get wrong.
 */

let workdirs: string[] = []

afterEach(async () => {
	await removeTempDirs(workdirs)
	workdirs = []
})

async function mkWorkdir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), 'namzu-tool-choice-'))
	workdirs.push(dir)
	return dir
}

function registerEcho(tools: ToolDefinition[]): void {
	tools.push({
		name: 'echo',
		description: 'Echo the text back.',
		inputSchema: z.object({ text: z.string().optional() }),
		execute: async () => ({ success: true, output: 'ok' }),
	})
}

async function baseParams(provider: MockLLMProvider, tools: ToolDefinition[]) {
	return {
		provider,
		toolsets: [testToolset(...tools)],
		turnConfig: {
			model: 'mock-model',
			timeoutMs: 30_000,
			tokenBudget: 100_000,
			maxIterations: 4,
			maxResponseTokens: 256,
		},
		agentId: 'agent_tc',
		agentName: 'Tool Choice Agent',
		workingDirectory: await mkWorkdir(),
		sessionId: 'd94e5f40-5557-4759-8d09-9be378798204' as SessionId,
		topicId: 'fbf3f27e-0f92-44eb-b923-22b41a1675e1' as TopicId,
		projectId: 'd89c57c3-daaf-417e-9374-a35c9c58c430' as ProjectId,
		tenantId: 'e05c6f07-df73-4784-a299-9377c74774fd' as TenantId,
		messages: [createUserMessage('go')],
	}
}

describe('a step can force the model to call a tool', () => {
	it('puts the caller choice on that step request', async () => {
		const provider = new MockLLMProvider({ turns: [{ text: 'done' }] })
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: 'required' as const }),
		})

		expect(provider.requests.at(0)?.toolChoice).toBe('required')
	})

	it('carries a named function through unchanged', async () => {
		const provider = new MockLLMProvider({ turns: [{ text: 'done' }] })
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({
				toolChoice: { type: 'function' as const, function: { name: 'echo' } },
			}),
		})

		expect(provider.requests.at(0)?.toolChoice).toEqual({
			type: 'function',
			function: { name: 'echo' },
		})
	})

	it('leaves the request alone when no step asks', async () => {
		const provider = new MockLLMProvider({ turns: [{ text: 'done' }] })
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery(await baseParams(provider, tools))

		expect(provider.requests.at(0)?.toolChoice).toBeUndefined()
	})

	it('says nothing when there are no tools to choose between', async () => {
		const provider = new MockLLMProvider({ turns: [{ text: 'done' }] })

		await drainQuery({
			...(await baseParams(provider, [])),
			prepareStep: () => ({ toolChoice: 'required' as const }),
		})

		// `tool_choice` alongside an absent tool list is rejected by the
		// providers, so a forced choice with nothing registered has to drop.
		expect(provider.requests.at(0)?.toolChoice).toBeUndefined()
	})
})

/**
 * NOT covered here, and deliberately not faked: the forced-final turn takes
 * precedence over a step's choice (`forceFinalize` wins in
 * `iteration/index.ts`), so a budget-exhausted run can still stop asking
 * for tools and answer. Reaching that branch needs the guard to raise a
 * budget warning, which needs real usage the mock provider does not report.
 * The precedence is implemented and read in review; it is not pinned.
 */
describe('a forced choice cannot outlive the step that asked for it', () => {
	it('applies to the named step only, leaving later steps free', async () => {
		const provider = new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'c1', name: 'echo', rawArguments: '{}' }] },
				{ text: 'finished' },
			],
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			// Only the first step is forced. Without per-step scoping this
			// would keep forcing and the turn would never reach a text answer.
			prepareStep: ({ stepNumber }) =>
				stepNumber === 1 ? { toolChoice: 'required' as const } : {},
		})

		expect(provider.requests.at(0)?.toolChoice).toBe('required')
		expect(provider.requests.at(1)?.toolChoice).toBeUndefined()
	})

	it('a turn whose every step forces a tool still ends, bounded by the loop', async () => {
		const provider = new MockLLMProvider({
			turns: [
				{ toolCalls: [{ id: 'c1', name: 'echo', rawArguments: '{}' }] },
				{ toolCalls: [{ id: 'c2', name: 'echo', rawArguments: '{}' }] },
				{ text: 'finished' },
			],
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		const run = await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: 'required' as const }),
		})

		// The knob cannot hang a turn on its own: the iteration cap is still
		// the backstop, and it settles rather than spinning.
		expect(['completed', 'failed']).toContain(run.status)
	})
})

describe('a step choice is asked of the provider like the loop own forced choice', () => {
	const named = { type: 'function' as const, function: { name: 'echo' } }

	it.each([
		['required', 'required' as const],
		['a named function', named],
	])('does not send %s to a provider that refuses a forced choice', async (_label, choice) => {
		const provider = Object.assign(new MockLLMProvider({ turns: [{ text: 'done' }] }), {
			acceptsForcedToolChoiceFor: () => false,
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: choice }),
		})

		expect(provider.requests).toHaveLength(1)
		expect(provider.requests.at(0)?.toolChoice).toBeUndefined()
	})

	it('asks in words instead when the step choice is refused', async () => {
		const provider = Object.assign(new MockLLMProvider({ turns: [{ text: 'done' }] }), {
			acceptsForcedToolChoiceFor: () => false,
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: 'required' as const }),
		})

		expect(provider.requests.at(0)?.messages.some((m) => m.content === FORCED_STEP_MESSAGE)).toBe(
			true,
		)
	})

	it.each(['auto', 'none'] as const)('still sends %s to that provider', async (choice) => {
		const provider = Object.assign(new MockLLMProvider({ turns: [{ text: 'done' }] }), {
			acceptsForcedToolChoiceFor: () => false,
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: choice }),
		})

		expect(provider.requests.at(0)?.toolChoice).toBe(choice)
		expect(provider.requests.at(0)?.messages.some((m) => m.content === FORCED_STEP_MESSAGE)).toBe(
			false,
		)
	})

	it('sends a forced choice to a provider that accepts it', async () => {
		const provider = Object.assign(new MockLLMProvider({ turns: [{ text: 'done' }] }), {
			acceptsForcedToolChoiceFor: () => true,
		})
		const tools: ToolDefinition[] = []
		registerEcho(tools)

		await drainQuery({
			...(await baseParams(provider, tools)),
			prepareStep: () => ({ toolChoice: 'required' as const }),
		})

		expect(provider.requests.at(0)?.toolChoice).toBe('required')
	})
})

describe('read recovery hints', () => {
	it.each(['absent', 'filtered for the turn', 'filtered for the step', 'available'])(
		'follow-up tools are %s',
		async (availability) => {
			const provider = new MockLLMProvider({
				turns: [
					{
						toolCalls: [
							{
								id: 'missing',
								name: 'read',
								rawArguments: '{"path":"olmayan.txt"}',
							},
							{
								id: 'binary',
								name: 'read',
								rawArguments: '{"path":"binary.bin"}',
							},
						],
					},
					{ text: 'done' },
				],
			})
			const params = await baseParams(
				provider,
				availability === 'absent' ? [ReadFileTool] : [ReadFileTool, GlobTool, BashTool],
			)
			await writeFile(join(params.workingDirectory, 'binary.bin'), Buffer.alloc(256))
			const run = await drainQuery({
				...params,
				...(availability === 'filtered for the turn' ? { allowedTools: ['read'] } : {}),
				prepareStep: () =>
					availability === 'filtered for the step' ? { activeTools: ['read'] } : {},
			})

			const [missing, binary] = run.messages.filter((message) => message.role === 'tool')
			expect(missing?.content).toContain('ENOENT')
			expect(binary?.content).toContain('256 B of binary or non-UTF-8 data')
			if (availability === 'available') {
				expect(missing?.content).toContain(
					'Find the file with `glob` instead of trying another guess.',
				)
				expect(binary?.content).toContain(
					'Inspect it with a shell command such as file or xxd, or use a tool made for its format.',
				)
			} else {
				expect(missing?.content).not.toContain('`glob`')
				expect(binary?.content).not.toContain('shell command')
				expect(binary?.content).not.toContain('use a tool')
			}
		},
	)
})
