/**
 * Manual compaction has to change the conversation the NEXT turn receives.
 *
 * A transcript notice is not compaction. The first implementation placed the
 * summary in a `system` row for the operator, then rebuilt provider history by
 * filtering the transcript to user/assistant rows. The screen said the old
 * turns had been summarized while the next request received neither those
 * turns nor their summary.
 *
 * This is driven through `<App>` because `compactNow` already returns the
 * right messages; the defect is reachability from that result to the next
 * `session.send` and to conversation persistence.
 */

import { type Message, type TurnId, createSystemMessage } from '@namzu/sdk'
import { render } from 'ink-testing-library'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import type { TuiContext } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

const PREFS: Preferences = { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } }
const SUMMARY_TEXT = 'SUMMARY_ONLY_FROM_COMPACTION'
const PERSISTED_SUMMARY_TEXT =
	'[COMPACTED CONTEXT] The following is a structured summary of the conversation so far.\n\nSUMMARY_LOADED_FROM_DISK'
const sent: Message[][] = []
const replacements: Message[][] = []
const recorded: Message[] = []
let mentionExpansion: { readonly sendText: string; readonly attached: readonly string[] } | null =
	null
let loadedConversation: Message[] = []
let recentConversations: Array<{
	id: string
	title: string
	updatedAt: string
	count: number
}> = []
let compactCalls = 0
let compactReturnsNull = false
let archiveShouldFail = false
let replaceShouldFail = false
let holdReplacement = false
let replaceEntered = 0
let replacementWait: Promise<void> = Promise.resolve()
let releaseReplacement: () => void = () => {}
let rejectReplacement: (reason?: unknown) => void = () => {}
let turnWait: Promise<void> | null = null
let releaseTurn: () => void = () => {}
let reportContextUsage = false
let replyRows = 0
let reportAutomaticCompaction = false
let automaticFailureWait: Promise<void> = Promise.resolve()
let releaseAutomaticFailure: () => void = () => {}

const ZERO_USAGE = {
	promptTokens: 0,
	completionTokens: 0,
	totalTokens: 0,
	cachedTokens: 0,
	cacheWriteTokens: 0,
}
let compactionUsage = ZERO_USAGE

function resetReplacementGate(): void {
	replacementWait = new Promise<void>((resolve, reject) => {
		releaseReplacement = resolve
		rejectReplacement = reject
	})
}

function holdTurn(): void {
	turnWait = new Promise<void>((resolve) => {
		releaseTurn = resolve
	})
}

function holdAutomaticFailure(): void {
	automaticFailureWait = new Promise<void>((resolve) => {
		releaseAutomaticFailure = resolve
	})
}

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: 't', index: { syncPending: false }, root: '/tmp/.namzu' }),
	startConversation: async () => 'conv',
	requireWritableConversation: async () => {},
	listRecent: async () => recentConversations,
	loadConversation: async () => loadedConversation,
}))
vi.mock('../../user-commands/store.js', () => ({ discoverUserCommands: () => [] }))
vi.mock('../mentions.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../mentions.js')>()
	return {
		...actual,
		expandFileMentions: (text: string, cwd: string) =>
			mentionExpansion ?? actual.expandFileMentions(text, cwd),
	}
})

vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({ preferences: PREFS, needsRepickReason: null, detected: [] }),
		createAgentSession: async (): Promise<AgentSession> => ({
			hasProvider: true,
			sandbox: { unconfined: true, enforced: [], required: [] },
			providerSummary: 'a-provider',
			modelSummary: 'a-model',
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
			resumeDurable: async () => {
				throw new Error('not used by the TUI')
			},
			resumePaused: () => {
				throw new Error('resumePaused is not part of this test')
			},
			close: async () => {},
			promptExemptTools: () => [],
			compact: async (messages) => {
				if (archiveShouldFail) throw new Error('ORIGINALS_COULD_NOT_BE_RETAINED')
				compactCalls += 1
				if (compactReturnsNull) return null
				// For a conversation in a log this call IS the durable replacement:
				// the kernel appends the `compaction` record before it returns, so
				// the gates below stand where the log write stands.
				replaceEntered += 1
				if (holdReplacement) await replacementWait
				if (replaceShouldFail) throw new Error('REPLACEMENT_DID_NOT_LAND')
				// The SDK pins host-triggered summaries because no turn-scoped
				// WorkingStateManager exists between turns to reproduce them.
				const summary = { ...createSystemMessage(SUMMARY_TEXT), retain: true }
				const compacted = [summary, ...messages.slice(-2)]
				replacements.push([...compacted])
				return {
					messages: compacted,
					shed: 1,
					summary,
					usage: compactionUsage,
				}
			},
			send: async function* (messages): AsyncIterable<AgentEvent> {
				sent.push([...messages])
				// What the kernel records as the turn's user message: the last one
				// it was handed, in the form the model receives.
				const user = messages.at(-1)
				if (user) recorded.push(user)
				if (reportAutomaticCompaction && sent.length === 2) {
					// Use the production SessionEvent -> AgentEvent mapper. The App-level
					// observer below therefore covers both hops that must remain intact:
					// SDK status snapshot mapping and StatusBar publication.
					yield actual.toAgentEvent(
						{
							type: 'compaction_completed',
							sessionId: '019a0000-0000-7000-8000-0000000000f2' as never,
							turnId: '4ac54cdc-8544-408d-9644-81a89368a5a0' as TurnId,
							iteration: 2,
							messagesBefore: 40,
							messagesAfter: 6,
							tokensBefore: 95_000,
							tokensAfter: 20_000,
							measuredBy: 'provider',
							contextWindowTokens: 100_000,
							windowSource: 'provider',
						},
						{} as never,
					) as AgentEvent
					yield actual.toAgentEvent(
						{
							type: 'token_usage_updated',
							sessionId: '019a0000-0000-7000-8000-0000000000f2' as never,
							turnId: '4ac54cdc-8544-408d-9644-81a89368a5a0' as TurnId,
							usage: { ...ZERO_USAGE, totalTokens: 9_500 },
							cost: { totalCost: 0.19, cacheDiscount: 0, unpricedTokens: 0 },
							contextTokens: 20_000,
							contextMeasuredBy: 'estimate',
							contextWindowTokens: 100_000,
							windowSource: 'provider',
						},
						{} as never,
					) as AgentEvent
					await automaticFailureWait
					yield {
						kind: 'error',
						message: 'NEXT_PROVIDER_FAILED',
					} as AgentEvent
					return
				}
				yield {
					kind: 'delta',
					text:
						replyRows > 0
							? Array.from({ length: replyRows }, (_, i) => `- reply row ${i + 1}`).join('\n')
							: `answer-${sent.length}`,
				} as AgentEvent
				if (reportContextUsage) {
					yield {
						kind: 'usage',
						totalTokens: 9_500,
						cost: { totalCost: 0.19, cacheDiscount: 0, unpricedTokens: 0 },
						contextTokens: 95_000,
						contextMeasuredBy: 'provider',
						contextWindowTokens: 100_000,
						windowSource: 'provider',
					} as AgentEvent
				}
				if (turnWait) await turnWait
				yield { kind: 'done', stopReason: 'end_turn' } as AgentEvent
			},
		}),
	}
})

const { App } = await import('../App.js')
const ctx: TuiContext = { cwd: '/w', version: '0.0.0-test' }
const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))
const mounted: { unmount: () => void }[] = []
const mountedScreens: Screen[] = []

beforeEach(() => {
	sent.length = 0
	replacements.length = 0
	recorded.length = 0
	mentionExpansion = null
	loadedConversation = []
	recentConversations = []
	compactCalls = 0
	compactReturnsNull = false
	archiveShouldFail = false
	replaceShouldFail = false
	holdReplacement = false
	replaceEntered = 0
	resetReplacementGate()
	turnWait = null
	releaseTurn = () => {}
	reportContextUsage = false
	replyRows = 0
	reportAutomaticCompaction = false
	automaticFailureWait = Promise.resolve()
	releaseAutomaticFailure = () => {}
	compactionUsage = ZERO_USAGE
})

