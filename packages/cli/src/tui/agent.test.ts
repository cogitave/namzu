import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebFetchTool } from '@namzu/sdk'
import type {
	CheckpointId,
	HITLDecisionRequest,
	ProjectId,
	SessionEvent,
	SessionId,
	ToolCallSummary,
	ToolPresenter,
	ToolUseId,
	TurnId,
} from '@namzu/sdk'
import {
	DiskMemoryStore,
	ToolManager,
	asPlanId,
	buildMemoryTools,
	createToolPresenter,
	getBuiltinTools,
	toolset,
} from '@namzu/sdk'
import { describe, expect, it, vi } from 'vitest'
import { PLAN_MODE_REFUSAL } from '../permissions/mode.js'
import { planApprovalRows } from '../plan/approval.js'

import {
	type PermissionDecision,
	type PermissionRequest,
	batchNeedsPrompt,
	isPromptExempt,
	makeResumeHandler,
	toAgentEvent,
	viewToLines,
	viewToSummary,
} from './agent.js'
import { MAX_REVIEW_VALUE_CHARS } from './permission-review.js'

const turnId = 'f4e0af37-43f7-48fd-82b0-f1b1c68881d3' as TurnId
const sessionId = '02b19846-c793-4e21-9c6e-21962a7d2de5' as SessionId
const projectId = '3f488113-b658-4c23-833c-69d1e9072a19' as ProjectId
const toolUseId = 'toolu_x' as ToolUseId

// Minimal envelope fields the SessionEvent union carries beyond the discriminant.
const env = { turnId, sessionId, projectId }

/**
 * A presenter over the REAL builtins, which is the whole point of the
 * change these tests cover: the rows used to come from this host matching
 * `name === 'edit'`, and now they come from the tools themselves. Asserting
 * against a stub registry would prove the host can render a view and say
 * nothing about whether the tools produce one.
 */
const presenterRegistry = new ToolManager({
	toolsets: [toolset('test', getBuiltinTools())],
	messages: () => [],
})
const presenter = createToolPresenter(presenterRegistry)

/** The rows a tool's own `presentCall` produces, as the transcript shows them. */
const callRows = (name: string, input: unknown) => viewToLines(presenter.presentCall(name, input))
/** The rows a result produces. */
const resultRows = (name: string, output: string) =>
	viewToLines(presenter.presentResult(name, {}, { success: true, output }))

