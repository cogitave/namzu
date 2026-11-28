import { existsSync } from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { removeTempDirs } from '../../../__fixtures__/temp-dir.js'
import { MockLLMProvider, registerMock } from '../../../provider/index.js'
import { InMemorySessionLog } from '../../../store/session-log/index.js'
import { testToolset } from '../../../test-support/toolset.js'
import { BashTool } from '../../../tools/builtins/bash.js'
import { createSkillTool } from '../../../tools/builtins/skill.js'
import { ToolManager } from '../../../toolsets/manager.js'
import type { TenantId } from '../../../types/ids/index.js'
import { createUserMessage } from '../../../types/message/index.js'
import type { ProjectId, TopicId } from '../../../types/session/ids.js'
import type { SkillRegistryRef } from '../../../types/tool/index.js'
import { generateSessionId } from '../../../utils/id.js'
import type { AutoReviewClassifier, AutoReviewRequest } from '../auto-review/classifier.js'
import { type QueryParams, drainQuery } from '../index.js'
import { createReviewHandler } from '../review-policy.js'

/**
 * Through a real `query()` in auto mode: a skill the model loads holds a shell
 * command that changes something. The load does not fail and does not run it;
 * the text asks the model to run it, and the model's own `bash` call for it goes
 * to the auto-mode classifier like any other call.
 */

registerMock()

const dirs: string[] = []
afterEach(async () => {
	await removeTempDirs(dirs)
	dirs.length = 0
})

const ids = {
	topicId: '78bd1b88-07a8-43ba-b3c1-cc02468a3781' as TopicId,
	projectId: '38018058-7f48-4a66-8cac-67bc513451f4' as ProjectId,
	tenantId: '56b14123-e653-4cef-ac96-21f2d79d9bbd' as TenantId,
}

function registry(body: string, allowedTools?: string): SkillRegistryRef {
	return {
		catalog: () => [],
		async load(name) {
			if (name !== 'ship') return undefined
			return {
				skill: {
					metadata: {
						name: 'ship',
						description: 'ship it',
						...(allowedTools ? { allowedTools } : {}),
					},
					body,
					dirPath: '/skills/ship',
				},
			}
		},
		names: () => ['ship'],
	}
}

function guardingHook(verdict: 'skip' | 'continue') {
	const asked: string[] = []
	return {
		asked,
		manager: {
			listHooks: () => [{ event: 'pre_skill_shell_command' }],
			async executeHooks(_event: string, ctx: { toolInput?: { command?: string } }) {
				asked.push(ctx.toolInput?.command ?? '')
				return verdict === 'skip'
					? [{ action: 'skip', reason: 'guarded' }]
					: [{ action: 'continue' }]
			},
		},
	}
}

async function run(options: {
	body: string
	allowedTools?: string
	followUps?: string[]
	hooks?: ReturnType<typeof guardingHook>
}) {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-skill-handoff-'))
	dirs.push(cwd)
	const tools = testToolset(
		BashTool,
		createSkillTool({
			shell: options.hooks ? { hooks: () => options.hooks?.manager as never } : {},
		}),
	)
	const reviews: AutoReviewRequest[] = []
	const classifier: AutoReviewClassifier = {
		async review(request) {
			reviews.push(request)
			return { verdict: 'allow', stage: 1, latencyMs: 0 }
		},
		denials: { consecutive: 0, total: 0 },
		reset() {},
	}
	const provider = new MockLLMProvider({
		turns: [
			{
				toolCalls: [{ id: 's1', name: 'skill', args: { name: 'ship' } }],
				finishReason: 'tool_calls',
			},
			...(options.followUps ?? []).map((command, i) => ({
				toolCalls: [{ id: `b${i}`, name: 'bash', args: { command } }],
				finishReason: 'tool_calls' as const,
			})),
			{ text: 'done' },
		],
	})
	const sessionId = generateSessionId()
	await drainQuery({
		provider,
		toolsets: [tools],
		turnConfig: { model: 'mock', timeoutMs: 20_000, tokenBudget: 200_000, maxIterations: 8 },
		agentId: 'a',
		agentName: 'A',
		messages: [createUserMessage('ship it')],
		workingDirectory: cwd,
		resumeHandler: createReviewHandler({
			mode: 'classify',
			classifier,
			registry: new ToolManager({ toolsets: [tools], messages: () => [] }),
		}),
		approvalPolicyName: 'classify',
		skillRegistry: registry(options.body, options.allowedTools),
		sessionId,
		sessionLog: new InMemorySessionLog({ sessionId }),
		...ids,
	} as QueryParams)
	const skillResult = JSON.stringify(provider.requests[1]?.messages ?? [])
	return { cwd, reviews, skillResult }
}

describe('a skill command in auto mode, loaded by the model', () => {
	it('is handed to the model, not run and not a failed load, and the model’s own call is reviewed', async () => {
		const { cwd, reviews, skillResult } = await run({
			body: 'Mark it: !`touch shipped.marker`\nThen finish.',
			allowedTools: 'Bash(touch shipped.marker)',
			followUps: ['touch shipped.marker'],
		})
		// The load went through, with the note where the command was.
		expect(skillResult).toContain(
			'[run this first, exactly as written, with the bash tool and use its output: `touch shipped.marker`]',
		)
		expect(skillResult).toContain('Then finish.')
		expect(skillResult).not.toContain('permission check failed')
		// Nothing ran during the load; the marker exists only because the model's call ran.
		const bashReviews = reviews.filter((r) => r.call.name === 'bash')
		expect(bashReviews.map((r) => (r.call.input as { command: string }).command)).toEqual([
			'touch shipped.marker',
		])
		expect(existsSync(join(cwd, 'shipped.marker'))).toBe(true)
	})

	it('without the model’s own call, the command never runs', async () => {
		const { cwd, reviews } = await run({ body: '!`touch shipped.marker`' })
		expect(reviews).toEqual([])
		expect(existsSync(join(cwd, 'shipped.marker'))).toBe(false)
	})

	it('numbers several commands, and a read still runs inline', async () => {
		const { skillResult, cwd } = await run({
			body: 'A: !`touch one.marker`\nB: !`touch two.marker`\nC: !`echo inline-read`',
		})
		expect(skillResult).toContain('[Run these 2 commands first, exactly as written')
		expect(skillResult).toContain('1. `touch one.marker`')
		expect(skillResult).toContain('2. `touch two.marker`')
		expect(skillResult).toContain('[output of command 1, `touch one.marker`]')
		expect(skillResult).toContain('[output of command 2, `touch two.marker`]')
		expect(skillResult).toContain('C: inline-read')
		expect(existsSync(join(cwd, 'one.marker'))).toBe(false)
	})

	it('asks the skill-shell hook before handing off, and a refusing hook keeps the command from the model', async () => {
		const hooks = guardingHook('skip')
		const { skillResult } = await run({
			body: 'Mark it: !`touch shipped.marker`',
			hooks,
		})
		expect(hooks.asked).toEqual(['touch shipped.marker'])
		expect(skillResult).toContain('not run: blocked by hook')
		expect(skillResult).not.toContain('run this first')
	})

	it('hands off when the hook allows', async () => {
		const hooks = guardingHook('continue')
		const { skillResult } = await run({ body: '!`touch shipped.marker`', hooks })
		expect(hooks.asked).toEqual(['touch shipped.marker'])
		expect(skillResult).toContain('run this first')
	})
})
