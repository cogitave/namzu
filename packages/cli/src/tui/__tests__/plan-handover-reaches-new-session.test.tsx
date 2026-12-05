import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message, SessionId } from '@namzu/sdk'
import { expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { openSessions, readConversationRecords } from '../../integrations/sessions/store.js'
import type { PlanApprovalAnswer } from '../../plan/approval.js'
import { readPlanHandoverNotes } from '../../plan/handover.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentSession, SendOptions, SessionScope } from '../agent.js'
import { type Screen, renderToScreen } from './support/screen.js'

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../consent-timing.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../consent-timing.js')>()),
	approvalIsDeliberate: () => true,
}))

interface Turn {
	readonly id: SessionId
	readonly messages: readonly Message[]
	readonly mode: SendOptions['permissionMode']
}

let receiveFirst: (turn: Turn) => void
let receiveSecond: (turn: Turn) => void
let receiveApproval: (answer: PlanApprovalAnswer | undefined) => void

vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({
			preferences: { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } },
			needsRepickReason: null,
			credentialGap: null,
			detected: [],
		}),
		createAgentSession: async (
			_prefs: unknown,
			_providers: unknown,
			options: {
				scope: SessionScope
				cwd: string
			},
		): Promise<AgentSession> => ({
			hasProvider: true,
			sandbox: { unconfined: true, enforced: [], required: [] },
			compact: async () => null,
			providerSummary: 'Planning provider',
			modelSummary: 'Planning model',
			reasoningEffortLevels: [],
			toolNames: () => [],
			presenter: genericPresenter,
			errorHint: null,
			errorKind: null,
			instructionFiles: [],
			skippedInstructionFiles: [],
			mcpConnected: [],
			mcpFailed: [],
			agentIds: [],
			configNotices: [],
			promptExemptTools: () => [],
			resumeDurable: async () => {
				throw new Error('unexpected resume')
			},
			resumePaused: () => {
				throw new Error('unexpected resume')
			},
			close: async () => {},
			send: async function* (messages, sendOptions) {
				const id = options.scope.sessionId
				const turn = { id, messages, mode: sendOptions?.permissionMode }
				if (messages[0]?.content === 'Plan the config migration') {
					const sessions = await openSessions(options.cwd)
					receiveFirst(turn)
					const answer = await sendOptions?.onPlanExit?.(
						{
							plan: 'Update src/config.ts without changing the format.',
							planPath: sessions.paths.planFile({ sessionId: id }),
							bypassAvailable: false,
						},
						sendOptions.signal,
					)
					receiveApproval(answer)
					expect(sendOptions?.signal?.aborted).toBe(true)
				} else {
					receiveSecond(turn)
				}
				yield { kind: 'done', stopReason: 'end_turn' }
			},
		}),
	}
})

const { App } = await import('../App.js')

async function waitForText(screen: Screen, text: string): Promise<void> {
	while (!screen.viewport().some((row) => row.includes(text))) {
		await screen.waitForRender()
		await new Promise<void>((resolve) => setImmediate(resolve))
	}
}

it('starts the selected mode in a fresh conversation with the handover as its first message', async () => {
	const first = new Promise<Turn>((resolve) => {
		receiveFirst = resolve
	})
	const second = new Promise<Turn>((resolve) => {
		receiveSecond = resolve
	})
	const approval = new Promise<PlanApprovalAnswer | undefined>((resolve) => {
		receiveApproval = resolve
	})
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-plan-handover-tui-'))
	const screen = await renderToScreen(
		<App
			ctx={{ cwd, version: '0.0.0-test', launchSettings: { permissionMode: 'plan' } as never }}
		/>,
		{ cols: 110, rows: 35 },
	)
	try {
		await waitForText(screen, 'Type a message')
		screen.press('Plan the config migration')
		await screen.waitForRender()
		screen.press('\r')
		const source = await first
		expect(source.mode).toBe('plan')
		await waitForText(screen, 'Start a new session with this plan')
		const row = screen
			.viewport()
			.find((line) => line.includes('Start a new session with this plan'))
		const digit = row?.match(/(\d)\. Start a new session/)?.[1]
		expect(digit).toBeDefined()
		screen.press(digit ?? '')
		await waitForText(screen, 'Permissions for the new session')
		const ask = screen.viewport().find((line) => line.includes('Ask before changes'))
		const askDigit = ask?.match(/(\d)\. Ask before changes/)?.[1]
		expect(askDigit).toBeDefined()
		screen.press(askDigit ?? '')

		const target = await second
		expect(await approval).toEqual({ kind: 'new-session', mode: 'prompt' })
		expect(target.id).not.toBe(source.id)
		expect(target.mode).toBe('prompt')
		const sessions = await openSessions(cwd)
		expect(target.messages).toHaveLength(1)
		expect(target.messages[0]).toMatchObject({ role: 'user' })
		expect(target.messages[0]?.content).toContain(sessions.paths.planFile({ sessionId: target.id }))
		expect(target.messages[0]?.content).toContain('## Open todos')
		expect(target.messages[0]?.content).toContain('Read the approved plan')
		const sourceFacts = await readConversationRecords(sessions, source.id)
		expect(sourceFacts).not.toBeNull()
		expect(await readConversationRecords(sessions, target.id)).toMatchObject({
			started: { cwd: sourceFacts?.started.cwd, projectId: sourceFacts?.started.projectId },
		})
		expect(await readPlanHandoverNotes(sessions, source.id)).toEqual([
			`Continued the approved plan in session ${target.id}. Open it with /resume.`,
		])
	} finally {
		await screen.unmount()
		removeTempDir(cwd)
	}
})
