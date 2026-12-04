import { describe, expect, it } from 'vitest'

import { testToolset } from '../../../test-support/toolset.js'
import { ToolManager } from '../../../toolsets/manager.js'
import type { TaskScheduler } from '../../../types/agent/scheduler.js'
import type {
	HITLDecisionRequest,
	HITLResumeDecision,
	ResumeHandler,
} from '../../../types/hitl/index.js'
import type { SessionId, TurnId } from '../../../types/ids/index.js'
import type { ToolContext, ToolDefinition } from '../../../types/tool/index.js'
import { buildAskUserQuestionTool } from '../ask-user-question.js'
import { buildCoordinatorTools } from '../index.js'

const SESSION_ID = '4db4b128-e808-43d9-ac50-b6e79a72c452' as SessionId
const TURN_ID = '0199a3c2-7c1e-7b4a-9d2f-5e6a7b8c9d0e' as TurnId
const TURN = { sessionId: SESSION_ID, turnId: TURN_ID }
const TOOL_USE_ID = 'toolu_question_1'

const NO_ANSWER_SENTINEL =
	'The user did not answer this question. Do not assume a choice or consent; proceed on your best judgment or continue without this information.'

function unusedGateway(): TaskScheduler {
	return {
		async createTask() {
			throw new Error('not used')
		},
		async waitForTask() {
			throw new Error('not used')
		},
		async continueTask() {},
		cancelTask() {},
		getTask() {
			return undefined
		},
		listTasks() {
			return []
		},
		onTaskCompleted() {
			return () => {}
		},
	}
}

function testToolContext(): ToolContext {
	return {
		sessionId: SESSION_ID,
		turnId: TURN_ID,
		workingDirectory: '/tmp/test',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
		toolUseId: TOOL_USE_ID,
	}
}

function contextWithoutToolUseId(): ToolContext {
	return {
		sessionId: SESSION_ID,
		turnId: TURN_ID,
		workingDirectory: '/tmp/test',
		abortSignal: new AbortController().signal,
		env: {},
		log: () => {},
	}
}

function buildTools(opts: {
	resumeHandler?: ResumeHandler
	sessionId?: SessionId
	turnId?: TurnId
}): ToolDefinition[] {
	return buildCoordinatorTools({
		gateway: unusedGateway(),
		workingDirectory: '/tmp/test',
		allowedAgentIds: ['sales-strategy'],
		...opts,
	})
}

function askTool(handler: ResumeHandler): ToolDefinition {
	const tools = buildTools({ resumeHandler: handler, ...TURN })
	const tool = tools.find((t) => t.name === 'ask_user_question')
	if (!tool) throw new Error('ask_user_question tool missing from coordinator builder')
	return tool
}

const baseInput = {
	question: 'Who is the audience?',
	options: [
		{ label: 'Board (Recommended)', description: 'Executive framing, business outcomes first' },
		{ label: 'Engineering team' },
		{ label: 'Customer' },
	],
}

/**
 * Mirror the registry's execution path: input is validated/defaulted
 * through the tool's own zod schema before reaching execute.
 */
async function executeAsk(opts: {
	decision: HITLResumeDecision
	input?: unknown
	context?: ToolContext
}) {
	const requests: HITLDecisionRequest[] = []
	const tool = askTool(async (request) => {
		requests.push(request)
		return opts.decision
	})
	const parsed = tool.inputSchema.parse(opts.input ?? baseInput)
	const result = await tool.execute(parsed, opts.context ?? testToolContext())
	return { result, requests }
}

