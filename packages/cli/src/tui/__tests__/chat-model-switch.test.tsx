/** A model-control tool request changes the next turn only after host settlement. */
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Message, createAssistantMessage, createToolMessage } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	type DetectedProvider,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import { preferencesPath, writePreferences } from '../../integrations/providers/preferences.js'
import { fakeAgentSession } from '../__fixtures__/agent-session.js'
import type {
	AgentEvent,
	AgentSession,
	AgentSessionOptions,
	ModelListing,
	SendOptions,
} from '../agent.js'
import type { ModelSwitchOutcome } from '../model-switch.js'
import { lowerRuleRow } from './support/composer-rules.js'
import { type Screen, renderToScreen } from './support/screen.js'

const OLD = 'gpt-5.6-sol'
const NEXT = 'gpt-5.6-luna'
const SESSION_ID = '535454a0-3284-474e-80c6-c0c73b5d8eb5'
const original: Preferences = {
	version: 3,
	providers: [
		{ id: 'codex', model: OLD },
		{ id: 'openai', model: 'fallback-pin' },
	],
	subagents: { active: [] },
	allowCapabilityMismatch: true,
}
const detected: readonly DetectedProvider[] = [
	{
		entry: PROVIDER_REGISTRY.codex,
		source: { kind: 'codex-file', path: '/fixture/auth.json' },
		apiKey: 'fixture-token',
		codex: { accountId: 'fixture-account', origin: 'codex-file' },
		alternatives: [],
	},
]
const constructed: Array<{ prefs: Preferences; options: AgentSessionOptions }> = []
const sent: Array<{ model: string; messages: readonly Message[]; options?: SendOptions }> = []
const outcomes: ModelSwitchOutcome[] = []
const closeOld = vi.fn(async () => {})
const closeCandidate = vi.fn(async () => {})
const screens: Screen[] = []
let home: string
let sendOld: AgentSession['send']
let oldOverrides: Partial<AgentSession>
let firstSession: AgentSession | undefined
let activate: (model: string) => Promise<AgentSession>
let describe: () => Promise<ModelListing>

function deferred<T>() {
	let resolve: (value: T) => void = () => {}
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}
function makeSession(model: string, close = closeCandidate): AgentSession {
	return fakeAgentSession({
		providerSummary: 'Codex',
		modelSummary: model,
		reasoningEffortLevels: ['low', 'high'],
		close,
		send: async function* (messages, options) {
			sent.push({ model, messages, options })
			if (model === OLD) yield* sendOld(messages, options)
			else yield { kind: 'done', stopReason: 'end_turn' }
		},
		...(model === OLD ? oldOverrides : {}),
	})
}
vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../user-commands/store.js', () => ({ discoverUserCommands: () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: '29b3a0cc-469e-4536-8e4d-ac3301a586a6' }),
	startConversation: async () => SESSION_ID,
	requireWritableConversation: async () => {},
	listRecent: async () => [],
	loadConversation: async () => [],
}))
vi.mock('../../integrations/providers/index.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../integrations/providers/index.js')>()
	return {
		...actual,
		writePreferences: (prefs: Preferences) => actual.writePreferences(prefs, home),
	}
})
vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({ preferences: original, detected, needsRepickReason: null }),
		describeProviderModels: async () => describe(),
		createAgentSession: async (
			prefs: Preferences,
			_detected: readonly DetectedProvider[],
			options: AgentSessionOptions,
		) => {
			constructed.push({ prefs, options })
			return constructed.length === 1
				? (firstSession ?? makeSession(OLD, closeOld))
				: activate(prefs.providers[0]?.model ?? '')
		},
	}
})
const { App } = await import('../App.js')
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-chat-switch-'))
	writePreferences(original, home)
	constructed.length = 0
	sent.length = 0
	outcomes.length = 0
	closeOld.mockClear()
	closeCandidate.mockClear()
	oldOverrides = {}
	firstSession = undefined
	activate = async (model) => makeSession(model)
	describe = async () => ({
		kind: 'ok',
		models: [OLD, NEXT, 'gpt-5.6-terra'].map((id) => ({ id, name: id })),
	})
	sendOld = async function* (_messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		outcomes.push(await options.onModelSwitch({ model: NEXT }))
		yield { kind: 'delta', text: 'The switch is pending.' }
		yield { kind: 'done', stopReason: 'end_turn' }
	}
})
afterEach(async () => {
	for (const screen of screens.splice(0)) await screen.unmount()
	removeTempDir(home)
})
async function until(screen: Screen, predicate: () => boolean, message: string) {
	await vi.waitFor(async () => {
		await screen.waitForRender()
		expect(predicate(), `${message}\n${screen.viewport().join('\n')}`).toBe(true)
	})
}
async function press(screen: Screen, input: string) {
	screen.press(input)
	await screen.waitForRender()
}
async function submit(screen: Screen, text: string) {
	await press(screen, text)
	await press(screen, '\r')
}
async function open() {
	const screen = await renderToScreen(
		<App ctx={{ cwd: '/workspace/namzu', version: '0.0.0-test' }} />,
		{ cols: 100, rows: 30 },
	)
	screens.push(screen)
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Type a message'),
		'App not ready',
	)
	return screen
}

