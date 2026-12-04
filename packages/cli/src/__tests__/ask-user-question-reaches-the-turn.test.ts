/**
 * `ask_user_question` is mounted where somebody can answer, and the answer
 * the operator gives is the answer the model gets.
 *
 * The SDK tool parks the turn through the handler it was BUILT with; the CLI
 * builds it once per session and routes the park to the turn's `onQuestion`.
 * So the hop that can silently break is the routing: a tool that exists,
 * parks, and returns "the user did not answer" because the holder was never
 * filled. These execute the registered tool after a real `send()` and read
 * what it returns.
 */

import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../__fixtures__/temp-dir.js'

import {
	type Message,
	type ToolContext,
	type ToolDefinition,
	ToolManager,
	type Toolset,
	asSessionId,
	asTurnId,
} from '@namzu/sdk'

import type { DetectedProvider, Preferences } from '../integrations/providers/index.js'
import type { QuestionFn, UserQuestion } from '../tui/agent.js'

const queryCalls: Record<string, unknown>[] = []
vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: Record<string, unknown>) => {
			queryCalls.push(params)
			return (async function* () {})()
		},
	}
})

let root: string

beforeEach(() => {
	queryCalls.length = 0
	root = mkdtempSync(join(tmpdir(), 'namzu-ask-'))
	mkdirSync(join(root, '.git'))
})

afterEach(() => {
	vi.restoreAllMocks()
	removeTempDir(root)
})

const prefs = {
	version: 3,
	providers: [{ id: 'anthropic' }],
	subagents: { active: [] },
} as Preferences