afterEach(async () => {
	releaseReplacement()
	releaseTurn()
	releaseAutomaticFailure()
	for (const harness of mounted) harness.unmount()
	mounted.length = 0
	for (const screen of mountedScreens) await screen.unmount()
	mountedScreens.length = 0
	vi.restoreAllMocks()
})

async function frameShows(
	harness: { readonly frames: readonly string[] },
	text: string,
	// Generous on purpose: this waits on a rendered App and the suite shares a
	// loaded host, so the default one second can lapse with nothing broken (kept under
	// the 15 s test timeout so a failure names the missing text). A real
	// hang still ends at this bound.
	timeoutMs = 12_000,
): Promise<void> {
	await vi.waitFor(() => expect(harness.frames.join('\n')).toContain(text), timeoutMs)
}

async function submit(harness: { stdin: { write: (value: string) => void } }, text: string) {
	harness.stdin.write(text)
	await tick()
	harness.stdin.write('\r')
}

async function waitUntil(predicate: () => boolean, timeoutMs?: number): Promise<void> {
	await vi.waitFor(() => expect(predicate()).toBe(true), timeoutMs)
}

async function waitForScreen(
	screen: Screen,
	predicate: () => boolean,
	attempts = 120,
): Promise<void> {
	for (let i = 0; i < attempts && !predicate(); i++) await screen.waitForRender()
	expect(predicate()).toBe(true)
}

async function submitToScreen(screen: Screen, text: string): Promise<void> {
	screen.press(text)
	await screen.waitForRender()
	screen.press('\r')
	await screen.waitForRender()
}

function visibleScreen(screen: Screen): string {
	return screen.viewport().join('\n')
}

function fullScreen(screen: Screen): string {
	return screen.scrollback().join('\n')
}

it('puts the compacted summary in the next model request and the durable conversation', async () => {
	holdReplacement = true
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness, 'a-model')

	await submit(harness, 'first question')
	await frameShows(harness, 'answer-1')
	await submit(harness, '/compact')
	await waitUntil(() => replaceEntered === 1)
	await submit(harness, 'input while the compaction snapshot is owned')
	releaseReplacement()
	await frameShows(harness, 'Compacted')
	// A turn started while the snapshot was owned would already have been sent.
	expect(sent, 'input started a turn while compaction owned the history snapshot').toHaveLength(1)

	expect(replacements, 'the durable conversation was not compacted').toHaveLength(1)
	expect(replacements[0]?.some((message) => message.content === SUMMARY_TEXT)).toBe(true)
	expect(replacements[0]?.find((message) => message.content === SUMMARY_TEXT)?.retain).toBe(true)

	await submit(harness, 'question after compaction')
	await frameShows(harness, 'answer-2')

	// Exactly two requests: input typed during the compaction was neither run
	// nor queued behind it.
	expect(sent, 'the second turn never ran, or a stray one did').toHaveLength(2)
	expect(
		sent[1]?.at(-1)?.content,
		'the second request was not the question asked after the compaction',
	).toBe('question after compaction')
	expect(
		sent[1]?.some((message) => message.role === 'system' && message.content === SUMMARY_TEXT),
		'the compaction summary never reached the next model request',
	).toBe(true)
})