// The turn is durable when it settles: the kernel records its messages in the
// session log as the turn runs, so settlement is the one boundary to wait for.
it('switches the queued next turn after settlement, preserving history and saved preferences', async () => {
	const turn = deferred<void>()
	let projected: readonly Message[] = []
	sendOld = async function* (messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		const toolLifetime = new AbortController()
		outcomes.push(await options.onModelSwitch({ model: NEXT }, toolLifetime.signal))
		toolLifetime.abort(new Error('tool completed'))
		projected = [
			...messages,
			createAssistantMessage(null, [
				{
					id: 'switch-1',
					type: 'function',
					function: { name: 'switch_model', arguments: JSON.stringify({ model: NEXT }) },
				},
			]),
			createToolMessage(JSON.stringify(outcomes[0]), 'switch-1'),
			createAssistantMessage('The switch is pending.'),
		]
		options.onConversationMessages?.(projected)
		await turn.promise
		yield { kind: 'delta', text: 'The switch is pending.' }
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	const before = readFileSync(preferencesPath(home), 'utf8')
	await submit(screen, '/effort high')
	await submit(screen, 'switch to gpt-5.6-luna')
	await until(screen, () => outcomes.length === 1, 'Request was not reserved')
	expect(outcomes[0]).toEqual({ kind: 'pending', selection: { id: 'codex', model: NEXT } })
	expect(constructed).toHaveLength(1)
	await submit(screen, 'continue with the same context')
	expect(sent, 'the queued prompt ran before the turn settled').toHaveLength(1)
	turn.resolve()
	await until(screen, () => sent.length === 2, 'Queued prompt did not use replacement')
	expect(sent.map((request) => request.model)).toEqual([OLD, NEXT])
	expect(sent[1]?.messages.slice(0, projected.length)).toEqual(projected)
	expect(sent[0]?.options?.effort).toBe('high')
	expect(sent[1]?.options?.effort).toBeUndefined()
	expect(constructed[1]?.options.scope?.sessionId).toBe(SESSION_ID)
	expect(constructed[1]?.options.scope).toBe(constructed[0]?.options.scope)
	expect(constructed[1]?.prefs).toEqual({
		...original,
		providers: [{ id: 'codex', model: NEXT }, original.providers[1]],
	})
	expect(constructed.every(({ options }) => options.allowModelSwitch)).toBe(true)
	expect(readFileSync(preferencesPath(home), 'utf8')).toBe(before)
	expect(closeOld).toHaveBeenCalledTimes(1)
})

it('keeps the old session usable when replacement construction fails', async () => {
	activate = async () => {
		throw new Error('Candidate unavailable')
	}
	const screen = await open()
	await submit(screen, 'switch to gpt-5.6-luna')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Could not switch the model. Run with --debug'),
		'Refusal missing',
	)
	expect(closeOld).not.toHaveBeenCalled()
	sendOld = async function* (): AsyncIterable<AgentEvent> {
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	await submit(screen, 'continue on the original model')
	await until(screen, () => sent.length === 2, 'Old session stopped working')
	expect(sent.map((request) => request.model)).toEqual([OLD, OLD])
})

it('cancels an in-flight replacement and closes its late candidate without publishing it', async () => {
	const candidate = deferred<AgentSession>()
	activate = () => candidate.promise
	const screen = await open()
	await submit(screen, 'switch to gpt-5.6-luna')
	await until(screen, () => constructed.length === 2, 'Candidate did not start')
	await press(screen, '\x1b')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Interrupted'),
		'Pending switch was not interrupted',
	)
	candidate.resolve(makeSession(NEXT))
	await until(screen, () => closeCandidate.mock.calls.length === 1, 'Late candidate was not closed')
	expect(closeOld).not.toHaveBeenCalled()
	expect(screen.viewport().join('\n')).not.toContain(`Set model to ${NEXT} for this conversation`)
})

