/**
 * A goal round waits for the session's running agents and jobs through the
 * rendered App. The clock is injected (Date.now is moved by hand), and no test
 * decides an outcome by how fast the machine is: each wait is on a rendered
 * frame or on a count of the looks the screen made.
 */

import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { render } from 'ink-testing-library'
import { afterEach, expect, it, vi } from 'vitest'

import {
	type GoalRoundAuthority,
	type Liveness,
	type Message,
	type SessionGoalStore,
	createAssistantMessage,
} from '@namzu/sdk'

import { recordTurn } from '../../__fixtures__/session-log.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type {
	TerminalNotification,
	TerminalNotificationResult,
} from '../../integrations/notifications/terminal.js'
import type { Preferences } from '../../integrations/providers/index.js'
import type { CliSessions } from '../../integrations/sessions/store.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import { RoundLog } from '../__fixtures__/round-log.js'
import type {
	AgentEvent,
	AgentSession,
	AgentSessionOptions,
	SendOptions,
	SessionScope,
} from '../agent.js'
import type { TuiContext } from '../types.js'

const PREFS: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}

interface BoundSession {
	readonly scope: SessionScope
	readonly goals: SessionGoalStore
}

type SendImplementation = (
	messages: readonly Message[],
	options: SendOptions | undefined,
	bound: BoundSession,
) => AsyncIterable<AgentEvent>

let scope: SessionScope | undefined
let sendImplementation: SendImplementation = async function* () {
	yield { kind: 'done', stopReason: 'end_turn' }
}
const roundLog = new RoundLog()
let running: readonly Liveness[] = []
let looks = 0
// The goal hold's clock and scheduler are handed to the App by hand: nothing here
// waits on wall time.
let clock = 0
const scheduled = new Set<() => void>()
const goalHold = {
	now: () => clock,
	every: (look: () => void) => {
		scheduled.add(look)
		return () => {
			scheduled.delete(look)
		}
	},
}
/** One pass of the fallback look, as the one-second interval would make it. */
function fireLook(): void {
	for (const look of [...scheduled]) look()
}
const workEndListeners = new Set<() => void>()
function emitWorkEnd(): void {
	for (const listener of [...workEndListeners]) listener()
}
const notificationRequests: TerminalNotification[] = []
// The turn-boundary check App awaits right before it hands a turn to the
// session. A test holds it to open the window a conversation switch lands in,
// or fails it to exercise the refusal.
let turnBoundary: (() => Promise<void>) | undefined

vi.mock('../../integrations/sessions/store.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/sessions/store.js')>()
	return {
		...actual,
		requireWritableConversation: async (
			...args: Parameters<typeof actual.requireWritableConversation>
		) => {
			await actual.requireWritableConversation(...args)
			if (args[2] === 'start conversation turn' && turnBoundary) {
				const hook = turnBoundary
				turnBoundary = undefined
				await hook()
			}
		},
	}
})

vi.mock('../../integrations/notifications/terminal.js', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('../../integrations/notifications/terminal.js')>()
	return {
		...actual,
		writeTerminalNotification: (notification: TerminalNotification): TerminalNotificationResult => {
			notificationRequests.push(notification)
			return { kind: 'request-sent' }
		},
	}
})

vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))
vi.mock('../../integrations/updates.js', () => ({
	checkUpdates: async () => [],
}))
vi.mock('../../user-commands/store.js', () => ({
	discoverUserCommands: () => [],
}))

vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({
			preferences: PREFS,
			needsRepickReason: null,
			credentialGap: null,
			detected: [],
		}),
		createAgentSession: async (
			_preferences: Preferences,
			_detected: readonly unknown[],
			options: AgentSessionOptions,
		): Promise<AgentSession> => {
			if (!options.scope || !options.sessionGoals) {
				throw new Error('fixture requires the App durable scope and goal store')
			}
			scope = options.scope
			const bound = { scope: options.scope, goals: options.sessionGoals }
			const conversations = options.conversationSessions as CliSessions | undefined
			// Each turn that settles with `done` is recorded, user prompt and answer.
			async function* recorded(
				messages: readonly Message[],
				sendOptions: SendOptions | undefined,
			): AsyncIterable<AgentEvent> {
				const sessionId = bound.scope.sessionId
				let text = ''
				roundLog.record(messages, sendOptions)
				for await (const event of sendImplementation(messages, sendOptions, bound)) {
					if (event.kind === 'delta') text += event.text
					if (event.kind === 'done' && conversations) {
						const user = messages.at(-1)
						if (user) {
							await recordTurn(conversations, sessionId, [user, createAssistantMessage(text)], {
								originKind: sendOptions?.goalRound ? 'goal-round' : 'prompt',
							})
						}
					}
					yield event
				}
			}
			return {
				hasProvider: true,
				sandbox: { unconfined: true, enforced: [], required: [] },
				compact: async () => null,
				providerSummary: 'goal-provider',
				modelSummary: 'goal-model',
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
					throw new Error('not used')
				},
				resumePaused: () => {
					throw new Error('resumePaused is not part of this test')
				},
				close: async () => {},
				onWorkEnd: (listener) => {
					workEndListeners.add(listener)
					return () => {
						workEndListeners.delete(listener)
					}
				},
				outstandingWork: () => {
					looks++
					return running
				},
				send: (messages, sendOptions) => recorded(messages, sendOptions),
			}
		},
	}
})

