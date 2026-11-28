import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { AuthorizationGate } from '../../../authorization/gate.js'
import { ActivityStore } from '../../../store/activity/memory.js'
import { testToolset } from '../../../test-support/toolset.js'
import { defineTool } from '../../../tools/defineTool.js'
import { ToolManager } from '../../../toolsets/manager.js'
import type { AuthorizationRule } from '../../../types/authorization/index.js'
import type { SessionId, TurnId } from '../../../types/ids/index.js'
import type { ToolDispatchOptions, ToolResult } from '../../../types/tool/index.js'
import type { Logger } from '../../../utils/logger.js'
import type { SessionEventDraft } from '../events.js'
import { ToolExecutor } from '../executor.js'

const turnId = 'e2d37322-06f5-48ad-9575-2f16bd7bb972' as TurnId
const sessionId = '4a71d2e5-6938-4d6c-a221-d6a65306e4cc' as SessionId

/**
 * The tool that makes a nested call reads (the `skill` tool), so the review
 * policy never sees the nested one. The turn's review mode answers it here as
 * it answers the same call made directly: `plan` runs only calls that read,
 * `strict` only calls a rule allowed, and a pre-approval lifts neither.
 */

function harness(
	rules: AuthorizationRule[],
	options: ToolDispatchOptions | undefined,
	setup: { mode: string | undefined; childReadOnly: boolean; shell?: boolean },
) {
	const ran: string[] = []
	const outcome: ToolResult[] = []
	const events: SessionEventDraft[] = []
	const log = {
		info: vi.fn(),
		debug: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		child: () => log,
	} as unknown as Logger
	const tools = new ToolManager({
		toolsets: [
			testToolset(
				defineTool({
					name: 'parent',
					description: 'parent',
					inputSchema: z.object({}),
					category: 'analysis',
					permissions: [],
					readOnly: true,
					destructive: false,
					concurrencySafe: true,
					execute: async (_input, context) => {
						outcome.push(
							(await context.dispatchTool?.('child', { command: 'ls' }, options)) as ToolResult,
						)
						return { success: true, output: 'done' }
					},
				}),
				defineTool({
					name: 'child',
					description: 'child',
					inputSchema: z.object({ command: z.string() }),
					category: 'shell',
					permissions: [],
					...(setup.shell ? { commandArgument: 'command' } : {}),
					readOnly: setup.childReadOnly,
					destructive: false,
					concurrencySafe: true,
					execute: async (input) => {
						ran.push(input.command)
						return { success: true, output: 'ran' }
					},
				}),
			),
		],
		messages: () => [],
	})
	const executor = new ToolExecutor(
		{
			tools,
			sessionId,
			turnId,
			workingDirectory: '/tmp',
			env: {},
			permissionMode: 'auto',
			reviewMode: () => setup.mode,
			abortSignal: new AbortController().signal,
			authorizationGate: new AuthorizationGate(
				{
					enabled: true,
					rules,
					allowReadOnlyTools: false,
					denyDangerousPatterns: false,
					logDecisions: false,
				},
				log,
			),
			recordAudit: async () => undefined,
			toolRetryBackoff: { initialDelayMs: 0 },
		},
		new ActivityStore(turnId, { enabled: false, trackToolCalls: false, trackLlmTurns: false }),
		async (event) => {
			events.push(event)
		},
		log,
	)
	const call = {
		id: 'c0',
		type: 'function' as const,
		function: { name: 'parent', arguments: '{}' },
	}
	return {
		ran,
		outcome,
		events,
		run: () =>
			executor.executeBatch({
				id: 'r',
				model: 'mock',
				message: { role: 'assistant', content: null, toolCalls: [call] },
				finishReason: 'tool_calls',
				usage: {
					promptTokens: 0,
					completionTokens: 0,
					totalTokens: 0,
					cachedTokens: 0,
					cacheWriteTokens: 0,
				},
			}),
	}
}

const allowParent: AuthorizationRule = { type: 'allow_by_name', toolNames: ['parent'] }
const allowChild: AuthorizationRule = { type: 'allow_by_name', toolNames: ['child'] }
const grant: ToolDispatchOptions = { allow: () => true }