it('settles a reserved switch on the conversation it was asked in before a waiting /new opens the next one', async () => {
	const turn = deferred<void>()
	sendOld = async function* (_messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		outcomes.push(await options.onModelSwitch({ model: NEXT }))
		await turn.promise
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	await submit(screen, 'switch to gpt-5.6-luna')
	await until(screen, () => outcomes.length === 1, 'Switch not reserved')
	await submit(screen, '/new')
	// Typed over the reply, /new waits: the conversation is not left, and the
	// reservation is neither dropped nor applied to a conversation that is not
	// there yet.
	await until(
		screen,
		() => screen.viewport().join('\n').includes('/new · Queued, runs after this reply'),
		'The command was not shown as waiting',
	)
	expect(screen.viewport().join('\n')).not.toContain('Started a fresh conversation')
	expect(constructed).toHaveLength(1)
	expect(closeOld).not.toHaveBeenCalled()

	turn.resolve()
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Started a fresh conversation'),
		'New conversation not selected',
	)
	// The switch landed once, on the session that asked for it, before /new ran;
	// the new conversation carries the chosen model and nothing is reserved twice.
	expect(constructed).toHaveLength(2)
	expect(closeOld).toHaveBeenCalledTimes(1)
	await submit(screen, 'first words of the new conversation')
	await until(screen, () => sent.length === 2, 'The new conversation did not accept a turn')
	expect(sent.map((request) => request.model)).toEqual([OLD, NEXT])
	expect(JSON.stringify(sent[1]?.messages)).not.toContain('switch to gpt-5.6-luna')
	expect(constructed).toHaveLength(2)
})

it.each(['child', 'job'] as const)(
	'refuses to replace a session that still owns an active %s',
	async (kind) => {
		if (kind === 'child')
			oldOverrides = {
				subagents: {
					getSnapshot: () => [
						{
							viewId: 'child',
							agentId: 'worker',
							description: 'Read a file',
							prompt: 'Read a file',
							batchId: 'batch',
							workflowId: 'workflow',
							workflowGroupId: 'workflow',
							phaseId: 'phase',
							workflow: 'Review',
							phase: 'Inspect',
							phaseSequence: 0,
							status: 'working',
							startedAt: Date.now(),
							transcript: [],
						},
					],
					subscribe: () => () => {},
					reset: () => {},
				},
			}
		else
			oldOverrides = {
				jobs: () => [
					{
						id: 'job',
						owner: 'session',
						command: 'build',
						status: 'running',
						startedAt: Date.now(),
					},
				],
			}
		const screen = await open()
		await submit(screen, 'switch to gpt-5.6-luna')
		await until(
			screen,
			() =>
				screen
					.viewport()
					.join('\n')
					.includes(
						kind === 'child'
							? 'Delegated agents are still active'
							: 'Background tasks are still running',
					),
			'Active work was not protected',
		)
		expect(constructed).toHaveLength(1)
		expect(closeOld).not.toHaveBeenCalled()
	},
)