const { App } = await import('../App.js')
const { openSessions } = await import('../../integrations/sessions/store.js')

const job: Liveness = {
	kind: 'job',
	id: 'j1',
	label: 'sleep 3600',
	verdict: 'progressing',
	idleSeconds: 0,
	ageSeconds: 0,
}
const BOUND_MS = 10 * 60_000

const roots: string[] = []
const mounted: Array<{ unmount: () => void }> = []
const tick = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
	vi.restoreAllMocks()
	for (const harness of mounted.splice(0)) harness.unmount()
	for (const root of roots.splice(0)) removeTempDir(root)
	scope = undefined
	running = []
	looks = 0
	clock = 0
	scheduled.clear()
	workEndListeners.clear()
	turnBoundary = undefined
	notificationRequests.length = 0
	roundLog.clear()
	sendImplementation = async function* () {
		yield { kind: 'done', stopReason: 'end_turn' }
	}
})

function deferred(): {
	readonly promise: Promise<void>
	readonly resolve: () => void
} {
	let resolve!: () => void
	return {
		promise: new Promise<void>((done) => {
			resolve = done
		}),
		resolve,
	}
}

// `until`/`untilAsync` poll a rendered frame or a durable store read after a
// driven event rather than sleeping a fixed delay, but the poll itself still
// needs a ceiling to fail instead of hanging forever. 5s was tuned against an
// idle machine; under a CPU-starved full-suite run the same setTimeout/promise
// callbacks this loop depends on land late, so the ceiling can be reached
// before the render or disk write it is waiting on has actually failed — the
// assertion below then fires early on a system that would have passed given a
// few more seconds. 20s keeps that assertion, not vitest's own `testTimeout`,
// as the thing that fails a genuine hang; each `it` in this file raises its
// own timeout to 30s (see the trailing argument on every test below) so the
// package's global 15s default (packages/cli/vitest.config.ts) cannot cut a
// slow-but-correct run off first.
const UNTIL_TIMEOUT_MS = 20_000

async function until(check: () => boolean, why: string): Promise<void> {
	await vi.waitFor(() => expect(check(), why).toBe(true), UNTIL_TIMEOUT_MS)
}

async function untilAsync(check: () => Promise<boolean>, why: string): Promise<void> {
	await vi.waitFor(async () => expect(await check(), why).toBe(true), UNTIL_TIMEOUT_MS)
}

async function submit(
	harness: {
		stdin: { write: (value: string) => void }
		lastFrame: () => string | undefined
	},
	text: string,
): Promise<void> {
	// Durable scope/goal updates can precede the render that enables input.
	await until(
		() => harness.lastFrame()?.includes('❯ Type a message') === true,
		'the composer is not ready for input',
	)
	harness.stdin.write(text)
	// Ink can process Enter before the preceding text event under full-suite load.
	await until(
		() => harness.lastFrame()?.includes(`❯ ${text}`) === true,
		'the composer did not render the input before submit',
	)
	harness.stdin.write('\r')
	await tick(40)
}

async function mountedApp(prefix: string, tui?: TuiContext['tui']) {
	const root = await mkdtemp(join(tmpdir(), prefix))
	roots.push(root)
	const harness = render(
		<App
			ctx={
				{
					cwd: root,
					version: '0.0.0-test',
					...(tui ? { tui } : {}),
				} as TuiContext
			}
			goalHold={goalHold}
		/>,
	)
	mounted.push(harness)
	await until(() => scope?.sessionId !== undefined, 'the durable conversation never became ready')
	return { root, harness }
}

function currentSessionId(): SessionScope['sessionId'] {
	if (!scope) throw new Error('no conversation is mounted')
	return scope.sessionId
}