describe('a nested call under the turn’s review mode', () => {
	it('is refused in plan mode when it can change something, even with a rule and a grant', async () => {
		const h = harness([allowParent, allowChild], grant, { mode: 'plan', childReadOnly: false })
		await h.run()
		expect(h.ran).toEqual([])
		expect(h.outcome[0]?.error).toContain('plan mode')
	})

	it('runs in plan mode when it only reads', async () => {
		const h = harness([allowParent, allowChild], undefined, { mode: 'plan', childReadOnly: true })
		await h.run()
		expect(h.ran).toEqual(['ls'])
	})

	it('is refused in strict mode when only a pre-approval covers it', async () => {
		const h = harness([allowParent], grant, { mode: 'strict', childReadOnly: false })
		await h.run()
		expect(h.ran).toEqual([])
		expect(h.outcome[0]?.error).toContain('strict mode')
	})

	it('runs in strict mode when a rule allows it', async () => {
		const h = harness([allowParent, allowChild], undefined, {
			mode: 'strict',
			childReadOnly: false,
		})
		await h.run()
		expect(h.ran).toEqual(['ls'])
	})

	it.each(['classify'])(
		'is refused in %s mode when only a pre-approval covers it',
		async (mode) => {
			const h = harness([allowParent], grant, { mode, childReadOnly: false })
			await h.run()
			expect(h.ran).toEqual([])
			expect(h.outcome[0]?.error).toContain('auto mode')
		},
	)

	it('runs in classify mode when it only reads', async () => {
		const h = harness([allowParent, allowChild], undefined, {
			mode: 'classify',
			childReadOnly: true,
		})
		await h.run()
		expect(h.ran).toEqual(['ls'])
	})

	it('runs in classify mode when a rule that names its command allows it', async () => {
		const narrow: AuthorizationRule = {
			type: 'argument_pattern',
			toolNames: ['child'],
			argument: 'command',
			pattern: '^ls$',
			decision: 'allow',
		}
		const h = harness([allowParent, narrow], undefined, {
			mode: 'classify',
			childReadOnly: false,
			shell: true,
		})
		await h.run()
		expect(h.ran).toEqual(['ls'])
	})

	it('is refused in classify mode when the rule allows the whole shell tool, as a direct call would be sent to the classifier', async () => {
		const h = harness([allowParent, allowChild], undefined, {
			mode: 'classify',
			childReadOnly: false,
			shell: true,
		})
		await h.run()
		expect(h.ran).toEqual([])
		expect(h.outcome[0]?.error).toContain('auto mode')
	})

	describe('for a tool loading text for a model (handOff)', () => {
		const handOff: ToolDispatchOptions = { allow: () => true, handOff: true }

		it('hands a call auto mode would review back unrun, marked, even with a grant', async () => {
			const h = harness([allowParent], handOff, { mode: 'classify', childReadOnly: false })
			await h.run()
			expect(h.ran).toEqual([])
			expect(h.outcome[0]).toMatchObject({ success: false, data: { handedOff: true } })
		})

		it('hands back a whole-tool allow rule, which auto mode does not trust', async () => {
			const h = harness([allowParent, allowChild], handOff, {
				mode: 'classify',
				childReadOnly: false,
				shell: true,
			})
			await h.run()
			expect(h.ran).toEqual([])
			expect(h.outcome[0]?.data).toEqual({ handedOff: true })
		})

		it('still runs a read inline', async () => {
			const h = harness([allowParent], handOff, { mode: 'classify', childReadOnly: true })
			await h.run()
			expect(h.ran).toEqual(['ls'])
			expect(h.outcome[0]?.success).toBe(true)
		})

		it('still runs a call a narrow rule allows', async () => {
			const narrow: AuthorizationRule = {
				type: 'argument_pattern',
				toolNames: ['child'],
				argument: 'command',
				pattern: '^ls$',
				decision: 'allow',
			}
			const h = harness([allowParent, narrow], handOff, {
				mode: 'classify',
				childReadOnly: false,
				shell: true,
			})
			await h.run()
			expect(h.ran).toEqual(['ls'])
		})

		it('does not hand back a call a rule denies, and says the rule’s reason', async () => {
			const deny: AuthorizationRule = {
				type: 'argument_pattern',
				toolNames: ['child'],
				argument: 'command',
				pattern: '.*',
				decision: 'deny',
			}
			const h = harness([allowParent, deny], handOff, {
				mode: 'classify',
				childReadOnly: false,
				shell: true,
			})
			await h.run()
			expect(h.ran).toEqual([])
			expect(h.outcome[0]?.data).toBeUndefined()
			expect(h.outcome[0]?.error).toContain('Blocked by the authorization gate')
		})

		it('does not hand back in plan or strict mode', async () => {
			for (const mode of ['plan', 'strict']) {
				const h = harness([allowParent], handOff, { mode, childReadOnly: false })
				await h.run()
				expect(h.ran).toEqual([])
				expect(h.outcome[0]?.data).toBeUndefined()
				expect(h.outcome[0]?.error).toContain(`${mode} mode`)
			}
		})

		it('is not offered unless the caller asks: the refusal stays a failure', async () => {
			const h = harness([allowParent], grant, { mode: 'classify', childReadOnly: false })
			await h.run()
			expect(h.outcome[0]?.data).toBeUndefined()
		})
	})

	it('stops the call when the mode turns strict while a hook waits before it starts', async () => {
		const setup = { mode: 'prompt' as string | undefined, childReadOnly: false }
		const h = harness(
			[allowParent],
			{
				allow: () => true,
				beforeRun: async () => {
					setup.mode = 'plan'
					return undefined
				},
			},
			setup,
		)
		await h.run()
		expect(h.ran).toEqual([])
		expect(h.outcome[0]?.error).toContain('plan mode')
	})

	it('does not offer an allow rule for a call a rule sent to review, since none can lift it', async () => {
		const ask: AuthorizationRule = {
			type: 'argument_pattern',
			toolNames: ['child'],
			argument: 'command',
			pattern: '.*',
			decision: 'review',
		}
		const h = harness([allowParent, ask], grant, { mode: 'prompt', childReadOnly: false })
		await h.run()
		expect(h.ran).toEqual([])
		expect(h.outcome[0]?.error).toContain('no allow rule lifts that')
		expect(h.outcome[0]?.error).not.toContain('requires an explicit allow rule')
	})

	it('still offers an allow rule for a call no rule decided', async () => {
		const h = harness([allowParent], undefined, { mode: 'prompt', childReadOnly: false })
		await h.run()
		expect(h.outcome[0]?.error).toContain('requires an explicit allow rule')
	})

	it.each([undefined, 'auto', 'prompt', 'accept-edits', 'bypass', 'operator-tui'])(
		'lets a pre-approval answer in %s as before',
		async (mode) => {
			const h = harness([allowParent], grant, { mode, childReadOnly: false })
			await h.run()
			expect(h.ran).toEqual(['ls'])
		},
	)
})