it('rejects an unknown model without constructing or changing a session', async () => {
	sendOld = async function* (_messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		outcomes.push(await options.onModelSwitch({ model: 'missing-model' }))
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	await submit(screen, 'switch to missing-model')
	await until(screen, () => outcomes.length === 1, 'No rejection')
	expect(outcomes[0]?.kind).toBe('rejected')
	expect(constructed).toHaveLength(1)
})

it('lets the later request win even if an older model lookup finishes last', async () => {
	const first = deferred<ModelListing>()
	let lookups = 0
	describe = async () =>
		++lookups === 1
			? first.promise
			: { kind: 'ok', models: [{ id: 'gpt-5.6-terra', name: 'Terra' }] }
	sendOld = async function* (_messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		const older = options.onModelSwitch({ model: NEXT })
		await Promise.resolve()
		outcomes.push(await options.onModelSwitch({ model: 'gpt-5.6-terra' }))
		first.resolve({ kind: 'ok', models: [{ id: NEXT, name: 'Luna' }] })
		outcomes.push(await older)
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	await submit(screen, 'switch the model')
	await until(screen, () => constructed.length === 2, 'Latest request did not publish')
	expect(constructed[1]?.prefs.providers[0]?.model).toBe('gpt-5.6-terra')
	expect(outcomes.map((outcome) => outcome.kind)).toEqual(['pending', 'rejected'])
})

it('reuses an accepted request instead of resolving and reserving the same switch again', async () => {
	let lookups = 0
	describe = async () => {
		lookups += 1
		return { kind: 'ok', models: [{ id: NEXT, name: NEXT }] }
	}
	sendOld = async function* (_messages, options) {
		if (!options?.onModelSwitch) throw new Error('Model-switch callback missing')
		outcomes.push(await options.onModelSwitch({ model: NEXT, provider: 'codex' }))
		outcomes.push(await options.onModelSwitch({ model: NEXT }))
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	await submit(screen, 'switch to gpt-5.6-luna')
	await until(screen, () => constructed.length === 2, 'Switch did not publish')
	expect(outcomes).toHaveLength(2)
	expect(outcomes[0]).toEqual(outcomes[1])
	expect(lookups).toBe(1)
	expect(closeOld).toHaveBeenCalledTimes(1)
})

it('previews and applies a standalone Turkish model intent without a model turn', async () => {
	describe = async () => ({ kind: 'ok', models: [{ id: 'claude-opus-5', name: 'Opus 5' }] })
	const screen = await open()
	const saved = readFileSync(preferencesPath(home), 'utf8')
	await press(screen, 'modeli opus-5 yapar mısın')
	expect(screen.viewport().join('\n')).toContain('Model: opus-5 · requested')
	await press(screen, '\r')
	await until(screen, () => constructed.length === 2, 'Host did not select model')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set model to claude-opus-5 for this conversation'),
		'Host did not confirm model',
	)
	expect(sent).toHaveLength(0)
	expect(constructed[1]?.prefs.providers[0]?.model).toBe('claude-opus-5')
	expect(readFileSync(preferencesPath(home), 'utf8')).toBe(saved)
})

it('keeps ambiguous host requests out of the model and leaves the active selection intact', async () => {
	describe = async () => ({
		kind: 'ok',
		models: [
			{ id: 'claude-opus-5', name: 'One' },
			{ id: 'other-opus-5', name: 'Two' },
		],
	})
	const screen = await open()
	await submit(screen, '/model opus-5')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('matches more than one model'),
		'Ambiguity notice missing',
	)
	expect(constructed).toHaveLength(1)
	expect(sent).toHaveLength(0)
	expect(closeOld).not.toHaveBeenCalled()
})

it('keeps the old session when standalone host selection activation fails', async () => {
	activate = async () => {
		throw new Error('activation fixture refusal')
	}
	const screen = await open()
	await submit(screen, `/model ${NEXT}`)
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Could not switch the model.'),
		'Failure notice missing',
	)
	expect(sent).toHaveLength(0)
	expect(closeOld).not.toHaveBeenCalled()
})

it('sends mixed work requests through the ordinary model path', async () => {
	sendOld = async function* () {
		yield { kind: 'done', stopReason: 'end_turn' }
	}
	const screen = await open()
	await submit(screen, 'modeli opus-5 yapar mısın ve testleri çalıştır')
	await until(screen, () => sent.length === 1, 'Mixed work was not sent')
	expect(constructed).toHaveLength(1)
})

it('cancels a host intent lookup before a late catalogue can change the model', async () => {
	const listing = deferred<ModelListing>()
	describe = () => listing.promise
	const screen = await open()
	await submit(screen, `/model ${NEXT}`)
	await until(
		screen,
		() => screen.viewport().join('\n').includes('in the model lists'),
		'Lookup not admitted',
	)
	await press(screen, '\x1b')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Interrupted'),
		'Host selection was not cancelled',
	)
	listing.resolve({ kind: 'ok', models: [{ id: NEXT, name: NEXT }] })
	await screen.waitForRender()
	expect(constructed).toHaveLength(1)
	expect(sent).toHaveLength(0)
	expect(closeOld).not.toHaveBeenCalled()
})