describe('toAgentEvent', () => {
	it('maps text_delta to a delta', () => {
		const ev = {
			type: 'text_delta',
			iteration: 0,
			messageId: '116b88f1-7300-4be5-a05d-f2a87105f095',
			text: 'hello',
			...env,
		} as unknown as SessionEvent
		// `messageId` and `turnId` travel with the text now: `/feedback` rates a
		// MESSAGE, and the id is the only thing tying a rating to what was
		// actually said. The mapper used to drop both.
		expect(toAgentEvent(ev, presenter)).toEqual({
			kind: 'delta',
			text: 'hello',
			messageId: '116b88f1-7300-4be5-a05d-f2a87105f095',
			turnId,
		})
	})

	it('shows a hook’s own status text while it runs, and nothing for a hook without one', () => {
		const executing = (statusMessage?: string) =>
			({
				type: 'plugin_hook_executing',
				hookEvent: 'post_tool_use',
				pluginId: 'p',
				...(statusMessage ? { statusMessage } : {}),
				...env,
			}) as unknown as SessionEvent
		expect(toAgentEvent(executing('Formatting the file'), presenter)).toEqual({
			kind: 'hook-status',
			text: 'Formatting the file',
		})
		expect(toAgentEvent(executing(), presenter)).toBeNull()
	})

	it('puts a hook that stopped the turn, or warned the operator, in the transcript', () => {
		const completed = (result: object) =>
			({
				type: 'plugin_hook_completed',
				hookEvent: 'post_tool_use',
				pluginId: 'p',
				result,
				...env,
			}) as unknown as SessionEvent
		expect(
			toAgentEvent(completed({ action: 'continue', halt: { reason: 'change freeze' } }), presenter),
		).toEqual({
			kind: 'hook-notice',
			text: 'A hook stopped this reply: change freeze',
			halted: true,
		})
		expect(toAgentEvent(completed({ action: 'continue', notice: 'careful' }), presenter)).toEqual({
			kind: 'hook-notice',
			text: 'A hook says: careful',
		})
		expect(toAgentEvent(completed({ action: 'continue' }), presenter)).toBeNull()
	})

	describe('compaction and provider-switch rows', () => {
		const event = (value: object) => ({ ...env, iteration: 1, ...value }) as unknown as SessionEvent

		it('maps a completed compaction to the calm row with its counts behind ctrl+o', () => {
			expect(
				toAgentEvent(
					event({
						type: 'compaction_completed',
						messagesBefore: 24,
						messagesAfter: 3,
						tokensBefore: 180_000,
						tokensAfter: 12_000,
						measuredBy: 'estimate',
					}),
					presenter,
				),
			).toMatchObject({
				kind: 'context',
				text: 'Conversation compacted',
				row: 'compacted',
				detail: [
					'24 messages became 3 messages.',
					'Context went from about 180k to about 12k tokens.',
				],
				shed: true,
				summarised: true,
				reclaimedTokens: 168_000,
			})
		})

		it('starts a live compacting line without a transcript row or a tally entry', () => {
			const started = toAgentEvent(
				event({
					type: 'compaction_started',
					iteration: 1,
					reason: 'threshold',
					tokensBefore: 90_000,
					contextWindowTokens: 100_000,
				}),
				presenter,
			)
			expect(started).toMatchObject({
				kind: 'context',
				row: 'hidden',
				shed: false,
				compacting: true,
			})
		})

		it('keeps tool-result clearing out of the transcript but in the tally', () => {
			const cleared = toAgentEvent(
				event({
					type: 'compaction_tool_results_cleared',
					clearedCount: 12,
					stubbedCount: 3,
					charsReclaimed: 100,
					reclaimedTokens: 41_000,
					reliefWasEnough: false,
				}),
				presenter,
			)
			expect(cleared).toMatchObject({
				kind: 'context',
				row: 'hidden',
				cleared: 12,
				stubbed: 3,
				reclaimedTokens: 41_000,
				compacting: true,
			})
			const enough = toAgentEvent(
				event({
					type: 'compaction_tool_results_cleared',
					clearedCount: 1,
					charsReclaimed: 10,
					reclaimedTokens: 5,
					reliefWasEnough: true,
				}),
				presenter,
			)
			expect(enough).toMatchObject({ row: 'hidden' })
			expect(enough).not.toHaveProperty('compacting')
		})

		it('says in one plain line which loaded skills were kept in view', () => {
			const kept = toAgentEvent(
				event({
					type: 'compaction_skills_carried',
					iteration: 3,
					skills: ['pdf-forms', 'release-notes'],
					cut: [],
					leftOut: [],
				}),
				presenter,
			)
			expect(kept).toEqual({
				kind: 'context',
				text: 'Kept skill instructions in view: pdf-forms, release-notes',
				shed: false,
			})
			const partly = toAgentEvent(
				event({
					type: 'compaction_skills_carried',
					iteration: 3,
					skills: ['pdf-forms'],
					cut: ['pdf-forms'],
					leftOut: ['older-skill'],
				}),
				presenter,
			) as { text: string }
			expect(partly.text).toBe(
				'Kept skill instructions in view: pdf-forms · cut short: pdf-forms · no room for: older-skill',
			)
		})

		it('words a failed compaction without the reducer or the raw error', () => {
			const failed = toAgentEvent(
				event({
					type: 'compaction_failed',
					cause: 'reducer_threw',
					messages: 31,
					error: 'ECONNRESET',
				}),
				presenter,
			)
			expect(failed).toMatchObject({ kind: 'context', row: 'warning', shed: false })
			const text = (failed as { text: string }).text
			expect(text).toContain('Compaction failed')
			expect(text).not.toMatch(/reducer|ECONNRESET|messages unchanged/i)
			expect(
				(
					toAgentEvent(
						event({ type: 'compaction_failed', cause: 'shed_nothing', messages: 5 }),
						presenter,
					) as { text: string }
				).text,
			).toContain('conversation could not be reduced below the context limit')
		})

		it('says nothing for an open circuit breaker', () => {
			expect(
				toAgentEvent(
					event({ type: 'compaction_failed', cause: 'breaker_open', messages: 5 }),
					presenter,
				),
			).toBeNull()
		})

		it('names both products in a provider switch and keeps the code to itself', () => {
			const switched = toAgentEvent(
				event({
					type: 'provider_fallback',
					fromIndex: 0,
					fromProviderId: 'openai',
					toIndex: 1,
					toProviderId: 'anthropic',
					code: 'rate_limit',
					status: 429,
				}),
				presenter,
			) as { kind: string; text: string }
			expect(switched.kind).toBe('provider-fallback')
			expect(switched.text).toContain('Namzu used')
			expect(switched.text).not.toMatch(/HTTP 429|rate_limit|Provider chain|fallback #/i)
		})

		it('maps a model refusal to the facts a row needs, and drops what the provider left out', () => {
			const refused = (extra: Record<string, unknown>) =>
				toAgentEvent(
					event({
						type: 'model_refusal',
						model: 'claude-sonnet-5-5',
						providerId: 'anthropic',
						outcome: 'fallback',
						fallbackModel: 'claude-opus-5-5',
						...extra,
					}),
					presenter,
				)
			expect(refused({ category: 'cyber', explanation: 'flagged' })).toEqual({
				kind: 'model-refusal',
				model: 'claude-sonnet-5-5',
				outcome: 'fallback',
				fallbackModel: 'claude-opus-5-5',
				category: 'cyber',
				explanation: 'flagged',
			})
			expect(refused({})).toEqual({
				kind: 'model-refusal',
				model: 'claude-sonnet-5-5',
				outcome: 'fallback',
				fallbackModel: 'claude-opus-5-5',
			})
		})

		it('carries the order to drop the failed attempt’s pieces, and nothing otherwise', () => {
			const swap = (extra: Record<string, unknown>) =>
				toAgentEvent(
					event({
						type: 'provider_fallback',
						fromIndex: 0,
						fromProviderId: 'openai',
						toIndex: 1,
						toProviderId: 'anthropic',
						code: 'network',
						...extra,
					}),
					presenter,
				) as { restart?: boolean }
			expect(swap({ restart: true }).restart).toBe(true)
			expect(swap({})).not.toHaveProperty('restart')
		})
	})

	it('maps tool_executing to tool-start with a command summary', () => {
		const ev = {
			type: 'tool_executing',
			toolUseId,
			toolName: 'bash',
			input: { command: 'ls -la /tmp' },
			...env,
		} as unknown as SessionEvent
		expect(toAgentEvent(ev, presenter)).toEqual({
			kind: 'tool-start',
			turnId,
			toolUseId,
			toolName: 'bash',
			summary: 'ls -la /tmp',
			command: 'ls -la /tmp',
			// A listing only looks, so it folds into the counted line.
			fold: { kind: 'list', hint: '$ ls -la /tmp' },
		})
	})

	it('marks a start read-only only when the predicate says so', () => {
		const start = (toolName: string) =>
			({
				type: 'tool_executing',
				toolUseId,
				toolName,
				input: toolName === 'bash' ? { command: 'touch x' } : { file_path: '/etc/hosts' },
				...env,
			}) as unknown as SessionEvent
		const readsOnly = (name: string) => name === 'read'
		expect(toAgentEvent(start('read'), presenter, readsOnly)).toMatchObject({ readOnly: true })
		expect(toAgentEvent(start('bash'), presenter, readsOnly)).not.toHaveProperty('readOnly')
		expect(toAgentEvent(start('read'), presenter)).not.toHaveProperty('readOnly')
	})

	it('prefers a path field when there is no command', () => {
		const ev = {
			type: 'tool_executing',
			toolUseId,
			toolName: 'read',
			input: { file_path: '/etc/hosts' },
			...env,
		} as unknown as SessionEvent
		expect(toAgentEvent(ev, presenter)).toEqual({
			kind: 'tool-start',
			turnId,
			toolUseId,
			toolName: 'read',
			summary: '/etc/hosts',
		})
	})

	it('maps bounded tool progress to the live call it belongs to', () => {
		const ev = {
			type: 'tool_progress',
			toolUseId,
			toolName: 'bash',
			message: 'compiled 40/120 files',
			fraction: 0.33,
			...env,
		} as unknown as SessionEvent
		expect(toAgentEvent(ev, presenter)).toEqual({
			kind: 'tool-progress',
			turnId,
			toolUseId,
			toolName: 'bash',
			message: 'compiled 40/120 files',
			fraction: 0.33,
		})
	})

	it('maps tool_completed to tool-end with a first-line summary + detail lines', () => {
		const ev = {
			type: 'tool_completed',
			toolUseId,
			toolName: 'bash',
			result: 'multi\n  line  ',
			isError: false,
			durationMs: 3_041,
			...env,
		} as unknown as SessionEvent
		expect(toAgentEvent(ev, presenter)).toEqual({
			kind: 'tool-end',
			output: 'multi\n  line  ',
			turnId,
			toolUseId,
			toolName: 'bash',
			isError: false,
			summary: 'multi',
			durationMs: 3_041,
			detail: ['  line'],
			shell: { stdout: ['multi', '  line  '], stderr: [], failed: false },
		})
	})

	it('carries what a question call reported of the answers to the finished call', () => {
		const facts = {
			kind: 'questions',
			outcome: 'answered',
			questions: [{ question: 'Who?', freeText: 'x: "y"', answered: true }],
		}
		const ev = {
			type: 'tool_completed',
			toolUseId,
			toolName: 'ask_user_question',
			result: 'User answered "Who?" in their own words: "x: "y""',
			isError: false,
			facts,
			...env,
		} as unknown as SessionEvent
		expect(toAgentEvent(ev, presenter)).toMatchObject({ kind: 'tool-end', questions: facts })
	})

	it('headlines a failed command from its facts and keeps the retained output whole', () => {
		const ev = {
			type: 'tool_completed',
			toolUseId,
			toolName: 'bash',
			result: 'STDOUT:\nhi\n\nSTDERR:\nno such file\nError: Command exited with code 2',
			isError: true,
			facts: {
				kind: 'command',
				command: 'echo hi && ls /x',
				exitCode: 2,
				stdout: { head: 'hi', totalLines: 1, totalBytes: 3 },
				stderr: { head: 'no such file', totalLines: 1, totalBytes: 13 },
			},
			...env,
		} as unknown as SessionEvent
		const out = toAgentEvent(ev, presenter)
		expect(out).toMatchObject({
			kind: 'tool-end',
			plainFailure: 'Ran echo hi && ls /x · exited with code 2',
			detail: ['hi', 'no such file'],
		})
	})

	it('marks a call the person answered No to, and keeps the refusal text off the screen', () => {
		const ev = {
			type: 'tool_completed',
			toolUseId,
			toolName: 'bash',
			result:
				'Error: Tool "bash" was not executed. The user declined this. Do not get the same content another way.',
			isError: true,
			presentation: { kind: 'generic', label: 'ls /tmp', declined: { note: 'not now' } },
			...env,
		} as unknown as SessionEvent
		const out = toAgentEvent(ev, presenter)
		expect(out).toMatchObject({ kind: 'tool-end', declined: { note: 'not now' } })
		expect(out).not.toHaveProperty('detail')
	})

	it('carries authored standalone calls and hidden acknowledgements across the host seam', () => {
		const authored = {
			presentCall: () => ({
				kind: 'generic' as const,
				label: 'Capture screenshot',
				presentation: 'activity' as const,
			}),
			presentResult: () => ({
				kind: 'generic' as const,
				label: 'ok',
				visibility: 'hidden' as const,
			}),
		} satisfies ToolPresenter
		expect(
			toAgentEvent(
				{
					type: 'tool_executing',
					toolUseId,
					toolName: 'desktop_control',
					input: { type: 'screenshot' },
					...env,
				} as unknown as SessionEvent,
				authored,
			),
		).toEqual({
			kind: 'tool-start',
			turnId,
			toolUseId,
			toolName: 'desktop_control',
			summary: 'Capture screenshot',
			standalone: true,
		})
		expect(
			toAgentEvent(
				{
					type: 'tool_completed',
					toolUseId,
					toolName: 'desktop_control',
					result: 'ok',
					isError: false,
					...env,
				} as unknown as SessionEvent,
				authored,
			),
		).toEqual({
			kind: 'tool-end',
			output: 'ok',
			turnId,
			toolUseId,
			toolName: 'desktop_control',
			isError: false,
			summary: 'ok',
			hidden: true,
			// The tool's own words for its result travel beside the receipt.
			resultLabel: 'ok',
		})
	})

	it('marks a result the person cancelled on the tool’s own screen', () => {
		const cancelling = {
			presentCall: () => ({ kind: 'generic' as const, label: 'Propose skill x' }),
			presentResult: () => ({
				kind: 'generic' as const,
				label: 'Cancelled — nothing was saved',
				outcome: 'cancelled' as const,
			}),
		} satisfies ToolPresenter
		expect(
			toAgentEvent(
				{
					type: 'tool_completed',
					toolUseId,
					toolName: 'save_skill',
					result: 'The operator cancelled; nothing was written.',
					isError: true,
					...env,
				} as unknown as SessionEvent,
				cancelling,
			),
		).toMatchObject({
			kind: 'tool-end',
			isError: true,
			cancelled: true,
			resultLabel: 'Cancelled — nothing was saved',
		})
	})

	it('maps turn_completed to done and turn_failed to error', () => {
		expect(
			toAgentEvent(
				{
					type: 'turn_completed',
					result: 'ok',
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
			// The session and the turn travel with the answer, so a host can
			// say which conversation and which turn it closes.
		).toEqual({ kind: 'done', sessionId, turnId, text: 'ok' })
		expect(
			toAgentEvent(
				{
					type: 'turn_failed',
					error: 'boom',
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
		).toEqual({ kind: 'error', message: 'boom' })
	})

	it('maps token_usage_updated to a usage event', () => {
		expect(
			toAgentEvent(
				{
					type: 'token_usage_updated',
					usage: { totalTokens: 1234 },
					cost: { totalCost: 0.0456, cacheDiscount: 0, unpricedTokens: 0 },
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
			// The cost record travels whole. Narrowing it to a single number
			// here is what left every surface downstream unable to tell a turn
			// that cost nothing from one nobody could price.
		).toEqual({
			kind: 'usage',
			sessionId,
			turnId,
			totalTokens: 1234,
			cost: { totalCost: 0.0456, cacheDiscount: 0, unpricedTokens: 0 },
		})
	})

	it('carries unpriced tokens across the seam rather than zeroing them', () => {
		// The case above cannot see this: its fixture has `unpricedTokens: 0`,
		// so a mapping that hardcoded zero would satisfy it exactly. This is the
		// only field on the record whose loss is silent — every surface
		// downstream would keep rendering, and would render "free".
		expect(
			toAgentEvent(
				{
					type: 'token_usage_updated',
					usage: { totalTokens: 4210 },
					cost: { totalCost: 0, cacheDiscount: 0, unpricedTokens: 4210 },
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
		).toMatchObject({ cost: { unpricedTokens: 4210 } })
	})

	it('returns null for events the chat surface ignores', () => {
		expect(
			toAgentEvent(
				{
					type: 'iteration_started',
					iteration: 1,
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
		).toBeNull()
		expect(
			toAgentEvent(
				{
					type: 'checkpoint_created',
					...env,
				} as unknown as SessionEvent,
				presenter,
			),
		).toBeNull()
	})
})

const checkpointId = 'f496fad2-a721-4bb9-9a40-b959b0f3ecf8' as CheckpointId
const tc = (over: Partial<ToolCallSummary>): ToolCallSummary => ({
	id: 'call_1',
	name: 'read',
	input: {},
	isDestructive: false,
	...over,
})
const toolReview = (toolCalls: ToolCallSummary[]): HITLDecisionRequest => ({
	type: 'tool_review',
	sessionId,
	turnId,
	checkpointId,
	toolCalls,
})

/** Exempt by name, for the pure-logic tests below. */
const exemptNames =
	(...names: string[]) =>
	(name: string) =>
		names.includes(name.toLowerCase())

describe('batchNeedsPrompt', () => {
	it('does not prompt when every call is exempt', () => {
		expect(
			batchNeedsPrompt([tc({ name: 'read' }), tc({ name: 'glob' })], exemptNames('read', 'glob')),
		).toBe(false)
	})

	it('prompts when any call is not exempt', () => {
		expect(
			batchNeedsPrompt([tc({ name: 'read' }), tc({ name: 'write' })], exemptNames('read')),
		).toBe(true)
	})

	it('prompts for a destructive call even when it is exempt', () => {
		// The override must not be able to wave through something the kernel has
		// flagged. Exemption answers "does this need consent by default", not
		// "is this safe".
		expect(batchNeedsPrompt([tc({ name: 'read', isDestructive: true })], exemptNames('read'))).toBe(
			true,
		)
	})

	it('prompts when nothing is exempt (safe-by-default)', () => {
		expect(batchNeedsPrompt([tc({ name: 'SomeUnknownTool' })], () => false)).toBe(true)
	})
})

/**
 * Against a REAL registry of real tools, so these assert the tools' own
 * declarations rather than a restatement of them.
 *
 * This is the shape of test that would have caught the divergence it was
 * written for: the CLI kept a hand-maintained `READ_ONLY_TOOLS` list that named
 * three tools which declare `readOnly: false`, and nothing compared the two.
 */
describe('isPromptExempt', () => {
	const store = new DiskMemoryStore({ baseDir: join(tmpdir(), 'namzu-exempt-test') })
	const registry = new ToolManager({
		toolsets: [toolset('test', [...getBuiltinTools(), ...buildMemoryTools(store)])],
		messages: () => [],
	})

	it('exempts tools that declare themselves read-only', () => {
		expect(isPromptExempt(registry, 'read', {})).toBe(true)
		expect(isPromptExempt(registry, 'glob', {})).toBe(true)
		expect(isPromptExempt(registry, 'search_memory', {})).toBe(true)
		expect(isPromptExempt(registry, 'read_memory', {})).toBe(true)
	})

	it('prompts for save_memory, which declares readOnly: false', () => {
		// The whole point. It sat on a list called READ_ONLY_TOOLS while
		// declaring the opposite, and what it writes outlives the turn: content
		// saved now is retrievable by `search_memory` in a later session, out of
		// the user's own repository under <cwd>/.namzu/memory.
		expect(isPromptExempt(registry, 'save_memory', {})).toBe(false)
	})

	it('prompts for the ordinary mutating builtins', () => {
		expect(isPromptExempt(registry, 'write', {})).toBe(false)
		expect(isPromptExempt(registry, 'edit', {})).toBe(false)
		expect(isPromptExempt(registry, 'bash', {})).toBe(false)
	})

	it('exempts the task tools by name, as a declared override', () => {
		// These declare `readOnly: false` too. They are exempt anyway, and that
		// is a decision the code states rather than disguises.
		expect(isPromptExempt(registry, 'task_create', {})).toBe(true)
		expect(isPromptExempt(registry, 'task_update', {})).toBe(true)
	})

	it('prompts for a tool the registry has never heard of', () => {
		expect(isPromptExempt(registry, 'SomeUnknownTool', {})).toBe(false)
	})
})

describe('makeResumeHandler', () => {
	it('auto-approves exempt batches without calling onPermission', async () => {
		const onPermission = vi.fn<(r: PermissionRequest) => Promise<PermissionDecision>>()
		const handler = makeResumeHandler({ all: false }, onPermission, 'prompt', exemptNames('read'))
		const decision = await handler(toolReview([tc({ name: 'read' })]))
		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission).not.toHaveBeenCalled()
	})

	it('prompts when nothing is exempt, which is the default', async () => {
		// The parameter defaults to "exempt nothing" rather than to a built-in
		// list. A handler built without being told what may skip the prompt asks
		// about everything, which is the direction a mistake should fall.
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission)
		await handler(toolReview([tc({ name: 'read' })]))
		expect(onPermission).toHaveBeenCalledOnce()
	})

	it('prompts for destructive batches and maps approve', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission)
		const decision = await handler(toolReview([tc({ name: 'write' })]))
		expect(onPermission).toHaveBeenCalledOnce()
		expect(decision).toEqual({ action: 'approve_tools' })
	})

	it('maps reject to reject_tools with feedback', async () => {
		const onPermission = vi.fn(
			async () => ({ kind: 'reject', feedback: 'no' }) as PermissionDecision,
		)
		const handler = makeResumeHandler({ all: false }, onPermission)
		const decision = await handler(toolReview([tc({ name: 'bash', isDestructive: true })]))
		expect(decision).toEqual({ action: 'reject_tools', feedback: 'no' })
	})

	it('approve-all flips the session flag so later batches skip the prompt', async () => {
		const approval = { all: false }
		const onPermission = vi.fn(async () => ({ kind: 'approve-all' }) as PermissionDecision)
		const handler = makeResumeHandler(approval, onPermission)
		await handler(toolReview([tc({ name: 'write' })]))
		expect(approval.all).toBe(true)
		await handler(toolReview([tc({ name: 'edit' })]))
		expect(onPermission).toHaveBeenCalledOnce() // second batch not prompted
	})

	it('a remembered approve-all still asks about a call a rule or a hook asked a person about', async () => {
		// The ACP bridge's latch decides what it forwards; this handler decides
		// what reaches the bridge at all. A call that exists to put its own
		// question must reach it after an approve-all, or the client is never asked.
		const approval = { all: false }
		const onPermission = vi.fn(async () => ({ kind: 'approve-all' }) as PermissionDecision)
		const handler = makeResumeHandler(approval, onPermission)
		await handler(toolReview([tc({ name: 'write' })]))
		expect(approval.all).toBe(true)
		await handler(
			toolReview([
				tc({
					name: 'deploy',
					authorization: { decision: 'review', explicitReview: true, askRule: true },
				}),
			]),
		)
		await handler(toolReview([tc({ name: 'deploy', hookPermission: { decision: 'ask' } })]))
		expect(onPermission).toHaveBeenCalledTimes(3)
	})

	it('auto-approves everything when no onPermission is supplied', async () => {
		const handler = makeResumeHandler({ all: false }, undefined)
		expect(await handler(toolReview([tc({ name: 'write' })]))).toEqual({
			action: 'approve_tools',
		})
	})

	it('approves plans and continues checkpoints', async () => {
		const handler = makeResumeHandler({ all: false }, vi.fn())
		expect(
			await handler({
				type: 'plan_approval',
				sessionId,
				turnId,
				checkpointId,
				plan: { planId: asPlanId('0a90fff7-6b8a-4f97-861f-6337fc9a252c'), title: 't', steps: [] },
			} as HITLDecisionRequest),
		).toEqual({ action: 'approve_plan' })
		expect(
			await handler({
				type: 'iteration_checkpoint',
				sessionId,
				turnId,
				checkpointId,
				summary: {},
			} as unknown as HITLDecisionRequest),
		).toEqual({ action: 'continue' })
	})
})

describe('the interactive permission review', () => {
	it('hands the operator the complete exact input, including a hidden suffix', async () => {
		const input = {
			command: `echo ${'safe '.repeat(80)}&& git push origin main`,
			cwd: '/work',
		}
		const onPermission = vi.fn<(r: PermissionRequest) => Promise<PermissionDecision>>(
			async () => ({ kind: 'approve' }) as PermissionDecision,
		)
		const handler = makeResumeHandler({ all: false }, onPermission)

		await handler(toolReview([tc({ name: 'bash', input })]))

		const request = onPermission.mock.calls[0]?.[0]
		expect(request?.toolCalls[0]?.input).toEqual(input)
	})

	it('does not truncate a large exact input before handing it to a non-terminal reviewer', async () => {
		const input = { command: 'x'.repeat(MAX_REVIEW_VALUE_CHARS + 1) }
		const onPermission = vi.fn<(r: PermissionRequest) => Promise<PermissionDecision>>(async () => ({
			kind: 'approve',
		}))
		const handler = makeResumeHandler({ all: false }, onPermission)

		const decision = await handler(toolReview([tc({ name: 'bash', input })]))

		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission.mock.calls[0]?.[0].toolCalls[0]?.input).toEqual(input)
	})
})

describe('the rows under a tool call', () => {
	it('builds a -old/+new diff for edit', () => {
		expect(callRows('edit', { path: '/x', old_string: 'a\nb', new_string: 'a\nc' })).toEqual([
			'- a',
			'- b',
			'+ a',
			'+ c',
		])
	})

	it('does not invent a creation diff before write executes', () => {
		expect(callRows('write', { path: '/x', content: 'one\ntwo' })).toBeUndefined()
	})

	it('uses the executor diff in completed tool events', () => {
		const event = toAgentEvent(
			{
				type: 'tool_completed',
				sessionId,
				turnId,
				toolUseId,
				toolName: 'write',
				isError: false,
				result: 'Created x (+1 -0)',
				presentation: {
					kind: 'diff',
					path: 'x',
					label: 'Created x (+1 -0)',
					before: '',
					after: 'one\n',
				},
			},
			presenter,
		)
		expect(event).toMatchObject({
			kind: 'tool-end',
			summary: 'Created x (+1 -0)',
			detail: ['+ one'],
		})
	})

	it('draws an edit from the kernel hunks, with the kernel counts, not from the call', () => {
		const event = toAgentEvent(
			{
				type: 'tool_completed',
				sessionId,
				turnId,
				toolUseId,
				toolName: 'edit',
				isError: false,
				result: 'Edited /p/a.ts: 4 replacement(s) (+4 -4)',
				facts: {
					kind: 'edit',
					path: '/p/a.ts',
					replacements: 4,
					added: 4,
					removed: 4,
					hunks: [
						{
							oldStart: 2,
							oldLines: 3,
							newStart: 2,
							newLines: 3,
							lines: [' keep', '-old', '+new', ' keep'],
						},
					],
				},
			} as unknown as SessionEvent,
			presenter,
		)
		expect(event).toMatchObject({
			kind: 'tool-end',
			headline: 'Edited a.ts +4 −4',
			detail: [' 2  keep', ' 3 -old', ' 3 +new', ' 4  keep'],
			// An edit shows whole: no fold. The result row is said by `diff.summary`.
			diff: { mode: 'hunks', added: 4, removed: 4 },
		})
	})

	it('shows a created file as a short diff and an overwrite as a full one', () => {
		const written = (operation: 'created' | 'updated') =>
			toAgentEvent(
				{
					type: 'tool_completed',
					sessionId,
					turnId,
					toolUseId,
					toolName: 'write',
					isError: false,
					result: 'Wrote x',
					facts: {
						kind: 'write',
						path: '/p/x.txt',
						operation,
						added: 1,
						removed: 0,
						hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 1, lines: ['+one'] }],
					},
				} as unknown as SessionEvent,
				presenter,
			)
		expect(written('created')).toMatchObject({
			headline: 'Created x.txt +1',
			diff: { mode: 'file', preview: 10 },
		})
		const updated = written('updated')
		expect(updated).toMatchObject({
			headline: 'Updated x.txt +1',
			diff: { mode: 'hunks' },
		})
		expect(updated).not.toHaveProperty('diff.preview')
	})

	it('names a missing file as the model gave it, not as a raw absolute path', () => {
		const event = toAgentEvent(
			{
				type: 'tool_completed',
				sessionId,
				turnId,
				toolUseId,
				toolName: 'stat_file',
				isError: true,
				result: 'ENOENT',
				facts: { kind: 'failure', reason: 'not_found', subject: '/work/proj/missing-file.txt' },
			} as unknown as SessionEvent,
			presenter,
			undefined,
			'/work/proj',
		)
		// A tool with no label of its own shows its message, not a sentence.
		expect((event as { plainFailure?: string }).plainFailure).toBeUndefined()
	})

	it('reads a call whose arguments did not fit as "Invalid tool parameters", whatever the tool', () => {
		const event = toAgentEvent(
			{
				type: 'tool_completed',
				sessionId,
				turnId,
				toolUseId,
				toolName: 'read',
				isError: true,
				result: 'Error: Tool "read" was called with no arguments. Required: path',
				facts: { kind: 'failure', reason: 'invalid_arguments' },
			} as unknown as SessionEvent,
			presenter,
		)
		expect((event as { plainFailure?: string }).plainFailure).toBe('Invalid tool parameters')
	})

	it('renders creation diffs without a phantom final line', () => {
		expect(
			viewToLines({
				kind: 'diff',
				label: 'Created x (+2 -0)',
				path: 'x',
				before: '',
				after: 'one\n\n',
			}),
		).toEqual(['+ one', '+ '])
		expect(
			viewToSummary({
				kind: 'diff',
				label: 'Created x (+1 -0)',
				path: 'x',
				before: '',
				after: 'one\n',
			}),
		).toBe('Created x (+1 -0)')
	})

	it('returns undefined for non-mutating tools', () => {
		expect(callRows('bash', { command: 'ls' })).toBeUndefined()
		expect(callRows('read', { file_path: '/x' })).toBeUndefined()
	})

	it('gives a diff to a tool this host has never heard of', () => {
		// The reason for the whole change. `remote_patch` could not have been
		// matched by name — it is not `edit` and not `write` — and on the old
		// code it rendered as a truncated JSON blob of its own arguments.
		const registry = new ToolManager({
			toolsets: [
				toolset('test', [
					{
						name: 'remote_patch',
						description: 'patches a remote record',
						inputSchema: { type: 'object' },
						category: 'analysis',
						permissions: [],
						readOnly: false,
						destructive: true,
						concurrencySafe: false,
						presentCall: (input: { before: string; after: string }) => ({
							kind: 'diff' as const,
							before: input.before,
							after: input.after,
						}),
						execute: async () => ({ success: true, output: 'ok' }),
					} as never,
				]),
			],
			messages: () => [],
		})

		const rows = viewToLines(
			createToolPresenter(registry).presentCall('remote_patch', { before: 'old', after: 'new' }),
		)

		expect(rows).toEqual(['- old', '+ new'])
	})
})

describe('the rows under a tool result', () => {
	it('returns output lines for read/bash', () => {
		expect(resultRows('bash', 'line1\nline2')).toEqual(['line1', 'line2'])
	})

	it('returns undefined for edit/write (diff already shown at call time)', () => {
		// MULTI-line results, deliberately. `Updated /x` on its own is
		// suppressed by the single-line rule below whether or not the tool
		// says anything, so the obvious one-line fixture passes with
		// `edit.presentResult` deleted — it answers correctly for the wrong
		// reason. Only output that WOULD have produced rows can tell "the
		// tool declined to show it" apart from "there was nothing to show".
		expect(resultRows('edit', 'Updated /x\n  3 insertions\n  1 deletion')).toBeUndefined()
		expect(resultRows('write', 'Wrote /x\n  120 lines\n  4.2 KB')).toBeUndefined()
	})

	it('returns undefined for single-line or empty results', () => {
		expect(resultRows('bash', 'ok')).toBeUndefined()
		expect(resultRows('bash', '   ')).toBeUndefined()
	})
})

describe('makeResumeHandler under accept-edits', () => {
	it('approves a batch of non-destructive edits and writes without asking', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'accept-edits')
		const decision = await handler(
			toolReview([tc({ name: 'edit' }), tc({ name: 'write' }), tc({ name: 'edit' })]),
		)
		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission).not.toHaveBeenCalled()
	})

	it('still asks when one call in the batch is a shell command', async () => {
		// The batch is reviewed as a unit. Approving the edits while showing
		// only the shell command would be approving something not shown.
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'accept-edits')
		await handler(toolReview([tc({ name: 'edit' }), tc({ name: 'bash' })]))
		expect(onPermission).toHaveBeenCalledOnce()
	})

	it('still asks about an edit a tool declared destructive', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'accept-edits')
		await handler(toolReview([tc({ name: 'edit', isDestructive: true })]))
		expect(onPermission).toHaveBeenCalledOnce()
	})

	it('lets the mode a plan approval leaves for cover a write over an existing file', async () => {
		// `write` declares every call destructive, because its input cannot say
		// whether the file exists. The row "Yes, and auto-accept edits" must not
		// leave a replaced file as the one write that still asks.
		const row = planApprovalRows(false).find((r) => r.id === 'approve-accept-edits')
		expect(row?.mode).toBe('accept-edits')
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, row?.mode)
		const decision = await handler(
			toolReview([tc({ name: 'write', isDestructive: true, input: { path: 'README.md' } })]),
		)
		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission).not.toHaveBeenCalled()
	})

	it('still asks about a write that leaves the folders', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'accept-edits')
		await handler(
			toolReview([
				tc({
					name: 'write',
					isDestructive: true,
					input: { path: '/etc/hosts' },
					escalation: { outsidePaths: ['/etc/hosts'] } as never,
				}),
			]),
		)
		expect(onPermission).toHaveBeenCalledOnce()
	})

	it('lets an exempt tool ride along with the edits', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler(
			{ all: false },
			onPermission,
			'accept-edits',
			exemptNames('read'),
		)
		const decision = await handler(toolReview([tc({ name: 'read' }), tc({ name: 'edit' })]))
		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission).not.toHaveBeenCalled()
	})
})

