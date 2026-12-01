/**
 * Namzu takes typing from its first frame. While the start is not finished the footer says which
 * step it is in (provider discovery only while discovery runs, then a plain "starting…"), keys
 * typed stay in the box, and an Enter pressed before the session is ready waits and is sent as the
 * first message once it is. Escape takes it back into the box; a start that ends without a session
 * returns it to the box too, so nothing typed is ever lost.
 *
 * Driven through `<App>` with a probe and a session build the test holds open and then releases.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import type { TuiContext } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

const PREFS: Preferences = { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } }

/** What the probe answers, once released. `null` preferences with no provider ends the start at the picker. */
let probeAnswer: 'saved' | 'nothing' = 'saved'
let releaseProbe: () => void = () => {}
let releaseBuild: () => void = () => {}
/** What each send was handed. */
const sent: string[][] = []

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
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
		probeAgentSession: async () => {
			await new Promise<void>((resolve) => {
				releaseProbe = resolve
			})
			return probeAnswer === 'saved'
				? { preferences: PREFS, needsRepickReason: null, detected: [] }
				: { preferences: null, needsRepickReason: null, detected: [] }
		},
		createAgentSession: async (): Promise<AgentSession> => {
			await new Promise<void>((resolve) => {
				releaseBuild = resolve
			})
			return {
				hasProvider: true,
				sandbox: { unconfined: true, enforced: [], required: [] },
				compact: async () => null,
				providerSummary: 'a-provider',
				modelSummary: 'a-model',
				toolNames: () => [],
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
				send: async function* (messages): AsyncIterable<AgentEvent> {
					sent.push(messages.map((message) => String(message.content)))
					yield { kind: 'done' } as AgentEvent
				},
			}
		},
	}
})

const { App } = await import('../App.js')
const ctx: TuiContext = { cwd: '/w', version: '0.0.0-test' }
const mounted: Screen[] = []

afterEach(async () => {
	releaseProbe()
	releaseBuild()
	vi.useRealTimers()
	for (const screen of mounted.splice(0)) await screen.unmount()
	vi.clearAllMocks()
})

async function start() {
	vi.useFakeTimers({
		toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
	})
	sent.length = 0
	probeAnswer = 'saved'
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 80, rows: 30 })
	mounted.push(screen)
	const settleUntil = async (predicate: () => boolean) => {
		for (let i = 0; i < 2000 && !predicate(); i++) {
			await vi.advanceTimersByTimeAsync(40)
			await screen.waitForRender()
		}
		expect(predicate(), screen.viewport().join('\n')).toBe(true)
	}
	const text = () => screen.viewport().join('\n')
	return { screen, settleUntil, text }
}

describe('the footer while Namzu starts', () => {
	it('names provider discovery only while it runs, then says it is starting', async () => {
		const { settleUntil, text } = await start()
		await settleUntil(() => text().includes('discovering providers'))
		releaseProbe()
		await settleUntil(() => text().includes('starting…'))
		expect(text()).not.toContain('discovering providers')
		releaseBuild()
		await settleUntil(() => text().includes('a-model') && !text().includes('starting…'))
	})
})

describe('typing while Namzu starts', () => {
	it('keeps the keys in the box, says an Enter waits, and sends it first once the session is ready', async () => {
		const { screen, settleUntil, text } = await start()
		await settleUntil(() => text().includes('discovering providers'))
		screen.press('show me the totals')
		await settleUntil(() => text().includes('show me the totals'))
		releaseProbe()
		await settleUntil(() => text().includes('starting…'))
		// Still in the box after the step changed: nothing was dropped.
		expect(text()).toContain('show me the totals')

		screen.press('\r')
		await settleUntil(() => text().includes('sends when ready'))
		expect(sent).toHaveLength(0)

		releaseBuild()
		await settleUntil(() => sent.length === 1)
		expect(sent[0]?.join('\n')).toContain('show me the totals')
		expect(text()).not.toContain('sends when ready')
	})

	it('puts a waiting message back in the box on Escape, and does not send it', async () => {
		const { screen, settleUntil, text } = await start()
		await settleUntil(() => text().includes('discovering providers'))
		screen.press('show me the totals')
		await screen.waitForRender()
		screen.press('\r')
		await settleUntil(() => text().includes('sends when ready'))
		screen.press('\u001b')
		await settleUntil(() => !text().includes('sends when ready'))
		expect(text()).toContain('show me the totals')

		releaseProbe()
		await settleUntil(() => text().includes('starting…'))
		releaseBuild()
		await settleUntil(() => text().includes('a-model'))
		expect(sent).toHaveLength(0)
	})

	it('holds one message at a time: a second Enter keeps its words in the box', async () => {
		const { screen, settleUntil, text } = await start()
		await settleUntil(() => text().includes('discovering providers'))
		screen.press('first words')
		await screen.waitForRender()
		screen.press('\r')
		await settleUntil(() => text().includes('sends when ready'))
		screen.press('second words')
		await screen.waitForRender()
		screen.press('\r')
		await settleUntil(() => text().includes('already waiting'))
		expect(text()).toContain('second words')

		releaseProbe()
		await settleUntil(() => text().includes('starting…') || text().includes('sends when ready'))
		releaseBuild()
		await settleUntil(() => sent.length === 1)
		expect(sent[0]?.join('\n')).toContain('first words')
		expect(sent[0]?.join('\n')).not.toContain('second words')
	})

	it('is not sent when the start ends at the provider picker', async () => {
		const { screen, settleUntil, text } = await start()
		await settleUntil(() => text().includes('discovering providers'))
		probeAnswer = 'nothing'
		screen.press('show me the totals')
		await screen.waitForRender()
		screen.press('\r')
		await settleUntil(() => text().includes('sends when ready'))
		releaseProbe()
		await settleUntil(() => !text().includes('sends when ready'))
		expect(sent).toHaveLength(0)
		// The picker owns the screen, so the message is not sent; it waits in the box behind it.
		expect(text()).toContain('No providers detected')
	})
})