it('holds prompts submitted during host selection and sends them once on the selected model', async () => {
	const listing = deferred<ModelListing>()
	describe = () => listing.promise
	const screen = await open()
	await submit(screen, `/model ${NEXT}`)
	await until(
		screen,
		() => screen.viewport().join('\n').includes('in the model lists'),
		'Lookup not admitted',
	)
	await submit(screen, 'Continue the independent task')
	expect(sent).toHaveLength(0)
	listing.resolve({ kind: 'ok', models: [{ id: NEXT, name: NEXT }] })
	await until(screen, () => sent.length === 1, 'Queued prompt was not released')
	expect(sent[0]?.model).toBe(NEXT)
	expect(sent[0]?.messages).toContainEqual(
		expect.objectContaining({ role: 'user', content: 'Continue the independent task' }),
	)
})

it('previews supported effort as requested and unsupported effort as unavailable without inference', async () => {
	const screen = await open()
	await press(screen, '/effort high')
	expect(screen.viewport().join('\n')).toContain('Effort: high · requested')
	await press(screen, '\r')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set effort level to high (this conversation)'),
		'Effort command did not execute',
	)
	expect(sent).toHaveLength(0)
	await press(screen, '/effort megamode')
	expect(screen.viewport().join('\n')).toContain('Effort: megamode · unavailable for this model')
})

it('turning hypermode on leaves the effort alone and says so', async () => {
	const screen = await open()
	await submit(screen, '/effort low')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set effort level to low (this conversation)'),
		'/effort low',
	)
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'Hypermode did not turn on',
	)
	const text = screen.viewport().join('\n').replace(/\s+/g, ' ')
	expect(text).toContain('workflows on every substantial task. Effort stays low.')
	const viewport = screen.viewport()
	const frameTop = viewport.find((row) => /^\s*─+ hypermode ─\s*$/u.test(row)) ?? ''
	const frameBottom = lowerRuleRow(viewport)
	expect(frameTop).toContain('hypermode')
	expect(frameBottom).toBeGreaterThanOrEqual(0)
	// The composer's rule names the mode; the footer shows the effort and does not repeat it.
	// Owner decision 2026-12-01 (#1225): hypermode is named once, on the message box rule; the footer never repeats it. Do not change without the owner.
	expect(viewport[frameBottom + 1]).toContain('effort low')
	expect(viewport[frameBottom + 1]).not.toContain('hypermode')
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBe('low')
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('turning hypermode off leaves the effort alone and says workflows are on request', async () => {
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'on',
	)
	await submit(screen, '/effort high')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set effort level to high (this conversation)'),
		'high',
	)
	await submit(screen, '/hypermode off')
	await until(
		screen,
		() =>
			screen
				.viewport()
				.join('\n')
				.replace(/\s+/g, ' ')
				.includes('Hypermode off. Effort stays high.'),
		'off',
	)
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBe('high')
	expect(sent[0]?.options?.hypermode).toBeUndefined()
})

it('says the effort stays at the model default when none was chosen', async () => {
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() =>
			screen
				.viewport()
				.join('\n')
				.replace(/\s+/g, ' ')
				.includes('Effort stays at the model default.'),
		'default effort',
	)
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBeUndefined()
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('leaves the effort unset on a model that publishes levels, turning hypermode on and then off', async () => {
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'on',
	)
	await submit(screen, '/hypermode off')
	await until(screen, () => screen.viewport().join('\n').includes('Hypermode off.'), 'off')
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBeUndefined()
	expect(sent[0]?.options?.hypermode).toBeUndefined()
})

