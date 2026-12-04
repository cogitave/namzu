/**
 * The question's caller can stop waiting (the turn is stopped, or the tool
 * call is abandoned). The screen must follow: the question comes off, and no
 * later key press is read as an answer to it. The session is mocked at
 * `send()`, as in `ask-user-question-reaches-app`.
 */

import { render } from 'ink-testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession, SendOptions } from '../agent.js'
import type { TuiContext } from '../types.js'

const PREFS: Preferences = { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } }

let abortFirst = new AbortController()
let abortSecond = new AbortController()
let askSecond = false

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: 't' }),
	startConversation: async () => 'conv',
	requireWritableConversation: async () => {},
	appendMessages: async () => {},
	listRecent: async () => [],
	loadConversation: async () => [],
}))
vi.mock('../../user-commands/store.js', () => ({ discoverUserCommands: () => [] }))

vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({
			preferences: PREFS,
			needsRepickReason: null,
			detected: [],
		}),
		createAgentSession: async (): Promise<AgentSession> => ({
			hasProvider: true,
			sandbox: { unconfined: true, enforced: [], required: [] },
			compact: async () => null,
			providerSummary: 'a-provider',
			modelSummary: 'a-model',
			toolNames: () => ['bash'],
			presenter: genericPresenter,
			errorHint: null,
			errorKind: null,
			agentIds: [],
			configNotices: [],
			instructionFiles: [],
			skippedInstructionFiles: [],
			mcpConnected: [],
			mcpFailed: [],
			resumeDurable: async () => {
				throw new Error('not used by the TUI')
			},
			resumePaused: () => {
				throw new Error('resumePaused is not part of this test')
			},
			close: async () => {},
			promptExemptTools: () => [],
			send: async function* (_messages, opts?: SendOptions): AsyncIterable<AgentEvent> {
				const ask = (id: string, signal: AbortSignal) =>
					opts?.onQuestion?.(
						{
							questionId: id,
							question: `Question ${id}?`,
							header: id,
							options: [
								{ id: 'opt_1', label: 'Board', description: 'High level' },
								{ id: 'opt_2', label: 'Engineers', description: 'Details' },
							],
							multiSelect: false,
							allowFreeText: true,
						},
						signal,
					)
				const first = await ask('first', abortFirst.signal)
				const text = `FIRST ${first?.kind ?? 'nothing'}`
				yield { kind: 'delta', text } as AgentEvent
				if (askSecond) {
					const second = await ask('second', abortSecond.signal)
					yield { kind: 'delta', text: `SECOND ${second?.kind ?? 'nothing'}` } as AgentEvent
				}
				yield { kind: 'done' } as AgentEvent
			},
		}),
	}
})

const { App } = await import('../App.js')

const ctx: TuiContext = {
	cwd: process.cwd(),
	version: '0.0.0-test',
	rules: [],
	skipPermissions: false,
} as unknown as TuiContext

const mounted: Array<{ unmount: () => void }> = []
afterEach(() => {
	for (const m of mounted.splice(0)) m.unmount()
	vi.clearAllMocks()
})

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
const DOWN = '\u001b[B'

async function frameShows(read: () => string | undefined, needle: string) {
	while (!(read() ?? '').includes(needle)) await tick(20)
}

async function frameLacks(read: () => string | undefined, needle: string) {
	while ((read() ?? '').includes(needle)) await tick(20)
}

async function firstQuestionOnScreen() {
	abortFirst = new AbortController()
	abortSecond = new AbortController()
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness.lastFrame, 'Type a message')
	await tick(60)
	harness.stdin.write('go')
	await tick(20)
	harness.stdin.write('\r')
	await frameShows(harness.lastFrame, 'Question first?')
	// Wait for the chooser to be committed before a key can pick a row.
	await tick(80)
	return harness
}

/**
 * The tool gave up on a question (the turn stopped, or the call was
 * abandoned): its signal fires. The question must leave the screen, whatever
 * part of it the person was on, and nothing typed afterwards may be reported
 * as answered. Before, the chooser, the card and the free-text prompt stayed
 * up and took answers nobody was waiting for.
 */
describe('a question whose caller stopped waiting', () => {
	it('leaves the screen with its chooser', async () => {
		askSecond = false
		const harness = await firstQuestionOnScreen()
		abortFirst.abort(new Error('turn stopped'))
		await frameShows(harness.lastFrame, 'FIRST abort')
		expect(harness.lastFrame() ?? '').not.toContain('Question first?')
	})

	it('takes the free-text prompt down, and a later key is not an answer', async () => {
		askSecond = false
		const harness = await firstQuestionOnScreen()
		harness.stdin.write(DOWN)
		await tick(30)
		harness.stdin.write(DOWN)
		await tick(30)
		harness.stdin.write('\r')
		await frameShows(harness.lastFrame, 'Type your answer')
		await tick(40)
		harness.stdin.write('half an answer')
		await tick(30)
		abortFirst.abort(new Error('turn stopped'))
		await frameShows(harness.lastFrame, 'FIRST abort')
		await frameLacks(harness.lastFrame, 'Type your answer')
		harness.stdin.write('\r')
		await tick(60)
		expect(harness.lastFrame() ?? '').not.toContain('Answered "')
	})

	it('does not close the next question when an old signal fires late', async () => {
		askSecond = true
		const harness = await firstQuestionOnScreen()
		harness.stdin.write('\r')
		await frameShows(harness.lastFrame, 'Question second?')
		await tick(80)
		abortFirst.abort(new Error('late'))
		await tick(120)
		expect(harness.lastFrame() ?? '').toContain('Question second?')
		harness.stdin.write('\r')
		await frameShows(harness.lastFrame, 'SECOND answer')
	})
})
