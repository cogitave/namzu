/**
 * Finished background work leaves the task list on its own clock, and the
 * screens around the list say the same thing: the footer count, the away
 * recap and the line that closes a turn.
 *
 * Time is faked end to end (timers and the clock), so every wait is a number
 * the test advances.
 */

import type { BackgroundJob, BackgroundJobOutput } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import { BACKGROUND_EVICT_MS } from '../background-eviction.js'
import { terminalFocus } from '../terminal-focus.js'
import type { TuiContext } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

const preferences: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}

const ctx: TuiContext = { cwd: '/work', version: '0.0.0-test' }
let jobs: BackgroundJob[] = []
let ready: Promise<void>
let announceReady: () => void
const exitListeners = new Set<(job: BackgroundJob) => void>()
let mounted: Screen | null = null

function job(
	id: string,
	command: string,
	status: BackgroundJob['status'] = 'running',
): BackgroundJob {
	return { id, owner: 'session', command, status, startedAt: Date.now() }
}

/** The job ends now: the session's list changes and its listeners hear of it. */
function end(id: string): void {
	const previous = jobs.find((entry) => entry.id === id)
	if (!previous) throw new Error(`No job ${id}`)
	const ended: BackgroundJob = { ...previous, status: 'exited', exitedAt: Date.now(), exitCode: 0 }
	jobs = jobs.map((entry) => (entry.id === id ? ended : entry))
	for (const listener of exitListeners) listener(ended)
}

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
vi.mock('../../integrations/sessions/recap.js', () => ({
	generateRecap: async () => 'Tidying the build scripts.',
}))
vi.mock('../../user-commands/store.js', () => ({ discoverUserCommands: () => [] }))

vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({ preferences, needsRepickReason: null, detected: [] }),
		createAgentSession: async (): Promise<AgentSession> => {
			announceReady()
			return {
				hasProvider: true,
				sandbox: { unconfined: true, enforced: [], required: [] },
				compact: async () => null,
				providerSummary: 'a-provider',
				modelSummary: 'a-model',
				toolNames: () => ['bash', 'job'],
				presenter: genericPresenter,
				errorHint: null,
				errorKind: null,
				instructionFiles: [],
				skippedInstructionFiles: [],
				mcpConnected: [],
				mcpFailed: [],
				agentIds: [],
				configNotices: [],
				sideModel: {} as never,
				resumeDurable: async () => {
					throw new Error('not used by this test')
				},
				resumePaused: () => {
					throw new Error('not used by this test')
				},
				close: async () => {},
				promptExemptTools: () => [],
				jobs: () => jobs,
				readJob: (id): BackgroundJobOutput => ({
					chunk: `output of ${id}\n`,
					nextOffset: 0,
					droppedBytes: 0,
					status: 'running',
				}),
				stopJob: async (id) => jobs.find((entry) => entry.id === id)!,
				onJobExit: (listener) => {
					exitListeners.add(listener)
					return () => exitListeners.delete(listener)
				},
				send: async function* (): AsyncIterable<AgentEvent> {
					yield { kind: 'delta', text: 'ok' }
					yield { kind: 'done', stopReason: 'end_turn' }
				},
			}
		},
	}
})

const { App } = await import('../App.js')

beforeEach(() => {
	jobs = []
	exitListeners.clear()
	ready = new Promise<void>((resolve) => {
		announceReady = resolve
	})
	vi.stubEnv('NAMZU_RECAP_WAIT_MS', '60000')
})

afterEach(async () => {
	await mounted?.unmount()
	mounted = null
	vi.useRealTimers()
	vi.unstubAllEnvs()
	vi.restoreAllMocks()
	terminalFocus.set(true)
})

async function mount(): Promise<Screen> {
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 100, rows: 28, scrollback: 200 })
	mounted = screen
	await ready
	await screen.waitForRender()
	// From here every wait is a number the test advances.
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
	return screen
}

async function submit(screen: Screen, text: string): Promise<void> {
	screen.press(text)
	await screen.waitForRender()
	screen.press('\r')
	await screen.waitForRender()
}

async function advance(screen: Screen, ms: number): Promise<void> {
	await vi.advanceTimersByTimeAsync(ms)
	await screen.waitForRender()
}

