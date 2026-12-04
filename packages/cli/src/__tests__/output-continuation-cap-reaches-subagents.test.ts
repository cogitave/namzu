/**
 * A reply cut at the output limit is only reported as `output_limit` once the
 * kernel's nudges for more are used up. An uncapped delegated turn keeps asking
 * the child instead of settling there, so the brief-answer retry in the subagent
 * runtime is never reached. The CLI caps its own turns; this seam is where that
 * same cap has to reach a child.
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'
import type { DetectedProvider, Preferences } from '../integrations/providers/index.js'

const queryCalls: Record<string, unknown>[] = []
const subagentOptions: Record<string, unknown>[] = []

vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: Record<string, unknown>) => {
			queryCalls.push(params)
			return (async function* () {
				yield* [] as never[]
				return { messages: [] }
			})()
		},
	}
})

vi.mock('../integrations/subagents/runtime.js', () => ({
	createSubagentRuntime: async (options: Record<string, unknown>) => {
		subagentOptions.push(options)
		return {
			gatewayForTurn: async () => ({}) as never,
			completionInboxForTurn: async () => new (await import('@namzu/sdk')).CompletionInbox(),
			releaseTurn: async () => {},
			liveChildSessionIds: () => new Set<string>(),
			agentTool: {
				name: 'Agent',
				description: 'stub',
				inputSchema: { type: 'object', properties: {} },
				execute: async () => ({ success: true, output: '' }),
			},
			waitForTaskTool: {
				name: 'wait_for_task',
				description: 'stub',
				inputSchema: { type: 'object', properties: {} },
				execute: async () => ({ success: true, output: '' }),
			},
			allowedAgentIds: [],
		}
	},
}))

let cwd: string

beforeEach(() => {
	queryCalls.length = 0
	subagentOptions.length = 0
	cwd = mkdtempSync(join(tmpdir(), 'namzu-output-cap-reach-'))
})

afterEach(() => {
	removeTempDir(cwd)
})

const prefs = {
	version: 3,
	providers: [{ id: 'anthropic' }],
	subagents: { active: [] },
} as Preferences

const detected = [
	{
		entry: {
			id: 'anthropic',
			label: 'Anthropic',
			defaultModel: 'claude-sonnet-4-5',
			requiresApiKey: true,
			envVars: ['ANTHROPIC_API_KEY'],
		},
		source: 'env',
		apiKey: 'sk-ant-not-a-real-key',
		alternatives: [],
	} as unknown as DetectedProvider,
]

it('gives a delegated turn the same output-continuation cap as its own turn', async () => {
	const { createAgentSession } = await import('../tui/agent.js')
	const session = await createAgentSession(prefs, detected, { cwd })

	for await (const _event of session.send([{ role: 'user', content: 'hi', timestamp: 0 }])) {
		// drain
	}

	expect(queryCalls).toHaveLength(1)
	expect(subagentOptions).toHaveLength(1)
	// The cap the CLI's own turn carries, so a child's cut reply settles at
	// `output_limit` rather than being nudged for more until the step limit.
	const ownCap = queryCalls[0]?.maxOutputContinuations
	expect(ownCap).toBeGreaterThan(0)
	expect(subagentOptions[0]?.maxOutputContinuations).toBe(ownCap)
})