it('restores a persisted compaction summary as model history', async () => {
	loadedConversation = [
		createSystemMessage(PERSISTED_SUMMARY_TEXT),
		{ role: 'user', content: 'recent question', timestamp: 1 },
		{ role: 'assistant', content: 'recent answer', timestamp: 2 },
	]
	recentConversations = [
		{
			id: 'conv-compacted',
			title: 'A compacted conversation',
			updatedAt: new Date().toISOString(),
			count: loadedConversation.length,
		},
	]
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness, 'a-model')

	await submit(harness, '/resume')
	await frameShows(harness, 'Resume a conversation')
	harness.stdin.write('\r')
	await frameShows(harness, 'Resumed: A compacted conversation')
	expect(harness.frames.join('\n')).toContain('● Resumed: A compacted conversation')
	await frameShows(harness, 'Conversation compacted')

	await submit(harness, 'question after resume')
	await frameShows(harness, 'answer-1')

	expect(sent).toHaveLength(1)
	expect(
		sent[0]?.some(
			(message) => message.role === 'system' && message.content === PERSISTED_SUMMARY_TEXT,
		),
		'the summary loaded from disk was discarded before the next model request',
	).toBe(true)
})

it('publishes the summary only after durable compaction settles without footer telemetry', async () => {
	reportContextUsage = true
	holdReplacement = true
	compactionUsage = {
		promptTokens: 1_200,
		completionTokens: 34,
		totalTokens: 1_234,
		cachedTokens: 0,
		cacheWriteTokens: 0,
	}
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 180, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'question before durable compaction')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	expect(visibleScreen(screen)).not.toContain('95%')

	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () => replaceEntered === 1)
	expect(visibleScreen(screen)).not.toContain('95%')
	expect(fullScreen(screen)).toContain('question before durable compaction')
	expect(fullScreen(screen)).toContain('answer-1')
	expect(fullScreen(screen)).not.toContain('Compacted · 1 message summarized')

	releaseReplacement()
	await waitForScreen(screen, () => fullScreen(screen).includes('Compacted · 1 message summarized'))
	expect(fullScreen(screen)).not.toContain('Verifier')
	expect(visibleScreen(screen)).not.toContain('95%')
})

it('says Compacting conversation… while it runs, then keeps the summary behind ctrl+o', async () => {
	holdReplacement = true
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 120, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'a question to summarise')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () => replaceEntered === 1)
	expect(visibleScreen(screen)).toContain('Compacting conversation…')

	releaseReplacement()
	await waitForScreen(screen, () => fullScreen(screen).includes('Compacted · 1 message summarized'))
	expect(visibleScreen(screen)).not.toContain('Compacting conversation…')
	expect(fullScreen(screen)).toContain('(ctrl+o to see full summary)')
	// The summary is not dumped under the row.
	expect(fullScreen(screen)).not.toContain(SUMMARY_TEXT)
	// And the answer kept after the pass is never left without its question.
	expect(fullScreen(screen)).toContain('a question to summarise')

	screen.press('\x0f')
	await waitForScreen(screen, () => fullScreen(screen).includes(SUMMARY_TEXT))
})

it('keeps footer telemetry quiet while a durable replacement is pending or rejected', async () => {
	reportContextUsage = true
	holdReplacement = true
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 180, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'question before rejected compaction')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () => replaceEntered === 1)
	expect(visibleScreen(screen)).not.toContain('95%')
	expect(fullScreen(screen)).not.toContain('Compacted · 1 message summarized')

	rejectReplacement(new Error('REPLACEMENT_DID_NOT_LAND'))
	await waitForScreen(screen, () => fullScreen(screen).includes('summarise the conversation'))
	expect(visibleScreen(screen)).not.toContain('95%')
	expect(fullScreen(screen)).toContain('question before rejected compaction')
	expect(fullScreen(screen)).not.toContain('Compacted · 1 message summarized')
})

it('keeps footer telemetry quiet when compaction has nothing to replace', async () => {
	reportContextUsage = true
	compactReturnsNull = true
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 180, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'short conversation')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () => fullScreen(screen).includes('Nothing to compact yet'))

	expect(visibleScreen(screen)).not.toContain('95%')
	expect(replaceEntered).toBe(0)
	expect(fullScreen(screen)).not.toContain('Compacted · 1 message summarized')
})