describe('coordinator ask_user_question registration', () => {
	const noopHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('registers the tool only when resumeHandler and the turn are all present', () => {
		const present = buildTools({ resumeHandler: noopHandler, ...TURN })
		expect(present.some((t) => t.name === 'ask_user_question')).toBe(true)
	})

	it('does not register without a turn', () => {
		expect(
			buildTools({ resumeHandler: noopHandler, sessionId: SESSION_ID }).some(
				(t) => t.name === 'ask_user_question',
			),
		).toBe(false)
		const tools = buildTools({ resumeHandler: noopHandler })
		expect(tools.some((t) => t.name === 'ask_user_question')).toBe(false)
	})

	it('does not register without a resumeHandler', () => {
		const tools = buildTools({ ...TURN })
		expect(tools.some((t) => t.name === 'ask_user_question')).toBe(false)
	})

	it('does not register with neither', () => {
		const tools = buildTools({})
		expect(tools.some((t) => t.name === 'ask_user_question')).toBe(false)
	})

	it('pins the gate-relevant flags — custom, read-only, non-destructive, NOT concurrency-safe', () => {
		const tool = askTool(noopHandler)
		expect(tool.category).toBe('custom')
		expect(tool.permissions).toEqual([])
		expect(tool.isReadOnly?.({})).toBe(true)
		expect(tool.isDestructive?.({})).toBe(false)
		// The single most load-bearing flag: hosts key park registries by
		// turn, so intra-turn questions MUST serialize. true would let
		// executeBatch open concurrent parks that clobber and deadlock.
		expect(tool.isConcurrencySafe?.({})).toBe(false)
	})
})

describe('coordinator ask_user_question input schema', () => {
	const noopHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('rejects fewer than 2 options and more than 4', () => {
		const tool = askTool(noopHandler)
		expect(
			tool.inputSchema.safeParse({
				question: 'Pick?',
				options: [{ label: 'Only one' }],
			}).success,
		).toBe(false)
		expect(
			tool.inputSchema.safeParse({
				question: 'Pick?',
				options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }, { label: 'D' }, { label: 'E' }],
			}).success,
		).toBe(false)
	})

	it('rejects headers longer than 24 characters', () => {
		const tool = askTool(noopHandler)
		expect(
			tool.inputSchema.safeParse({
				...baseInput,
				header: 'x'.repeat(25),
			}).success,
		).toBe(false)
		expect(
			tool.inputSchema.safeParse({
				...baseInput,
				header: 'Audience',
			}).success,
		).toBe(true)
	})
})

/**
 * The model-facing schema is a module-level object shared by every tool this
 * builder produces, so it is copied on the way out — TWICE, at two independent
 * boundaries, and each test below pins exactly one of them. The builder clones
 * when it attaches the schema to the definition; the registry clones again
 * when it renders a definition for the wire. Removing either clone fails one
 * of these and not the other, which is how they were confirmed non-vacuous.
 *
 * Both clones survived a version in which neither test did: the defences were
 * still in the source and nothing pinned them, which is precisely the state
 * where a later edit drops one and no gate objects.
 *
 * The failure they prevent is not hypothetical. A caller that mutates a schema
 * it received — normalizing it for one provider, adding a legacy alias — would
 * otherwise be editing the object every OTHER tool instance in the process is
 * also handing out, including definitions already registered in another turn.
 */
describe('coordinator ask_user_question canonical schema isolation', () => {
	const noopHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('returns a fresh schema on every render from the registry boundary', () => {
		const registry = new ToolManager({
			toolsets: [testToolset(askTool(noopHandler))],
			messages: () => [],
		})

		const first = registry.toLLMTools()[0]?.function.parameters
		expect(first).toEqual(askTool(noopHandler).modelInputSchema)
		const firstProperties = first?.properties as Record<string, unknown>
		firstProperties.legacy_options = { type: 'string' }

		const next = registry.toLLMTools()[0]?.function.parameters
		expect(JSON.stringify(next)).not.toContain('legacy_options')
		expect(next).toEqual(askTool(noopHandler).modelInputSchema)
	})

	it('isolates the schema between two results of the public builder', () => {
		const first = askTool(noopHandler)
		const second = askTool(noopHandler)
		expect(first.modelInputSchema).not.toBe(second.modelInputSchema)

		const firstProperties = first.modelInputSchema?.properties as Record<string, unknown>
		firstProperties.legacy_options = { type: 'string' }

		expect(JSON.stringify(second.modelInputSchema)).not.toContain('legacy_options')
	})

	it('rejects an unknown property inside an option, not only at the root', () => {
		const tool = askTool(noopHandler)

		expect(
			tool.inputSchema.safeParse({
				...baseInput,
				options: [{ label: 'A', weight: 3 }, { label: 'B' }],
			}).success,
		).toBe(false)
	})
})

