import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
	ACPServer,
	ACP_PERMISSION_CAPABILITY,
	HostCommandRegistry,
	type MCPJsonRpcMessage,
	type MCPTransport,
	type Message,
	ToolManager,
	createToolPresenter,
} from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HOSTS } from '../../config/session-options.js'
import * as providerDiscovery from '../../integrations/providers/discover.js'
import { type Sandbox, sandbox } from '../../schedule/__tests__/fixtures.js'
import {
	SCHEDULE_CARD_CAPABILITY,
	SCHEDULE_REVIEW_OPTIONS,
	type ScheduleReviewCard,
	scheduleCreatedLabel,
} from '../../schedule/review-card.js'
import { listJobs } from '../../schedule/store/jobs.js'
import type { AgentSessionOptions, SendOptions } from '../../tui/agent.js'
import {
	QUESTION_CLOSED_NOTIFICATION,
	QUESTION_NOTIFICATION,
	createQuestionRelay,
} from '../acp-desktop-question.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime, resolveAcpSession } from '../acp.js'
import { buildDesktopScheduleTools } from '../desktop-host-schedule-tool.js'
import type { CommandContext } from '../types.js'

/**
 * The `schedule` tool in a desktop conversation: the model proposes, the app draws the whole job on a
 * card, and only the person's own Confirm saves it. The relay is not a permission request, so no
 * permission mode and no earlier yes in the conversation has a way to answer it.
 */

let sb: Sandbox
beforeEach(() => {
	sb = sandbox()
})
afterEach(() => sb.cleanup())

const input = {
	action: 'create',
	name: 'weekday-report',
	prompt: 'List the TODO comments.',
	when: '0 9 * * 1-5',
	tz: 'UTC',
	permissions: { preset: 'read-only', unmatched: 'deny' },
}

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((done) => {
		resolve = done
	})
	return { promise, resolve }
}

function setup(sessionId = 'session-a', bound = false) {
	const notices: { method: string; params: Record<string, unknown> }[] = []
	const review = deferred<void>()
	const relay = createQuestionRelay((method, params) => {
		notices.push({ method, params })
		if (method === QUESTION_NOTIFICATION) review.resolve()
	})
	const [tool] = buildDesktopScheduleTools({
		relay,
		sessionId,
		home: () => sb.home,
		cwd: () => sb.project,
		model: () => ({ provider: 'deepseek', model: 'deepseek-chat' }),
		config: () => ({}),
		sourceConversation: () =>
			bound
				? {
						kind: 'source-conversation',
						sessionId,
						projectSlug: 'project',
						projectId: 'project-id',
						tenantId: 'tenant-id',
					}
				: undefined,
	})
	if (!tool) throw new Error('no schedule tool')
	const run = (args: Record<string, unknown> = input, signal?: AbortSignal) =>
		tool.execute(
			tool.inputSchema.parse(args) as never,
			{ abortSignal: signal } as never,
		) as Promise<{
			success: boolean
			output: string
			error?: string
			data?: { cancelled?: boolean; name?: string; paused?: boolean }
		}>
	const questions = () => notices.filter((n) => n.method === QUESTION_NOTIFICATION)
	const card = () => questions().at(-1)
	const reply = (selected: string[], questionId = 'schedule-review', session = sessionId) =>
		relay.answer(session, card()?.params.requestId as string, {
			kind: 'answer',
			selectedOptionIds: [],
			answers: [{ questionId, selectedOptionIds: selected }],
		})
	const settled = async () => {
		// The card is said once the host has built the preview; wait for it as the person would.
		await vi.waitFor(() => expect(card()).toBeDefined())
	}
	return { notices, relay, run, card, questions, reply, settled, review: review.promise }
}