it('shows automatic compaction before the next provider settles without footer telemetry', async () => {
	reportContextUsage = true
	reportAutomaticCompaction = true
	holdAutomaticFailure()
	const screen = await renderToScreen(<App ctx={ctx} />, {
		cols: 180,
		rows: 40,
	})
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'fill the context')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, 'continue after automatic compaction')
	await waitForScreen(screen, () => fullScreen(screen).includes('Conversation compacted'))

	expect(fullScreen(screen)).not.toContain('NEXT_PROVIDER_FAILED')
	expect(visibleScreen(screen)).not.toContain('95%')
	expect(visibleScreen(screen)).not.toContain('~20%')

	releaseAutomaticFailure()
	await waitForScreen(screen, () => fullScreen(screen).includes('NEXT_PROVIDER_FAILED'))
	expect(visibleScreen(screen)).not.toContain('~20%')
})

// A frame is visible before the composer's keyboard listener is attached again
// (React runs that effect after the commit that painted it), so a key written
// at that instant is dropped. `waitForRender` settles the renderer's own work, so
// the tests below type only once it has: nothing here counts frames or turns.
it('keeps the original conversation on screen and in the next turn when retention fails', async () => {
	archiveShouldFail = true
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 180, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))
	await submitToScreen(screen, 'ORIGINAL_USER_FACT')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () =>
		fullScreen(screen).includes('Couldn’t summarise the conversation.'),
	)
	expect(replacements).toHaveLength(0)
	await submitToScreen(screen, 'Continue')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-2'))
	expect(sent[1]?.some((message) => message.content === 'ORIGINAL_USER_FACT')).toBe(true)
	expect(sent[1]?.some((message) => message.content === SUMMARY_TEXT)).toBe(false)
})

it('keeps the live history unchanged when its durable replacement fails', async () => {
	replaceShouldFail = true
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 180, rows: 40 })
	mountedScreens.push(screen)
	await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))

	await submitToScreen(screen, 'question before failed compaction')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
	await submitToScreen(screen, '/compact')
	await waitForScreen(screen, () =>
		fullScreen(screen).includes('Couldn’t summarise the conversation.'),
	)

	await submitToScreen(screen, 'question after failed compaction')
	await waitForScreen(screen, () => fullScreen(screen).includes('answer-2'))
	expect(
		sent[1]?.some((message) => message.content === SUMMARY_TEXT),
		'the live history changed even though its durable replacement did not land',
	).toBe(false)
})

it('persists and reuses the model-visible form of a file mention', async () => {
	const expanded =
		'inspect @note.txt\n\n<file path="note.txt">\nBODY_ONLY_IN_MODEL_HISTORY\n</file>'
	mentionExpansion = { sendText: expanded, attached: ['note.txt'] }
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness, 'a-model')

	await submit(harness, 'inspect @note.txt')
	await frameShows(harness, 'answer-1')
	mentionExpansion = null
	await submit(harness, 'follow-up')
	await frameShows(harness, 'answer-2')

	expect(recorded[0]?.content, 'the turn recorded only the readable transcript token').toBe(
		expanded,
	)
	expect(sent[1]?.[0]?.content, 'the next request rebuilt the user turn from the transcript').toBe(
		expanded,
	)
})

it('holds a compaction typed mid-reply until the reply has ended', async () => {
	holdTurn()
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness, 'a-model')

	await submit(harness, 'a running question')
	await waitUntil(() => sent.length === 1)
	await submit(harness, '/compact')
	await frameShows(harness, '/compact · Queued, runs after this reply')
	expect(compactCalls, 'the running conversation was summarized from an incomplete snapshot').toBe(
		0,
	)
})

it("shows /context at once while a reply runs, saying the numbers are the last finished reply's", async () => {
	holdTurn()
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await frameShows(harness, 'a-model')

	await submit(harness, 'a running question')
	await waitUntil(() => sent.length === 1)
	await submit(harness, '/context')
	await frameShows(harness, 'Numbers are as of the last finished reply')
	expect(harness.lastFrame()).not.toContain('/context · Queued')
})

