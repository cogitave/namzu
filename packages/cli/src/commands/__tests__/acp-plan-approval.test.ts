import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { MockLLMProvider, ProviderRegistry, asSessionId } from '@namzu/sdk'
import { expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { PROVIDER_REGISTRY } from '../../integrations/providers/index.js'
import { closeSessions, openSessions } from '../../integrations/sessions/store.js'
import { createAgentSession } from '../../tui/agent.js'
import { PLAN_APPROVAL_CAPABILITY, QUESTION_NOTIFICATION } from '../acp-desktop-question.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime } from '../acp.js'

interface CardNotice {
	requestId: string
	planApproval: {
		name: string
		plan: string
		revision: string
		modes: { mode: string; label: string }[]
	}
}

const original = '# Write a small note'
const revised = '# Verify and write a small note'

async function fixture({ bypass = false, offersCard = true, tryEdit = false } = {}) {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-acp-plan-'))
	await mkdir(join(cwd, 'state'))
	vi.stubEnv('NAMZU_HOME', join(cwd, 'state'))
	const sessionId = asSessionId('019a0000-0000-7000-8000-0000000000f3')
	const state = await openSessions(cwd)
	const planPath = state.paths.planFile({ sessionId })
	closeSessions(state)
	await mkdir(dirname(planPath), { recursive: true })
	await writeFile(planPath, original)

	const provider = new MockLLMProvider({
		nextTurn: ({ messages, tools }) => {
			const presenting = tools?.some(({ function: tool }) => tool.name === 'exit_plan_mode')
			const results = messages.filter(({ role }) => role === 'tool').length
			if (presenting && results === 0) return { toolCalls: [{ name: 'exit_plan_mode', args: {} }] }
			if (tryEdit && presenting && results === 1)
				return { toolCalls: [{ name: 'write', args: { path: 'note.txt', content: 'Welcome.' } }] }
			return { text: 'Planning response received.' }
		},
	})
	const construct = vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
	const notices: CardNotice[] = []
	let wake: (() => void) | undefined
	const runtime = createCliAcpRuntime(
		{
			config: {
				sandbox: { enabled: false },
				permissionSettings: {
					allowBypassMode: bypass,
					autoMode: { model: 'mock-model' },
				},
			},
			formatter: {
				name: 'text',
				print: () => {},
				info: () => {},
				error: () => {},
			},
		},
		{
			probe: async () => ({
				preferences: {
					version: 3,
					providers: [{ id: 'zen', model: 'mock-model' }],
					subagents: { active: [] },
				},
				detected: [
					{
						entry: PROVIDER_REGISTRY.zen,
						apiKey: 'synthetic-provider-key',
						source: { kind: 'env', envName: 'SYNTHETIC_PROVIDER_KEY' },
						alternatives: [],
					},
				],
				needsRepickReason: null,
			}),
			createSession: createAgentSession,
			decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
			resolveProjectContext: (ctx: unknown) => ctx,
			resolveSession: async () => ({ sessionId }),
			openSessions,
		} as unknown as AcpRuntimeDependencies,
		{
			clientOffers: (capability) => offersCard && capability === PLAN_APPROVAL_CAPABILITY,
			announce: (method, params) => {
				if (method !== QUESTION_NOTIFICATION || !params.planApproval) return
				notices.push(params as unknown as CardNotice)
				wake?.()
			},
		},
	)
	const controller = new AbortController()
	const turn = runtime.gateway.prompt({
		sessionId,
		prompt: 'Prepare the note.',
		cwd,
		history: [],
		filesystem: undefined,
		signal: controller.signal,
		onEvent: () => {},
		ask: async () => {
			throw new Error('Unexpected tool permission request')
		},
		options: { permissionMode: 'plan' },
	})
	return {
		turn,
		notices,
		provider,
		note: () => readFile(join(cwd, 'note.txt'), 'utf8'),
		revise: () => writeFile(planPath, revised),
		card: async (index = 0) => {
			while (!notices[index])
				await Promise.race([
					new Promise<void>((resolve) => {
						wake = resolve
					}),
					turn.then(() => {
						throw new Error('The reply ended before presenting a plan.')
					}),
				])
			return notices[index] as CardNotice
		},
		answer: (
			card: CardNotice,
			mode?: string,
			feedback?: string,
			revision = card.planApproval.revision,
		) =>
			runtime.answerQuestion?.(sessionId, card.requestId, {
				kind: 'answer',
				answers: [
					{
						questionId: revision,
						selectedOptionIds: mode ? [mode] : [],
						freeText: feedback,
					},
				],
			}),
		close: async () => {
			controller.abort()
			await turn.catch(() => {})
			await runtime.close()
			construct.mockRestore()
			vi.unstubAllEnvs()
			removeTempDir(cwd)
		},
	}
}

it.each(['accept-edits', 'prompt', 'classify', 'bypass'])(
	'applies the offered %s mode before the tool returns',
	async (mode) => {
		const f = await fixture({ bypass: mode === 'bypass', tryEdit: mode === 'accept-edits' })
		try {
			const card = await f.card()
			expect(card.planApproval).toMatchObject({
				name: 'the plan',
				plan: original,
			})
			expect(card.planApproval.modes.map((row) => row.mode)).toContain(mode)
			expect(await f.answer(card, mode)).toEqual({ permissionMode: mode })
			expect((await f.turn).stopReason).toBe('end_turn')
			if (mode === 'accept-edits') expect(await f.note()).toBe('Welcome.')
			expect(JSON.stringify(f.provider.requests.at(-1)?.messages)).toContain(
				'The user approved your plan',
			)
		} finally {
			await f.close()
		}
	},
)

it('sends refusal words to the model without applying a new mode', async () => {
	const f = await fixture({ tryEdit: true })
	try {
		expect(await f.answer(await f.card(), undefined, 'Add verification first.')).toEqual({})
		await f.turn
		await expect(f.note()).rejects.toMatchObject({ code: 'ENOENT' })
		expect(JSON.stringify(f.provider.requests.at(-1)?.messages)).toContain(
			'Add verification first.',
		)
	} finally {
		await f.close()
	}
})

it('refuses the wrong hash and refreshes a card if the file changed', async () => {
	const f = await fixture()
	try {
		const first = await f.card()
		await expect(f.answer(first, 'accept-edits', undefined, 'wrong')).rejects.toThrow(
			'different plan revision',
		)
		await f.revise()
		await expect(f.answer(first, 'accept-edits')).rejects.toThrow('The plan changed')
		const second = await f.card(1)
		expect(second.planApproval.plan).toBe(revised)
		expect(second.planApproval.revision).not.toBe(first.planApproval.revision)
		expect(await f.answer(second, 'accept-edits')).toEqual({
			permissionMode: 'accept-edits',
		})
		await f.turn
		expect(JSON.stringify(f.provider.requests.at(-1)?.messages)).toContain(revised)
	} finally {
		await f.close()
	}
})

it('offers no approval tool to a client that cannot draw the card', async () => {
	const f = await fixture({ offersCard: false })
	try {
		await f.turn
		expect(f.provider.requests.length).toBeGreaterThan(0)
		expect(
			f.provider.requests.every(
				({ tools }) => !tools?.some(({ function: tool }) => tool.name === 'exit_plan_mode'),
			),
		).toBe(true)
		expect(f.notices).toEqual([])
	} finally {
		await f.close()
	}
})