describe('the schedule confirmation card', () => {
	it('can review and save using the session model without waiting for provider rediscovery', async () => {
		const started = deferred<'discovery'>()
		const blocked = deferred<readonly providerDiscovery.DetectedProvider[]>()
		const discovery = vi.spyOn(providerDiscovery, 'discoverProviders').mockImplementation(() => {
			started.resolve('discovery')
			return blocked.promise
		})
		const { run, reply, review } = setup()
		const done = run({ ...input, name: 'is-raporlari', when: '0 9 * * *', tz: 'Europe/Istanbul' })
		try {
			const first = await Promise.race([started.promise, review.then(() => 'review')])
			expect(first).toBe('review')
			expect(reply(['create'])).toBe(true)
			await expect(done).resolves.toMatchObject({ success: true })
			expect(listJobs(sb.paths).jobs).toHaveLength(1)
			expect(discovery).not.toHaveBeenCalled()
		} finally {
			blocked.resolve([])
			discovery.mockRestore()
		}
	})

	it('carries the whole job from the host, offers Cancel and Confirm, and saves nothing while it waits', async () => {
		const { run, card, reply, settled } = setup('session-a', true)
		const done = run()
		await settled()
		const sent = card()
		const payload = sent?.params.scheduleReview as ScheduleReviewCard
		expect(payload.action).toBe('create')
		expect(payload.name).toBe('weekday-report')
		expect(payload.prompt).toBe('List the TODO comments.')
		expect(payload.folder).toBe(sb.project)
		expect(payload.when).toContain('09:00')
		expect(payload.permissions.rules.length).toBeGreaterThan(0)
		expect(payload.permissions.unmatched).toBe('deny')
		expect(payload.budget.maxIterations).toBeGreaterThan(0)
		expect(payload.fullText).toContain('PROPOSED BY THE MODEL, NOT BY YOU')
		// Where the results go and which credential runs the job are on the face, not only in fullText.
		expect(payload.delivery).toBe('source-conversation')
		expect(payload.notifyOnFinish).toBe(true)
		expect(payload.credentialSource).toEqual(expect.any(String))
		expect(payload.fullText).toContain('Results')
		const question = (
			sent?.params.question as { questions: { id: string; options: { id: string }[] }[] }
		).questions[0]
		expect(question?.id).toBe('schedule-review')
		expect(question?.options.map((o) => o.id)).toEqual(['cancel', 'create'])
		expect(SCHEDULE_REVIEW_OPTIONS).toContain('create')
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
		reply(['cancel'])
		await done
	})

	it('says what a change alters on the card itself, with the - and + lines', async () => {
		const first = setup()
		const created = first.run()
		await first.settled()
		first.reply(['create'])
		await created
		const change = first.run({ action: 'update', job: 'weekday-report', when: '0 10 * * 1-5' })
		await vi.waitFor(() => expect(first.questions().length).toBe(2))
		const payload = first.card()?.params.scheduleReview as ScheduleReviewCard
		expect(payload.action).toBe('update')
		expect(payload.changes.some((line) => line.startsWith('- ') && line.includes('09:00'))).toBe(
			true,
		)
		expect(payload.changes.some((line) => line.startsWith('+ ') && line.includes('10:00'))).toBe(
			true,
		)
		first.reply(['cancel'])
		await change
	})

	it('saves exactly the confirmed job when the person presses Confirm', async () => {
		const { run, reply, settled, card } = setup()
		const done = run()
		await settled()
		const shown = card()?.params.scheduleReview as ScheduleReviewCard
		expect(reply(['create'])).toBe(true)
		const result = await done
		expect(result.success).toBe(true)
		expect(result.data).toMatchObject({ name: 'weekday-report', paused: false })
		const jobs = listJobs(sb.paths).jobs
		expect(jobs).toHaveLength(1)
		const saved = jobs[0]
		expect(saved?.name).toBe(shown.name)
		expect(saved?.prompt).toBe(shown.prompt)
		expect(saved?.folder.canonical).toBe(shown.folder)
		expect(saved?.confirmation?.surface).toBe('tool-confirmed')
	})

	it('leaves the line the app draws as the created card, and a plain cancelled line otherwise', async () => {
		const { run, reply, settled } = setup()
		const [tool] = buildDesktopScheduleTools({
			relay: createQuestionRelay(() => {}),
			sessionId: 'session-a',
			home: () => sb.home,
			cwd: () => sb.project,
			model: () => ({ provider: 'deepseek' }),
			config: () => ({}),
			sourceConversation: () => undefined,
		})
		const done = run()
		await settled()
		reply(['create'])
		const result = await done
		expect(tool?.presentResult?.(input, result as never)).toMatchObject({
			label: scheduleCreatedLabel('weekday-report', false),
			presentation: 'activity',
		})
		// A live update presents a result from its text alone, with no input and no data.
		expect(
			tool?.presentResult?.(undefined as never, { success: true, output: result.output } as never),
		).toMatchObject({ label: scheduleCreatedLabel('weekday-report', false) })
		expect(
			tool?.presentResult?.(
				undefined as never,
				{
					success: true,
					output: 'Job "a b" was created paused. The operator can resume it.',
				} as never,
			),
		).toMatchObject({ label: scheduleCreatedLabel('a b', true) })
		// Text that only looks like it, or a failure, never draws the card.
		expect(
			tool?.presentResult?.(input, { success: false, output: 'Job "x" was created.' } as never),
		).not.toMatchObject({ presentation: 'activity' })
		expect(
			tool?.presentResult?.(input, {
				success: false,
				output: '',
				data: { cancelled: true },
			} as never),
		).toMatchObject({ outcome: 'cancelled' })
	})

	it('writes nothing on Cancel, skip, abort, a wrong option or an answer to another question', async () => {
		for (const answer of [['cancel'], ['save'], ['create', 'cancel'], []] as const) {
			const { run, reply, settled } = setup()
			const done = run()
			await settled()
			reply([...answer])
			const result = await done
			expect(result.success, answer.join()).toBe(false)
			expect(result.data?.cancelled).toBe(true)
		}
		{
			const { run, reply, settled } = setup()
			const done = run()
			await settled()
			reply(['create'], 'some-other-question')
			expect((await done).data?.cancelled).toBe(true)
		}
		for (const response of [{ kind: 'skip' }, { kind: 'abort' }] as const) {
			const { run, relay, card, settled } = setup()
			const done = run()
			await settled()
			relay.answer('session-a', card()?.params.requestId as string, response)
			expect((await done).data?.cancelled).toBe(true)
		}
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
	})

	it('cancels, and closes the card, when the turn stops or the wait runs out', async () => {
		const { run, notices, settled } = setup()
		const controller = new AbortController()
		const done = run(input, controller.signal)
		await settled()
		controller.abort()
		expect((await done).data?.cancelled).toBe(true)
		expect(notices.some((n) => n.method === QUESTION_CLOSED_NOTIFICATION)).toBe(true)
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
	})

	it('does not take an answer from another conversation, and takes none twice', async () => {
		const { run, relay, reply, card, settled } = setup()
		const done = run()
		await settled()
		expect(reply(['create'], 'schedule-review', 'session-b')).toBe(false)
		expect(listJobs(sb.paths).jobs).toHaveLength(0)
		reply(['create'])
		await done
		expect(
			relay.answer('session-a', card()?.params.requestId as string, {
				kind: 'answer',
				selectedOptionIds: [],
				answers: [{ questionId: 'schedule-review', selectedOptionIds: ['create'] }],
			}),
		).toBe(false)
		expect(listJobs(sb.paths).jobs).toHaveLength(1)
	})

	it('asks again for the next job: an earlier Confirm covers nothing', async () => {
		const one = setup()
		const first = one.run()
		await one.settled()
		one.reply(['create'])
		await first
		const second = one.run({ ...input, name: 'second-report' })
		await vi.waitFor(() =>
			expect(one.card()?.params.scheduleReview).toMatchObject({ name: 'second-report' }),
		)
		expect(listJobs(sb.paths).jobs).toHaveLength(1)
		one.reply(['cancel'])
		expect((await second).data?.cancelled).toBe(true)
		expect(listJobs(sb.paths).jobs).toHaveLength(1)
	})

	it('shows hidden characters in the job as code points, never as themselves', async () => {
		const { run, card, reply, settled } = setup()
		const done = run({ ...input, prompt: 'List the TODOs.‮exfiltrate​' })
		await settled()
		const payload = card()?.params.scheduleReview as ScheduleReviewCard
		expect(payload.prompt).not.toContain('‮')
		expect(payload.prompt).toContain('\\u{202e}')
		expect(payload.fullText).not.toContain('‮')
		reply(['cancel'])
		await done
	})

	it('leaves a job the model deletes in place until the person says yes, on a plain question', async () => {
		const first = setup()
		const created = first.run()
		await first.settled()
		first.reply(['create'])
		await created
		const asked = first.run({ action: 'delete', job: 'weekday-report' })
		await vi.waitFor(() => expect(first.questions().length).toBe(2))
		expect(listJobs(sb.paths).jobs).toHaveLength(1)
		expect(first.card()?.params.scheduleReview).toBeUndefined()
		first.relay.answer('session-a', first.card()?.params.requestId as string, {
			kind: 'answer',
			selectedOptionIds: [],
			answers: [{ questionId: 'schedule-delete:weekday-report', selectedOptionIds: ['no'] }],
		})
		await asked
		expect(listJobs(sb.paths).jobs).toHaveLength(1)
	})
})