describe('coordinator ask_user_question request synthesis', () => {
	it('synthesizes the park request from its own context — questionId = toolUseId', async () => {
		const { requests } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
		})

		expect(requests).toHaveLength(1)
		const request = requests[0]
		if (!request || request.type !== 'user_question') {
			throw new Error('expected a user_question request')
		}
		expect(request).toMatchObject({ sessionId: SESSION_ID, turnId: TURN_ID })
		expect(request.checkpointId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		)
		expect(request.question.questionId).toBe(TOOL_USE_ID)
		expect(request.question.question).toBe('Who is the audience?')
		// zod defaults applied by the schema parse, exactly like the registry
		expect(request.question.multiSelect).toBe(false)
		expect(request.question.allowFreeText).toBe(true)
		// The host is handed the recommendation as a field and the label
		// without the marker the model wrote into it.
		expect(request.question.options).toEqual([
			{
				id: 'opt_1',
				label: 'Board',
				description: 'Executive framing, business outcomes first',
				recommended: true,
			},
			{ id: 'opt_2', label: 'Engineering team' },
			{ id: 'opt_3', label: 'Customer' },
		])
	})

	it('parks with the recommendation the model flagged, and a localised marker out of the label', async () => {
		const { requests } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_2'] },
			input: {
				question: 'Kitle kim?',
				options: [
					{ label: 'Mühendisler' },
					{ label: 'Yönetim kurulu (Önerilen)', recommended: true },
				],
			},
		})
		const request = requests[0]
		if (!request || request.type !== 'user_question') {
			throw new Error('expected a user_question request')
		}
		expect(request.question.options).toEqual([
			{ id: 'opt_1', label: 'Mühendisler' },
			{ id: 'opt_2', label: 'Yönetim kurulu', recommended: true },
		])
	})

	it('preserves an arbitrary provider correlation id while minting a safe fallback checkpoint', async () => {
		const toolUseId = 'provider:call/9.ü'
		const { requests, result } = await executeAsk({
			decision: {
				action: 'answer_question',
				questionId: toolUseId,
				selectedOptionIds: ['opt_1'],
			},
			context: { ...testToolContext(), toolUseId },
		})

		expect(result).toMatchObject({ success: true, data: { answered: true } })
		expect(requests).toHaveLength(1)
		expect(requests[0]?.checkpointId).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		)
		expect(requests[0]).toMatchObject({
			type: 'user_question',
			question: { questionId: toolUseId },
		})
	})

	it('threads header / multiSelect / allowFreeText through verbatim', async () => {
		const { requests } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
			input: {
				...baseInput,
				header: 'Audience',
				multiSelect: true,
				allowFreeText: false,
			},
		})
		const request = requests[0]
		if (!request || request.type !== 'user_question') {
			throw new Error('expected a user_question request')
		}
		expect(request.question.header).toBe('Audience')
		expect(request.question.multiSelect).toBe(true)
		expect(request.question.allowFreeText).toBe(false)
	})

	it('hard-fails without ctx.toolUseId and never parks', async () => {
		const { result, requests } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
			context: contextWithoutToolUseId(),
		})
		expect(result.success).toBe(false)
		expect(result.error).toContain('toolUseId')
		expect(requests).toHaveLength(0)
	})
})