describe('what a command that replaces the conversation does to the terminal', () => {
	const ESC = '\u001b'
	const count = (haystack: string[], needle: string) =>
		haystack.filter((row) => row.includes(needle)).length
	const before = Array.from({ length: 60 }, (_, i) => `earlier line ${i + 1}`)
	const mountPainted = async () => {
		const screen = await renderToScreen(<App ctx={ctx} paintsLiveRegion />, {
			cols: 120,
			rows: 40,
			paint: true,
			before,
		})
		mountedScreens.push(screen)
		await waitForScreen(screen, () => fullScreen(screen).includes('a-model'))
		return screen
	}
	/** The lines printed before launch: all there, once each, in order. */
	const expectEarlierLinesIntact = (screen: Screen) => {
		const rows = screen.scrollback().filter((row) => row.startsWith('earlier line '))
		expect(rows).toEqual(before)
	}

	it('/compact keeps every printed row once, erases nothing, and says the rows above are summarized', async () => {
		const screen = await mountPainted()
		await submitToScreen(screen, 'question one')
		await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))
		await submitToScreen(screen, 'question two')
		await waitForScreen(screen, () => fullScreen(screen).includes('answer-2'))

		await submitToScreen(screen, '/compact')
		await waitForScreen(screen, () => fullScreen(screen).includes('Compacted · 1 message'))

		const bytes = screen.writes().join('')
		expect(bytes).not.toContain(`${ESC}[3J`)
		expect(bytes).not.toContain(`${ESC}[2J`)
		expectEarlierLinesIntact(screen)
		const rows = screen.scrollback()
		for (const printed of ['question one', 'answer-1', 'question two', 'answer-2', '› /compact']) {
			expect(count(rows, printed), `${printed} printed once`).toBe(1)
		}
		expect(count(rows, 'The messages above are summarized for the model')).toBe(1)
		// The row comes after the rows it speaks of.
		expect(rows.findIndex((row) => row.includes('answer-2'))).toBeLessThan(
			rows.findIndex((row) => row.includes('Compacted · 1 message')),
		)
	})

	it('/clear clears the screen but never the terminal scrollback', async () => {
		const screen = await mountPainted()
		await submitToScreen(screen, 'question one')
		await waitForScreen(screen, () => fullScreen(screen).includes('answer-1'))

		await submitToScreen(screen, '/clear')
		await waitForScreen(screen, () => fullScreen(screen).includes('Started a fresh conversation'))

		expect(screen.writes().join('')).not.toContain(`${ESC}[3J`)
		expectEarlierLinesIntact(screen)
		expect(visibleScreen(screen)).not.toContain('question one')
	})

	it.each(['/clear', '\x0c'])(
		'%j keeps every row the live region still held: in the scrollback once, in order, and the screen below is clean',
		async (clear) => {
			replyRows = 8
			const screen = await mountPainted()
			await submitToScreen(screen, 'question one')
			await waitForScreen(screen, () => fullScreen(screen).includes('reply row 8'))
			const rowsOf = () => screen.scrollback().filter((row) => /reply row \d+/.test(row))
			expect(rowsOf()).toHaveLength(8)

			if (clear === '/clear') await submitToScreen(screen, clear)
			else {
				screen.press(clear)
				await screen.waitForRender()
			}
			await waitForScreen(screen, () => !visibleScreen(screen).includes('reply row'))
			await screen.waitForRender()

			const rows = screen.scrollback()
			for (let n = 1; n <= 8; n++) {
				expect(count(rows, `reply row ${n}`), `reply row ${n} survives once`).toBe(1)
			}
			expect(rows.findIndex((row) => row.includes('reply row 1'))).toBeLessThan(
				rows.findIndex((row) => row.includes('reply row 8')),
			)
			expect(count(rows, 'question one')).toBe(1)
			// What was on the screen below the rows is not left behind as rows of its own.
			expect(visibleScreen(screen)).not.toContain('reply row')
			expect(screen.writes().join('')).not.toContain(`${ESC}[3J`)
			expectEarlierLinesIntact(screen)
		},
	)
})