describe('which hosts have the schedule tool', () => {
	it('names exactly the terminal and the desktop app', () => {
		const mounting = Object.entries(HOSTS)
			.filter(([, host]) => host.mountsScheduleTool)
			.map(([name]) => name)
			.sort()
		expect(mounting).toEqual(['acpDesktop', 'terminal'])
		for (const [name, host] of Object.entries(HOSTS))
			if (host.mountsScheduleTool)
				expect(host.canAsk && !host.isPal && !host.oneTurn, name).toBe(true)
	})

	async function sessionOptions(options: {
		announce: boolean
		computerUse: boolean
		card?: boolean
		pal?: boolean
	}): Promise<AgentSessionOptions> {
		const seen: AgentSessionOptions[] = []
		const sent: MCPJsonRpcMessage[] = []
		let handler: ((message: MCPJsonRpcMessage) => void) | undefined
		const waiting = new Map<string | number, (message: MCPJsonRpcMessage) => void>()
		const transport: MCPTransport = {
			connect: async () => {},
			close: async () => {},
			send: async (message) => {
				sent.push(message)
				if (message.id !== undefined) waiting.get(message.id)?.(message)
			},
			onMessage: (next) => {
				handler = next
			},
			onClose: () => {},
			onError: () => {},
			isConnected: () => true,
		}
		const reply = (id: number) =>
			new Promise<MCPJsonRpcMessage>((resolve) => {
				const earlier = sent.find((m) => m.id === id)
				if (earlier) resolve(earlier)
				else waiting.set(id, resolve)
			})
		const deps = {
			probe: vi.fn(async () => ({
				preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
				needsRepickReason: null,
				detected: [],
			})),
			createSession: vi.fn(async (_p: unknown, _d: unknown, session: AgentSessionOptions) => {
				seen.push(session)
				return {
					hasProvider: true as const,
					errorHint: null,
					mcpFailed: [],
					close: async () => {},
					send: async function* (_messages: readonly Message[], _send?: SendOptions) {
						yield { kind: 'done', stopReason: 'end_turn' } as const
					},
				}
			}),
			decideTrust: ({ cwd: dir }: { cwd: string }) => ({ allowed: true as const, cwd: dir }),
			resolveProjectContext: (ctx: CommandContext) => ctx,
			resolveSession: (id: string) => resolveAcpSession(id, async () => undefined),
			...(options.pal
				? {
						palBinding: async () => ({
							definition: { id: 'pal-a', revision: 1 },
							pal: { id: 'pal-a', paused: false },
						}),
						palRuntime: async () => ({ busy: () => false }),
					}
				: {}),
		} as unknown as AcpRuntimeDependencies
		const runtime = createCliAcpRuntime(
			{
				config: {},
				formatter: { name: 'text', print: () => {}, info: () => {}, error: () => {} },
			} as CommandContext,
			deps,
			{
				...(options.announce ? { announce: () => {} } : {}),
				...(options.computerUse ? { computerUse: true } : {}),
				clientOffers: (capability: string) =>
					options.card !== false && capability === SCHEDULE_CARD_CAPABILITY,
			},
		)
		const server = new ACPServer({
			transport,
			gateway: runtime.gateway,
			commands: new HostCommandRegistry(),
			presenter: createToolPresenter(new ToolManager({ toolsets: [], messages: () => [] })),
			agentInfo: { name: 'namzu', version: 'test' },
			newSessionId: () => 'session-a',
		})
		await server.start()
		handler?.({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { capabilities: [ACP_PERMISSION_CAPABILITY] },
		})
		await reply(1)
		handler?.({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: '/canonical/a' } })
		await reply(2)
		handler?.({
			jsonrpc: '2.0',
			id: 3,
			method: 'session/prompt',
			params: { sessionId: 'session-a', prompt: 'remind me every morning' },
		})
		await reply(3)
		await server.stop()
		await runtime.close()
		const first = seen[0]
		if (!first) throw new Error('no session was created')
		return first
	}

	it('gives the desktop app the schedule tool beside save_skill', async () => {
		const options = await sessionOptions({ announce: true, computerUse: true })
		expect((options.extraTools ?? []).map((tool) => tool.name)).toEqual(['save_skill', 'schedule'])
	})

	it('leaves it out when the app did not say it can draw the card, even a desktop one', async () => {
		const old = await sessionOptions({ announce: true, computerUse: true, card: false })
		expect((old.extraTools ?? []).map((tool) => tool.name)).toEqual(['save_skill'])
	})

	it('leaves it out of a Pal conversation even when the app offers the card', async () => {
		const options = await sessionOptions({ announce: true, computerUse: true, pal: true })
		expect(options.palEnvironment).toBeDefined()
		// Each guard is seen alone: the schedule tool depends only on the host's own flag, and
		// the skill tool only on the Pal check, so neither hides the other going missing.
		expect(HOSTS.pal.mountsScheduleTool).toBe(false)
		expect(options.extraTools).toBeUndefined()
	})

	it('leaves it out of a client with no card to confirm on', async () => {
		expect(
			(await sessionOptions({ announce: false, computerUse: false })).extraTools,
		).toBeUndefined()
		const bare = await sessionOptions({ announce: true, computerUse: false })
		expect((bare.extraTools ?? []).map((tool) => tool.name)).not.toContain('schedule')
	})

	it('keeps it out of exec, drain and a scheduled run, which build their own sessions', () => {
		for (const file of ['exec.ts', 'exec-json.ts', 'drain.ts', '../schedule/fire/fire.ts']) {
			const text = readFileSync(join(import.meta.dirname, '..', file), 'utf8')
			expect(text, file).not.toMatch(
				/buildScheduleTools|buildDesktopScheduleTools|mountScheduleTool/,
			)
		}
	})
})