describe('coordinator ask_user_question decision -> output mapping', () => {
	it('quotes question and selected label verbatim, stripping " (Recommended)"', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(
			'User answered "Who is the audience?": "Board"\nWhat the picked options mean:\n- "Board": Executive framing, business outcomes first',
		)
		expect(result.data).toEqual({
			question: 'Who is the audience?',
			selected: [
				{
					id: 'opt_1',
					label: 'Board',
					description: 'Executive framing, business outcomes first',
					recommended: true,
				},
			],
			answered: true,
		})
	})

	it.each([
		['Yönetim kurulu (Önerilen)', 'Yönetim kurulu'],
		['Vorstand (Empfohlen)', 'Vorstand'],
		['董事会（推荐）', '董事会'],
	])(
		'never records the marker of %j on the flagged option in the answer the model reads',
		async (label, clean) => {
			const { result } = await executeAsk({
				decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
				input: {
					question: 'Who is the audience?',
					options: [{ label, recommended: true }, { label: 'Engineering team' }],
				},
			})
			expect(result.output).toBe(`User answered "Who is the audience?": "${clean}"`)
			expect(result.data).toEqual({
				question: 'Who is the audience?',
				selected: [{ id: 'opt_1', label: clean, recommended: true }],
				answered: true,
			})
		},
	)

	it.each([
		['with the flag left out', {}],
		['with recommended: false', { recommended: false }],
	])('shows and records an unflagged first option exactly as written, %s', async (_, flag) => {
		// Recommending is optional: a first option nobody flagged is not the
		// recommendation, and "(AWS)" is part of what the person chose.
		const { requests, result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
			input: {
				question: 'Where should it run?',
				options: [
					{ label: 'Cloud (AWS)', ...flag },
					{ label: 'On-premises', ...flag },
				],
			},
		})
		const request = requests[0]
		if (!request || request.type !== 'user_question') {
			throw new Error('expected a user_question request')
		}
		expect(request.question.options).toEqual([
			{ id: 'opt_1', label: 'Cloud (AWS)' },
			{ id: 'opt_2', label: 'On-premises' },
		])
		expect(result.output).toBe('User answered "Where should it run?": "Cloud (AWS)"')
		expect(result.data).toEqual({
			question: 'Where should it run?',
			selected: [{ id: 'opt_1', label: 'Cloud (AWS)' }],
			answered: true,
		})
	})

	it.each([
		['Cloud (AWS) (Recommended)', 'Cloud (AWS)'],
		['Tests (unit) (Recommended)', 'Tests (unit)'],
	])('shows and records %j, the old instruction followed, as %j', async (label, clean) => {
		// The old tool description told the model to append " (Recommended)",
		// and a checkpoint written before the upgrade re-executes that call:
		// the answer read "Cloud (AWS)" then and must still read it.
		const { requests, result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_1'] },
			input: {
				question: 'Where should it run?',
				options: [{ label }, { label: 'On-premises' }],
			},
		})
		const request = requests[0]
		if (!request || request.type !== 'user_question') {
			throw new Error('expected a user_question request')
		}
		expect(request.question.options).toEqual([
			{ id: 'opt_1', label: clean, recommended: true },
			{ id: 'opt_2', label: 'On-premises' },
		])
		expect(result.output).toBe(`User answered "Where should it run?": "${clean}"`)
		expect(result.data).toEqual({
			question: 'Where should it run?',
			selected: [{ id: 'opt_1', label: clean, recommended: true }],
			answered: true,
		})
	})

	it('records no recommendation on an option the model did not recommend', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_2'] },
		})
		expect(result.data).toMatchObject({
			selected: [{ id: 'opt_2', label: 'Engineering team' }],
		})
		expect((result.data as { selected: object[] }).selected[0]).not.toHaveProperty('recommended')
	})

	it('joins multiple selected labels', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_2', 'opt_3'] },
			input: { ...baseInput, multiSelect: true },
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(
			'User answered "Who is the audience?": "Engineering team", "Customer"',
		)
	})

	it.each([[['Tests (unit)', 'Tests (e2e)']], [['Tests (e2e)', 'Tests (unit)']]])(
		'shows and records the groups two flagged options of a multi-select differ in, %j',
		async (flagged) => {
			const { requests, result } = await executeAsk({
				decision: { action: 'answer_question', selectedOptionIds: ['opt_1', 'opt_2'] },
				input: {
					question: 'Which checks should I run?',
					options: [...flagged.map((label) => ({ label, recommended: true })), { label: 'Lint' }],
					multiSelect: true,
				},
			})
			const request = requests[0]
			if (!request || request.type !== 'user_question') {
				throw new Error('expected a user_question request')
			}
			expect(request.question.options.map((option) => option.label)).toEqual([...flagged, 'Lint'])
			expect(result.output).toBe(
				`User answered "Which checks should I run?": "${flagged[0]}", "${flagged[1]}"`,
			)
		},
	)

	it('renders a free-text-only answer "in their own words"', async () => {
		const { result } = await executeAsk({
			decision: {
				action: 'answer_question',
				selectedOptionIds: [],
				freeText: 'A mixed partner audience',
			},
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(
			'User answered "Who is the audience?" in their own words: "A mixed partner audience"',
		)
		expect(result.data).toEqual({
			question: 'Who is the audience?',
			selected: [],
			freeText: 'A mixed partner audience',
			answered: true,
		})
	})

	it('emits both the selection line and the additional note when both are present', async () => {
		const { result } = await executeAsk({
			decision: {
				action: 'answer_question',
				selectedOptionIds: ['opt_2'],
				freeText: 'Keep it under 10 slides',
			},
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(
			'User answered "Who is the audience?": "Engineering team"\n' +
				'Additional note from the user: "Keep it under 10 slides"',
		)
	})

	it('maps an empty answer to the explicit no-answer sentinel (answered: false, not consent)', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: [] },
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(NO_ANSWER_SENTINEL)
		expect(result.data).toEqual({ question: 'Who is the audience?', answered: false })
	})

	it('treats whitespace-only free text as no answer', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: [], freeText: '   ' },
		})
		expect(result.output).toBe(NO_ANSWER_SENTINEL)
	})

	it('drops unknown option ids; all-unknown degrades to the sentinel', async () => {
		const { result } = await executeAsk({
			decision: { action: 'answer_question', selectedOptionIds: ['opt_9'] },
		})
		expect(result.output).toBe(NO_ANSWER_SENTINEL)
	})

	it('maps abort to a declined, turn-ending result', async () => {
		const { result } = await executeAsk({
			decision: { action: 'abort', reason: 'user dismissed' },
		})
		expect(result.success).toBe(false)
		expect(result.output).toBe(
			'The user declined to answer and asked to stop. Acknowledge briefly and end your turn.',
		)
		expect(result.data).toEqual({
			question: 'Who is the audience?',
			answered: false,
			declined: true,
		})
	})

	it('converts misdirected legacy decisions to the sentinel (rolling-deploy guard)', async () => {
		for (const decision of [
			{ action: 'continue' },
			{ action: 'approve_tools' },
			{ action: 'approve_plan' },
		] as const) {
			const { result } = await executeAsk({ decision })
			expect(result.success).toBe(true)
			expect(result.output).toBe(NO_ANSWER_SENTINEL)
		}
	})

	it('degrades a questionId mismatch to the sentinel — never fabricates against the wrong question', async () => {
		const { result } = await executeAsk({
			decision: {
				action: 'answer_question',
				selectedOptionIds: ['opt_1'],
				questionId: 'toolu_some_other_question',
			},
		})
		expect(result.success).toBe(true)
		expect(result.output).toBe(NO_ANSWER_SENTINEL)
	})

	it('accepts the answer when questionId matches the asking toolUseId', async () => {
		const { result } = await executeAsk({
			decision: {
				action: 'answer_question',
				selectedOptionIds: ['opt_1'],
				questionId: TOOL_USE_ID,
			},
		})
		expect(result.success).toBe(true)
		expect(result.output).toContain('User answered "Who is the audience?": "Board"')
	})
})