function detectedAnthropic(): DetectedProvider[] {
	return [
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
}

async function openSession(askUser: boolean) {
	const { createAgentSession } = await import('../tui/agent.js')
	return createAgentSession(prefs, detectedAnthropic(), {
		cwd: root,
		...(askUser ? { askUser: true } : {}),
	})
}

async function openQuestionSession() {
	const { createAgentSession } = await import('../tui/agent.js')
	return createAgentSession(prefs, detectedAnthropic(), { cwd: root, questions: true })
}

async function sendOnce(
	session: Awaited<ReturnType<typeof openSession>>,
	onQuestion?: QuestionFn,
): Promise<ToolDefinition | undefined> {
	const messages: Message[] = [{ role: 'user', content: 'hi', timestamp: 0 }]
	for await (const _ of session.send(messages, onQuestion ? { onQuestion } : {})) {
		// drain
	}
	// The LAST call: a test that opens a second session must read that
	// session's registry, not the first one's with its first answerer.
	const tools = new ToolManager({
		toolsets: queryCalls.at(-1)?.toolsets as readonly Toolset[],
		messages: () => [],
	})
	return tools.get('ask_user_question')
}

const askInput = {
	question: 'Which audience is this for?',
	header: 'Audience',
	options: [
		{ label: 'Board (Recommended)', description: 'High level, few slides' },
		{ label: 'Engineers', description: 'Details and diagrams' },
	],
}

function toolContext(): ToolContext {
	return {
		sessionId: asSessionId('019a0000-0000-7000-8000-0000000000c2'),
		turnId: asTurnId('6d7d3240-86b4-4140-9955-c21a15f3d5ae'),
		toolUseId: 'toolu_ask_1',
		abortSignal: new AbortController().signal,
	} as unknown as ToolContext
}

describe('ask_user_question for a host that draws it as a card (`questions`)', () => {
	it('is mounted without the terminal-only things `askUser` brings', async () => {
		const session = await openQuestionSession()
		expect(session.toolNames()).toContain('ask_user_question')
		// The narration tool is what `askUser` adds beside the question; a card host gets neither.
		expect(session.toolNames()).not.toContain('narrate_work')
		expect((await openSession(true)).toolNames()).toContain('narrate_work')
	})

	it('tells the model to ask with the tool, and never through the shell, only where it is mounted', async () => {
		const withTool = await openQuestionSession()
		await sendOnce(withTool, async () => ({ kind: 'skip' }))
		const asking = String(queryCalls.at(-1)?.systemPrompt)
		expect(asking).toContain('ask_user_question')
		expect(asking).toContain('the shell has no keyboard')
		// The terminal's `!` line is not part of a card host's prompt.
		expect(asking).not.toContain('typing `!` before it')

		queryCalls.length = 0
		await sendOnce(await openSession(false))
		expect(String(queryCalls.at(-1)?.systemPrompt)).not.toContain('ask_user_question')
		queryCalls.length = 0
		await sendOnce(await openSession(true))
		// The terminal keeps the prompt it had: its tool is mounted, and the card rule is not added.
		expect(String(queryCalls.at(-1)?.systemPrompt)).not.toContain('the shell has no keyboard')
	})

	it("returns the answer of the turn's answerer, own words included", async () => {
		const session = await openQuestionSession()
		let asked: UserQuestion | undefined
		const tool = await sendOnce(session, async (question) => {
			asked = question
			return { kind: 'answer', selectedOptionIds: [], freeText: 'the sales team' }
		})
		if (!tool) throw new Error('the question tool was not in the registry the turn ran with')
		const result = await tool.execute(askInput, toolContext())
		expect(asked?.options.map((o) => o.label)).toEqual(['Board', 'Engineers'])
		expect(result.output).toContain('in their own words: "the sales team"')
	})
})

describe('ask_user_question', () => {
	it('is mounted only for a session that said somebody can answer', async () => {
		expect((await openSession(true)).toolNames()).toContain('ask_user_question')
		expect((await openSession(false)).toolNames()).not.toContain('ask_user_question')
	})

	it("routes the question to the turn's answerer and returns their choice to the model", async () => {
		const session = await openSession(true)
		let asked: UserQuestion | undefined
		const tool = await sendOnce(session, async (question) => {
			asked = question
			return { kind: 'answer', selectedOptionIds: [question.options[1]?.id ?? ''] }
		})
		if (!tool) throw new Error('the question tool was not in the registry the turn ran with')

		const result = await tool.execute(askInput, toolContext())

		expect(asked?.question).toBe('Which audience is this for?')
		expect(asked?.header).toBe('Audience')
		expect(asked?.options.map((o) => o.label)).toEqual(['Board', 'Engineers'])
		expect(asked?.options.map((o) => o.recommended === true)).toEqual([true, false])
		expect(result.success).toBe(true)
		expect(result.output).toContain('User answered "Which audience is this for?": "Engineers"')
	})

	it('shows a localised recommendation as the flag, and keeps its marker out of the answer', async () => {
		const session = await openSession(true)
		let asked: UserQuestion | undefined
		const tool = await sendOnce(session, async (question) => {
			asked = question
			return { kind: 'answer', selectedOptionIds: [question.options[0]?.id ?? ''] }
		})
		if (!tool) throw new Error('no tool')

		const result = await tool.execute(
			{
				question: 'Sunum kimin için?',
				options: [
					{ label: 'Yönetim kurulu (Önerilen)', recommended: true },
					{ label: 'Mühendisler' },
				],
			},
			toolContext(),
		)

		expect(asked?.options.map((o) => o.label)).toEqual(['Yönetim kurulu', 'Mühendisler'])
		expect(asked?.options[0]?.recommended).toBe(true)
		expect(result.output).toBe('User answered "Sunum kimin için?": "Yönetim kurulu"')
		expect(result.output).not.toContain('Önerilen')
	})

	it('marks the question as one the person may talk over, and relays a talk-it-over as an error result', async () => {
		const session = await openSession(true)
		let asked: UserQuestion | undefined
		const tool = await sendOnce(session, async (question) => {
			asked = question
			return { kind: 'discuss' }
		})
		if (!tool) throw new Error('no tool')
		const result = await tool.execute(askInput, toolContext())
		expect(asked?.discussable).toBe(true)
		expect(result.success).toBe(false)
		expect(result.output).toContain('want to talk the question over first')
		expect(result.output).toContain('Do not assume a choice or consent')
	})

	it('carries free text, and reports a skip as no answer rather than a choice', async () => {
		const session = await openSession(true)
		const tool = await sendOnce(session, async () => ({
			kind: 'answer',
			selectedOptionIds: [],
			freeText: 'the sales team',
		}))
		if (!tool) throw new Error('no tool')
		expect((await tool.execute(askInput, toolContext())).output).toContain(
			'in their own words: "the sales team"',
		)

		const skipped = await sendOnce(await openSession(true), async () => ({ kind: 'skip' }))
		if (!skipped) throw new Error('no tool')
		const result = await skipped.execute(askInput, toolContext())
		expect(result.success).toBe(true)
		expect(result.output).toContain('did not answer')
	})

	it('puts several questions to the answerer at once and returns one answer per question', async () => {
		const session = await openSession(true)
		let asked: UserQuestion | undefined
		const tool = await sendOnce(session, async (question) => {
			asked = question
			const [first, second, third] = question.questions ?? []
			return {
				kind: 'answer',
				selectedOptionIds: [],
				answers: [
					{ questionId: first?.id ?? '', selectedOptionIds: [first?.options[1]?.id ?? ''] },
					{
						questionId: second?.id ?? '',
						selectedOptionIds: (second?.options ?? []).map((o) => o.id),
					},
					{ questionId: third?.id ?? '', selectedOptionIds: [], freeText: 'monthly cost report' },
				],
			}
		})
		if (!tool) throw new Error('the question tool was not in the registry the turn ran with')

		const result = await tool.execute(
			{
				questions: [
					askInput,
					{
						question: 'Which environments?',
						header: 'Environment',
						multiSelect: true,
						options: [{ label: 'Staging' }, { label: 'Production' }],
					},
					{
						question: 'What is it for?',
						header: 'Purpose',
						options: [{ label: 'Report' }, { label: 'Audit' }],
					},
				],
			},
			toolContext(),
		)

		expect(asked?.questions?.map((q) => q.header)).toEqual(['Audience', 'Environment', 'Purpose'])
		expect(asked?.question).toBe('Which audience is this for?')
		expect(result.output).toContain('The user answered 3 of 3 questions:')
		expect(result.output).toContain('Audience: "Engineers"')
		expect(result.output).toContain('Environment: "Staging", "Production"')
		expect(result.output).toContain('Purpose (own words): "monthly cost report"')
	})

	it("hands the answerer the call's abort signal, and declares no deadline of its own", async () => {
		const session = await openSession(true)
		let seen: AbortSignal | undefined
		const tool = await sendOnce(session, async (_question, signal) => {
			seen = signal
			return { kind: 'skip' }
		})
		if (!tool) throw new Error('no tool')
		const context = toolContext()
		await tool.execute(askInput, context)
		// A question waits for the person for as long as they take; what ends it
		// early is the turn stopping, and that reaches the screen through this.
		expect(seen).toBe(context.abortSignal)
		expect(tool.timeoutMs).toBe(Number.POSITIVE_INFINITY)
	})

	it('reports no answer when the turn brought nobody to ask', async () => {
		const session = await openSession(true)
		const tool = await sendOnce(session)
		if (!tool) throw new Error('no tool')

		const result = await tool.execute(askInput, toolContext())

		expect(result.output).toContain('did not answer')
	})
})