it('keeps hypermode on when an effort level is chosen, and says nothing about turning it off', async () => {
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'on',
	)
	await submit(screen, '/effort high')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set effort level to high (this conversation)'),
		'high',
	)
	const text = screen.viewport().join('\n').replace(/\s+/g, ' ')
	expect(text).not.toMatch(/hypermode (is )?off/i)
	expect(text).toContain('effort high')
	expect(text).toMatch(/─ hypermode ─/u)
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBe('high')
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('opts a keyword turn into workflows without touching the effort or the standing mode', async () => {
	const screen = await open()
	await submit(screen, '/effort low')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Set effort level to low (this conversation)'),
		'low',
	)
	// The keyword arms only when it is typed, one key at a time.
	for (const ch of 'hypermode audit the repo') await press(screen, ch)
	await press(screen, '\r')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBe('low')
	expect(sent[0]?.options?.hypermode).toBeUndefined()
	expect((sent[0]?.options?.hostContext?.() ?? []).join('\n')).toContain('use the `workflow` tool')
	expect(screen.viewport().join('\n')).not.toContain('Hypermode on (this conversation)')
})

it('keeps /orchestrate working as a deprecated alias that says so', async () => {
	const screen = await open()
	await submit(screen, '/orchestrate on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'/orchestrate on did not turn hypermode on',
	)
	const text = screen.viewport().join('\n').replace(/\s+/g, ' ')
	expect(text).toContain(
		'/orchestrate is deprecated: the mode is now called hypermode. Use /hypermode',
	)
	// The line comes before the mode's own confirmation, not after it.
	expect(text.indexOf('/orchestrate is deprecated')).toBeLessThan(
		text.indexOf('Hypermode on (this conversation)'),
	)
	await submit(screen, 'go')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('hypermode survives a model switch, which resets the effort to the new default', async () => {
	activate = async (model) =>
		fakeAgentSession({
			...makeSession(model),
			reasoningEffortLevels: ['low', 'medium', 'high', 'xhigh'],
		})
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'Hypermode did not turn on',
	)
	await submit(screen, `/model ${NEXT}`)
	await until(
		screen,
		() => screen.viewport().join('\n').includes(`Set model to ${NEXT} for this conversation`),
		'Switch did not finish',
	)
	await submit(screen, 'continue')
	await until(screen, () => sent.length === 1, 'Turn was not sent on the new model')
	expect(sent[0]?.model).toBe(NEXT)
	expect(sent[0]?.options?.effort).toBeUndefined()
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('accepts hypermode on a model that publishes no effort menu without saying anything about loading', async () => {
	oldOverrides = { reasoningEffortLevels: undefined }
	const screen = await open()
	await submit(screen, '/hypermode on')
	await until(
		screen,
		() => screen.viewport().join('\n').includes('Hypermode on (this conversation)'),
		'Hypermode did not turn on',
	)
	const text = screen.viewport().join('\n').replace(/\s+/g, ' ')
	expect(text).not.toContain('Effort stays')
	expect(text).not.toContain('finish loading')
	await submit(screen, 'continue')
	await until(screen, () => sent.length === 1, 'Turn was not sent')
	expect(sent[0]?.options?.effort).toBeUndefined()
	expect(sent[0]?.options?.hypermode).toBe(true)
})

it('routes the original spaced Turkish Luna request directly to the host', async () => {
	const screen = await open()
	await submit(screen, 'gpt-5.6 lunaya geçer misin')
	await until(
		screen,
		() => screen.viewport().join('\n').includes(`Set model to ${NEXT} for this conversation`),
		'Turkish Luna request did not select the catalogue model',
	)
	expect(sent).toHaveLength(0)
	expect(constructed[1]?.prefs.providers[0]?.model).toBe(NEXT)
})

it.each([false, true])(
	'announces instruction files only when the model switch changes the set (changed=%s)',
	async (changed) => {
		oldOverrides = { instructionFiles: ['/work/AGENTS.md'] }
		activate = async (model) =>
			fakeAgentSession({
				...makeSession(model),
				instructionFiles: changed
					? ['/work/AGENTS.md', '/work/team/AGENTS.md']
					: ['/work/AGENTS.md'],
			})
		const screen = await open()
		await submit(screen, `/model ${NEXT}`)
		await until(
			screen,
			() => screen.viewport().join('\n').includes(`Set model to ${NEXT} for this conversation`),
			'Switch did not finish',
		)
		const text = screen.scrollback().join('\n')
		expect(text.match(/Project instructions:/g)).toHaveLength(changed ? 2 : 1)
		if (changed) expect(text).toContain('team/AGENTS.md')
	},
)