const text = (screen: Screen): string => screen.viewport().join('\n')
/** Only the Background panel's rows: the conversation above it names finished work too. */
const panel = (screen: Screen): string =>
	screen
		.viewport()
		.filter((row) => row.includes('│'))
		.join('\n')

it('evicts every ended row at its own time, however many end at different times', async () => {
	jobs = [job('b1', 'build alpha'), job('b2', 'build bravo'), job('b3', 'serve charlie')]
	const screen = await mount()
	await submit(screen, '/tasks')

	end('b1')
	await advance(screen, 10_000)
	end('b2')
	await advance(screen, 1_000)
	expect(panel(screen)).toContain('build alpha')
	expect(panel(screen)).toContain('build bravo')

	// The first row's time: it leaves; the second, which ended later, stays.
	await advance(screen, BACKGROUND_EVICT_MS - 11_000 + 1)
	expect(panel(screen)).not.toContain('build alpha')
	expect(panel(screen)).toContain('build bravo')

	// The second row's time: a clock that had stopped after the first would keep it for ever.
	await advance(screen, 10_000)
	expect(panel(screen)).not.toContain('build bravo')
	expect(panel(screen)).toContain('serve charlie')
})

it('leaves no timer behind when the app closes', async () => {
	jobs = [job('b1', 'build alpha')]
	const screen = await mount()
	end('b1')
	await advance(screen, 1_000)
	expect(vi.getTimerCount()).toBeGreaterThan(0)
	await screen.unmount()
	mounted = null
	// The renderer's own timers are gone with it; the eviction clock is among them.
	await vi.advanceTimersByTimeAsync(BACKGROUND_EVICT_MS * 2)
	expect(vi.getTimerCount()).toBe(0)
})

it('moves the selection to a row that is still listed when the selected one is evicted', async () => {
	jobs = [job('b1', 'build alpha'), job('b2', 'build bravo')]
	const screen = await mount()
	end('b1')
	await advance(screen, 10_000)
	end('b2')
	await submit(screen, '/tasks')

	// Both ended: the panel selects the first row listed.
	await advance(screen, BACKGROUND_EVICT_MS - 10_000 + 1)
	expect(panel(screen)).not.toContain('build alpha')
	expect(panel(screen)).toContain('build bravo')
	screen.press('\r')
	await screen.waitForRender()
	expect(text(screen)).toContain('Shell details')
	expect(text(screen)).toContain('build bravo')
})

it('counts only running work in the footer, before and after an ended row leaves', async () => {
	jobs = [job('b1', 'build alpha'), job('b2', 'serve charlie')]
	const screen = await mount()
	expect(text(screen)).toContain('2 shells · ↓ to manage')
	end('b1')
	await advance(screen, 1_000)
	expect(text(screen)).toContain('1 shell · ↓ to manage')
	await advance(screen, BACKGROUND_EVICT_MS)
	expect(text(screen)).toContain('1 shell · ↓ to manage')
})

it('closes a turn with how many tasks still run in the background', async () => {
	jobs = [job('b1', 'build alpha'), job('b2', 'serve charlie')]
	const screen = await mount()
	end('b1')
	await submit(screen, 'carry on')
	await advance(screen, 100)
	expect(screen.scrollback().join('\n')).toContain('1 running in the background')
})

it('says in the away recap what finished while away and what still runs, after the row has left the list', async () => {
	jobs = [job('b1', 'build alpha'), job('b2', 'serve charlie')]
	const screen = await mount()
	for (const prompt of ['one', 'two', 'three']) {
		await submit(screen, prompt)
		await advance(screen, 100)
	}
	terminalFocus.set(false)
	await advance(screen, 3_000)
	end('b1')
	// Long enough for the row to leave the list and for the recap to be written.
	await advance(screen, 200_000)
	// The row wraps at the screen's width; read it as one line.
	const all = screen.scrollback().join(' ').replace(/\s+/gu, ' ')
	expect(all).toContain('Tidying the build scripts.')
	expect(all).toContain(
		'1 background task finished while you were away (build alpha); 1 still running.',
	)
})