describe('makeResumeHandler under plan', () => {
	it('approves a read-only batch without asking', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'plan', exemptNames('read'))
		const decision = await handler(toolReview([tc({ name: 'read' })]))
		expect(decision).toEqual({ action: 'approve_tools' })
		expect(onPermission).not.toHaveBeenCalled()
	})

	it('refuses anything that would change state, and tells the model to present the plan', async () => {
		const onPermission = vi.fn(async () => ({ kind: 'approve' }) as PermissionDecision)
		const handler = makeResumeHandler({ all: false }, onPermission, 'plan', exemptNames('read'))
		for (const name of ['edit', 'write', 'bash']) {
			const decision = await handler(toolReview([tc({ name: 'read' }), tc({ name })]))
			expect(decision).toEqual({ action: 'reject_tools', feedback: PLAN_MODE_REFUSAL })
		}
		// Never a prompt: the operator chose plan mode so as not to be asked.
		expect(onPermission).not.toHaveBeenCalled()
	})
})

describe('isPromptExempt and the network', () => {
	it('never exempts a network tool, however read-only it declares itself', () => {
		const registry = new ToolManager({
			toolsets: [toolset('test', [WebFetchTool])],
			messages: () => [],
		})
		expect(WebFetchTool.isReadOnly?.({ url: 'https://example.com' } as never)).toBe(true)
		expect(isPromptExempt(registry, 'web_fetch', { url: 'https://example.com' })).toBe(false)
	})
})

describe('toAgentEvent and reasoning', () => {
	const base = {
		turnId: 'b69a1e4f-bc7c-4031-9fd8-93be940b8ff6',
		iteration: 1,
		messageId: '43030ace-a181-44a2-a1fc-e555d6e73027',
		blockIndex: 0,
	}
	it('maps a reasoning delta to a live-region event and the block end to done', () => {
		expect(
			toAgentEvent(
				{ type: 'reasoning_delta', ...base, text: 'weighing the options' } as never,
				presenter,
			),
		).toEqual({ kind: 'reasoning', text: 'weighing the options' })
		expect(toAgentEvent({ type: 'reasoning_completed', ...base } as never, presenter)).toEqual({
			kind: 'reasoning',
			text: '',
			done: true,
		})
	})

	it('still says thinking for a redacted block that carries no text', () => {
		expect(
			toAgentEvent(
				{ type: 'reasoning_started', ...base, reasoningType: 'redacted_thinking' } as never,
				presenter,
			),
		).toEqual({ kind: 'reasoning', text: '' })
	})
})