async function complete(bound: BoundSession, authority: GoalRoundAuthority): Promise<void> {
	await bound.goals.completeGoal(authority.sessionId, authority.tenantId, authority)
}

async function untilLooks(count: number): Promise<void> {
	await until(() => looks >= count, `the screen made fewer than ${count} looks at running work`)
}

async function untilWaiting(): Promise<void> {
	await until(() => scheduled.size > 0 && looks >= 1, 'the goal round is not held for running work')
}

function stillGoing(frame: string | undefined): number {
	return (frame ?? '').match(/The goal continues although 1 agent or job still runs/g)?.length ?? 0
}

const completing: SendImplementation = async function* (_messages, options, bound) {
	const authority = options?.goalRound
	if (!authority) throw new Error('automatic fixture received a human turn')
	await complete(bound, authority)
	yield { kind: 'done', stopReason: 'end_turn' }
}

it('H1 holds a goal round while a job runs and starts it when a look sees the job gone', async () => {
	running = [job]
	sendImplementation = completing
	const { harness } = await mountedApp('namzu-goal-hold-ends-')
	await submit(harness, '/goal wait for the job')
	await untilWaiting()
	fireLook()
	expect(roundLog.entries).toEqual([])
	running = []
	fireLook()
	await until(() => roundLog.entries.length === 1, 'the round did not start after the job ended')
	expect(roundLog.entries).toHaveLength(1)
	expect(stillGoing(harness.lastFrame())).toBe(0)
}, 30_000)

it('H2 starts the round at once when the session says a job ended, with no look', async () => {
	running = [job]
	sendImplementation = completing
	const { harness } = await mountedApp('namzu-goal-hold-event-')
	await submit(harness, '/goal wait for the job')
	await untilWaiting()
	expect(workEndListeners.size).toBe(1)
	expect(roundLog.entries).toEqual([])
	running = []
	emitWorkEnd()
	await until(() => roundLog.entries.length === 1, 'the end event did not release the round')
	expect(roundLog.entries).toHaveLength(1)
}, 30_000)

it('H3 starts the round once, with the line once, when the job outlasts the bound', async () => {
	running = [job]
	sendImplementation = completing
	const { harness } = await mountedApp('namzu-goal-hold-bound-')
	await submit(harness, '/goal wait for the job')
	await untilWaiting()
	clock = BOUND_MS - 1
	fireLook()
	expect(roundLog.entries).toEqual([])
	clock = BOUND_MS
	fireLook()
	await until(() => roundLog.entries.length === 1, 'the round did not start at the bound')
	await until(() => stillGoing(harness.lastFrame()) > 0, 'the line did not print')
	fireLook()
	expect(roundLog.entries).toHaveLength(1)
	expect(stillGoing(harness.lastFrame())).toBe(1)
}, 30_000)

it('H4 counts the bound from the first held round, not from when the work began', async () => {
	clock = 3 * BOUND_MS
	running = [job]
	const { harness } = await mountedApp('namzu-goal-hold-late-')
	await submit(harness, '/goal set after a long job')
	await untilWaiting()
	fireLook()
	expect(roundLog.entries).toEqual([])
	expect(stillGoing(harness.lastFrame())).toBe(0)
}, 30_000)

it('H5 holds the next goal round afresh after one was released by the bound', async () => {
	running = [job]
	// The goal is not completed: a second round wants to start after the first.
	sendImplementation = async function* () {
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const { harness } = await mountedApp('namzu-goal-hold-next-')
	await submit(harness, '/goal keep going')
	await untilWaiting()
	clock = BOUND_MS
	fireLook()
	await until(() => roundLog.entries.length >= 1, 'the first round did not start at the bound')
	// The next round is held again: it counts a new ten minutes from its own first look.
	const seen = looks
	await until(() => looks > seen && scheduled.size > 0, 'the second round was not held')
	const started = roundLog.entries.length
	clock = BOUND_MS + BOUND_MS - 1
	fireLook()
	expect(roundLog.entries).toHaveLength(started)
	clock = BOUND_MS + BOUND_MS + 1
	fireLook()
	await until(
		() => roundLog.entries.length === started + 1,
		'the second round did not start after its own ten minutes',
	)
}, 30_000)

it('H6 reads no running work and prints no line when no goal is set', async () => {
	running = [job]
	const { harness } = await mountedApp('namzu-goal-hold-none-')
	clock = 2 * BOUND_MS
	await submit(harness, 'hello')
	await until(() => roundLog.entries.length === 1, 'the human turn did not run')
	expect(looks).toBe(0)
	expect(stillGoing(harness.lastFrame())).toBe(0)
}, 30_000)