describe('the question contract is closed, not merely shaped', () => {
	const noopHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('publishes one closed model-facing schema', () => {
		const tool = askTool(noopHandler)

		expect(tool.modelInputSchema).toMatchObject({
			type: 'object',
			required: ['questions'],
			additionalProperties: false,
		})
		// The whole point of the array declaration: a model that serializes
		// its options once tends to keep doing it, and a closed schema makes
		// a capable provider refuse at generation time instead of after.
		const item = (
			tool.modelInputSchema as {
				properties: {
					questions: { type: string; items: { properties: Record<string, { type: string }> } }
				}
			}
		).properties.questions
		expect(item.type).toBe('array')
		expect(item.items.properties.options?.type).toBe('array')
		expect(tool.enforceModelInput).toBe(true)
	})

	it('rejects a serialized options string and other malformed option shapes', () => {
		const tool = askTool(noopHandler)

		for (const options of [
			'<options><option><label>Board</label></option></options>',
			'[{"label":"Board"},{"label":"Engineering"}]',
			[42, { label: 'Engineering' }],
			[{ description: 'Missing label' }, { label: 'Engineering' }],
			[{ label: 'Board', description: 42 }, { label: 'Engineering' }],
		]) {
			expect(
				tool.inputSchema.safeParse({ question: 'Who is the audience?', options }).success,
				JSON.stringify(options),
			).toBe(false)
		}
	})

	it('rejects a field it does not declare, rather than dropping it', () => {
		const tool = askTool(noopHandler)
		const valid = {
			question: 'Who is the audience?',
			options: [{ label: 'Board' }, { label: 'Engineering' }],
		}

		expect(tool.inputSchema.safeParse(valid).success).toBe(true)

		// Without `.strict()` zod strips these, so the call proceeds as if the
		// caller had never written them — a misspelling becomes a silent no-op.
		for (const extra of [
			{ ...valid, multiSelct: true },
			{ ...valid, choices: ['a', 'b'] },
			{
				...valid,
				options: [{ label: 'Board', reason: 'why' }, { label: 'Engineering' }],
			},
		]) {
			expect(tool.inputSchema.safeParse(extra).success, JSON.stringify(extra)).toBe(false)
		}
	})

	it('carries a recovery hint that names the shape to retry with', () => {
		const tool = askTool(noopHandler)

		expect(tool.validationErrorHint).toContain('"options" must be a JSON array')
		expect(tool.validationErrorHint).toContain('never a string')
		expect(tool.validationErrorHint).toContain('"recommended":true')
	})

	it('takes the recommendation as a field and never asks for a marker in the label', () => {
		const tool = askTool(noopHandler)
		const option = (
			tool.modelInputSchema as {
				properties: {
					questions: {
						items: {
							properties: { options: { items: { properties: Record<string, { type: string }> } } }
						}
					}
				}
			}
		).properties.questions.items.properties.options.items.properties
		expect(option.recommended?.type).toBe('boolean')
		expect(
			tool.inputSchema.safeParse({
				question: 'Who is the audience?',
				options: [{ label: 'Board', recommended: true }, { label: 'Engineering' }],
			}).success,
		).toBe(true)

		// The old instruction was to append " (Recommended)"; a model answering
		// in the user's language translated it. Nothing tells it to any more.
		for (const text of [
			tool.description,
			JSON.stringify(tool.modelInputSchema),
			tool.validationErrorHint ?? '',
		]) {
			expect(text).not.toMatch(/append/i)
			expect(text).not.toContain('"label":"First (Recommended)"')
		}
		expect(tool.description).toContain('recommended: true')
	})
})

describe('the plan-approval sentence names only a tool the host mounts', () => {
	const resumeHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('names the approval tool the host passes', () => {
		const tool = buildAskUserQuestionTool({ resumeHandler, planApprovalTool: 'exit_plan_mode' })
		expect(tool.description).toContain('plan ratification goes through `exit_plan_mode`.')
		expect(tool.description).not.toContain('approve_plan')
	})

	it('names no tool when the host passes none', () => {
		const tool = buildAskUserQuestionTool({ resumeHandler })
		expect(tool.description).toContain('plan ratification goes through the plan-approval tool.')
		expect(tool.description).not.toContain('approve_plan')
	})
})

describe('the description shows one realistic call', () => {
	const resumeHandler: ResumeHandler = async () => ({ action: 'continue' })

	it('carries a sample call whose JSON parses and passes the tool schema', () => {
		const tool = buildAskUserQuestionTool({ resumeHandler })
		const sample = /Example call: (\{.*\})\.$/.exec(tool.description)?.[1]
		expect(sample).toBeDefined()
		const parsed = JSON.parse(sample ?? '{}')
		expect(tool.inputSchema.safeParse(parsed).success).toBe(true)
	})
})
