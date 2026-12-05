/** Interactive model selection offers the hydrated replacement's exact effort menu. */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	type DetectedProvider,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import { writePreferences } from '../../integrations/providers/preferences.js'
import { fakeAgentSession } from '../__fixtures__/agent-session.js'
import type { AgentSession, AgentSessionOptions, SendOptions } from '../agent.js'
import { type Screen, renderToScreen } from './support/screen.js'

const OLD = 'gpt-5.6-sol'
const NEXT = 'gpt-5.6-luna'
const original: Preferences = {
	version: 3,
	providers: [{ id: 'codex', model: OLD }],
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
const closeOld = vi.fn(async () => {})
const closeCandidate = vi.fn(async () => {})
const screens: Screen[] = []
let home: string
let listingDown = false
let candidateLevels: AgentSession['reasoningEffortLevels']
let sendOld: AgentSession['send']
let activate: (model: string) => Promise<AgentSession>

function deferred<T>() {
	let resolve: (value: T) => void = () => {}
	const promise = new Promise<T>((r) => {
		resolve = r
	})
	return { promise, resolve }
}

function makeSession(model: string): AgentSession {
	return fakeAgentSession({
		providerSummary: 'Codex',
		modelSummary: model,
		// The model listing carries no effort metadata. Only session construction
		// reveals this menu, which deliberately differs from the old session.
		providerId: 'codex',
		speedTiersFor: () => ['fast', 'ultrafast'],
		reasoningEffortLevels: model === OLD ? ['low', 'high'] : candidateLevels,
		close: model === OLD ? closeOld : closeCandidate,
		send: async function* (messages, options) {
			sent.push({ model, messages, options })
			if (model === OLD) yield* sendOld(messages, options)
			else yield { kind: 'done', stopReason: 'end_turn' }
		},
	})
}

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../user-commands/store.js', () => ({ discoverUserCommands: () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: '29b3a0cc-469e-4536-8e4d-ac3301a586a6' }),
	startConversation: async () => '535454a0-3284-474e-80c6-c0c73b5d8eb5',
	requireWritableConversation: async () => {},
	appendMessages: async () => {},
	replaceConversation: async () => {},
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
		describeProviderModels: async () =>
			listingDown
				? { kind: 'timeout' }
				: {
						kind: 'ok',
						models: [OLD, NEXT].map((id) => ({ id, name: id })),
					},
		createAgentSession: async (
			prefs: Preferences,
			_detected: readonly DetectedProvider[],
			options: AgentSessionOptions,
		) => {
			constructed.push({ prefs, options })
			return constructed.length === 1 ? makeSession(OLD) : activate(prefs.providers[0]?.model ?? '')
		},
	}
})
const { App } = await import('../App.js')

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-model-effort-'))
	writePreferences(original, home)
	listingDown = false
	constructed.length = 0
	sent.length = 0
	closeOld.mockClear()
	closeCandidate.mockClear()
	candidateLevels = ['medium', 'xhigh']
	activate = async (model) => makeSession(model)
	sendOld = async function* () {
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
async function shows(screen: Screen, text: string) {
	await until(screen, () => screen.viewport().join('\n').includes(text), `Missing ${text}`)
}
async function press(screen: Screen, input: string) {
	screen.press(input)
	await screen.waitForRender()
}
async function submit(screen: Screen, text: string) {
	await press(screen, text)
	await press(screen, '\r')
}
async function open(cols = 100) {
	const screen = await renderToScreen(
		<App ctx={{ cwd: '/workspace/namzu', version: '0.0.0-test' }} />,
		{ cols, rows: 30 },
	)
	screens.push(screen)
	await shows(screen, 'Type a message')
	return screen
}
async function chooseNextModel(screen: Screen) {
	await submit(screen, '/model')
	await shows(screen, 'Choose a model')
	await shows(screen, NEXT)
	await press(screen, '\x1b[F')
	await press(screen, '\r')
	await until(screen, () => constructed.length === 2, 'Replacement construction did not start')
	expect(constructed[1]?.prefs.providers[0]?.model).toBe(NEXT)
}
/**
 * The stops of the effort slider, read off its label row: one word per level
 * before the `┆`, and after it the hypermode stop, whose label is several
 * words (`hypermode (workflows)`).
 */
function stops(row: string): Array<{ readonly label: string; readonly start: number }> {
	const cells = [...row]
	const separator = cells.indexOf('┆')
	const before = separator >= 0 ? cells.slice(0, separator).join('') : row
	const found = [...before.matchAll(/\S+/gu)].map((match) => ({
		label: match[0],
		start: [...before.slice(0, match.index)].length,
	}))
	if (separator >= 0) {
		const after = cells.slice(separator + 1).join('')
		const lead = [...after].length - [...after.trimStart()].length
		found.push({ label: after.trim(), start: separator + 1 + lead })
	}
	return found
}
function choices(screen: Screen) {
	// The label row; the ruler above it carries the `┆` too, joined to `─`.
	const row = screen.viewport().find((line) => line.includes('┆ ')) ?? ''
	return stops(row).map((stop) => stop.label)
}
/** The stop the slider's `▲` caret sits under. */
function caretStop(screen: Screen): string | undefined {
	const rows = screen.viewport()
	const ruler = rows.findIndex((line) => line.includes('▲'))
	const column = [...(rows[ruler] ?? '')].indexOf('▲')
	for (const stop of stops(rows[ruler + 1] ?? '')) {
		if (column >= stop.start && column < stop.start + [...stop.label].length) return stop.label
	}
	return undefined
}

it('offers exactly the hydrated model levels and sends the chosen effort on the replacement', async () => {
	const screen = await open()
	await submit(screen, '/effort high')
	await shows(screen, 'Set effort level to high (this conversation)')
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	// The hypermode stop always trails the model's own levels, after a `┆` —
	// a session setting offered here, never a level the model published.
	expect(choices(screen), screen.viewport().join('\n')).toEqual([
		'default',
		'medium',
		'xhigh',
		'hypermode (workflows)',
	])
	expect(caretStop(screen)).toBe('default')
	expect(closeOld).toHaveBeenCalledTimes(1)
	expect(sent).toHaveLength(0)
	// Select the exact published level by number rather than End, which now
	// lands on the trailing hypermode stop instead of the highest level.
	await press(screen, '3')
	await shows(screen, 'Set effort level to xhigh (this conversation)')
	await submit(screen, 'Continue this task')
	await until(screen, () => sent.length === 1, 'Prompt did not reach replacement')
	expect(sent[0]?.model).toBe(NEXT)
	expect(sent[0]?.options?.effort).toBe('xhigh')
	await shows(screen, 'Type a message')
	await submit(screen, '/effort')
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	expect(choices(screen)).toEqual(['default', 'medium', 'xhigh', 'hypermode (workflows)'])
	await press(screen, '1')
	await shows(screen, 'Effort level set to default (this conversation)')
	await submit(screen, 'Use the provider default now')
	await until(screen, () => sent.length === 2, 'Separate effort command did not resume composer')
	expect(sent[1]?.model).toBe(NEXT)
	expect(sent[1]?.options?.effort).toBeUndefined()
})

it('moves the slider with ←/→, clamps at both ends, and applies hypermode as a mode', async () => {
	const screen = await open()
	await submit(screen, '/effort')
	await shows(screen, 'Select Reasoning Level')
	expect(choices(screen)).toEqual(['default', 'low', 'high', 'hypermode (workflows)'])
	await press(screen, '\x1b[D')
	expect(caretStop(screen)).toBe('default')
	await press(screen, '\x1b[C')
	expect(caretStop(screen)).toBe('low')
	// ↑/↓ still move it, for the hands that learned the list.
	await press(screen, '\x1b[B')
	expect(caretStop(screen)).toBe('high')
	for (let i = 0; i < 4; i++) await press(screen, '\x1b[C')
	expect(caretStop(screen)).toBe('hypermode (workflows)')
	// The one-line description under the stop says what it does and that it is off.
	expect(screen.viewport().join('\n')).toContain('Off · workflows on every substantial task')
	expect(screen.viewport().join('\n')).toContain('←/→ adjust')
	await press(screen, '\r')
	await shows(screen, 'Type a message')
	const viewport = screen.viewport()
	expect(viewport.find((row) => /^\s*─+ hypermode ─\s*$/u.test(row))).toBeDefined()
	// The frame's rule names the mode; the status line does not repeat it.
	// Owner decision 2026-12-01 (#1225): hypermode is named once, on the message box rule; the footer never repeats it. Do not change without the owner.
	expect(viewport.find((row) => row.includes('shift+tab'))).not.toContain('hypermode')
})

it('flips hypermode with Tab from any stop and leaves the effort alone', async () => {
	const screen = await open()
	await submit(screen, '/effort high')
	await shows(screen, 'Set effort level to high (this conversation)')
	await submit(screen, '/effort')
	await shows(screen, 'Select Reasoning Level')
	expect(screen.viewport().join('\n')).toContain('tab hypermode')
	await press(screen, '\t')
	// Tab only flips the pending state: the picker stays open and nothing is written.
	await shows(screen, 'On · workflows on every substantial task')
	expect(screen.viewport().join('\n')).toContain('Select Reasoning Level')
	expect(screen.viewport().join('\n')).not.toContain('Hypermode on (this conversation)')
	await press(screen, '\r')
	await shows(screen, 'Type a message')
	const text = screen.viewport().join('\n').replace(/\s+/g, ' ')
	expect(text).toContain(
		'Set effort level to high (this conversation): Deeper reasoning for complex problems · Hypermode on',
	)
	expect(screen.viewport().find((row) => /^\s*─+ hypermode ─\s*$/u.test(row))).toBeDefined()
})

it('opens the effort chooser after a model pick even while hypermode is on', async () => {
	const screen = await open()
	await submit(screen, '/hypermode on')
	await shows(screen, 'Hypermode on (this conversation)')
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	expect(choices(screen)).toEqual(['default', 'medium', 'xhigh', 'hypermode (workflows)'])
})

it('names no level on the hypermode stop, whatever the model publishes', async () => {
	candidateLevels = ['low', 'medium', 'high', 'xhigh', 'max']
	const screen = await open()
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	expect(choices(screen)).toEqual([
		'default',
		'low',
		'medium',
		'high',
		'xhigh',
		'max',
		'hypermode (workflows)',
	])
})

it('keeps the vertical list on a terminal too narrow for the slider', async () => {
	const screen = await open(59)
	await submit(screen, '/effort')
	await shows(screen, 'Select Reasoning Level')
	const text = screen.viewport().join('\n')
	expect(text).not.toContain('▲')
	expect(text).toMatch(/\d\.\s+hypermode \(workflows\)/u)
})

it('keeps the selected model with provider-default effort when the effort menu is cancelled', async () => {
	const screen = await open()
	await submit(screen, '/effort high')
	await shows(screen, 'Set effort level to high (this conversation)')
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	await press(screen, '\x1b')
	await shows(screen, 'Type a message')
	expect(screen.viewport().join('\n')).not.toContain('Select Reasoning Level')
	await submit(screen, 'Use the selected model')
	await until(screen, () => sent.length === 1, 'Effort cancellation stranded composer')
	expect(sent[0]?.model).toBe(NEXT)
	expect(sent[0]?.options?.effort).toBeUndefined()
	expect(closeOld).toHaveBeenCalledTimes(1)
	expect(closeCandidate).not.toHaveBeenCalled()
})

it.each([
	{ label: 'unknown', levels: undefined },
	{ label: 'known-empty', levels: [] },
])('skips the effort menu for a $label replacement menu', async ({ levels }) => {
	candidateLevels = levels
	const screen = await open()
	await chooseNextModel(screen)
	await shows(screen, 'Type a message')
	expect(screen.viewport().join('\n')).not.toContain('Select Reasoning Level')
	await submit(screen, 'Continue without an effort override')
	await until(screen, () => sent.length === 1, 'Composer did not resume')
	expect(sent[0]?.model).toBe(NEXT)
	expect(sent[0]?.options?.effort).toBeUndefined()
})

it('does not show a late effort menu after model construction is cancelled', async () => {
	const candidate = deferred<AgentSession>()
	activate = () => candidate.promise
	const screen = await open()
	await chooseNextModel(screen)
	await press(screen, '\x1b')
	await shows(screen, 'Type a message')
	candidate.resolve(makeSession(NEXT))
	await until(screen, () => closeCandidate.mock.calls.length === 1, 'Late candidate was not closed')
	expect(screen.viewport().join('\n')).not.toContain('Select Reasoning Level')
	expect(closeOld).not.toHaveBeenCalled()
	await submit(screen, 'Continue on the original model')
	await until(screen, () => sent.length === 1, 'Original session did not remain usable')
	expect(sent[0]?.model).toBe(OLD)
})

it.each([
	{ action: 'chosen', input: '3', effort: 'xhigh' },
	{ action: 'cancelled', input: '\x1b', effort: undefined },
])(
	'holds a failed turn queue until the replacement effort is $action',
	async ({ input, effort }) => {
		const releaseFailure = deferred<void>()
		sendOld = async function* () {
			await releaseFailure.promise
			yield { kind: 'error', message: 'Old model refused this task' }
		}
		const screen = await open()
		await submit(screen, '/effort high')
		await shows(screen, 'Set effort level to high (this conversation)')
		await submit(screen, 'Initial task')
		await until(screen, () => sent.length === 1, 'Old turn did not start')
		await submit(screen, 'Dependent queued task')
		releaseFailure.resolve()
		await shows(screen, 'Paused after the failed reply')
		await chooseNextModel(screen)
		await shows(screen, `Select Reasoning Level for ${NEXT}`)
		await screen.waitForRender()
		expect(sent).toHaveLength(1)
		await press(screen, input)
		await until(screen, () => sent.length === 2, 'Effort choice did not release queued prompt')
		expect(sent.map((request) => request.model)).toEqual([OLD, NEXT])
		expect(sent.map((request) => request.options?.effort)).toEqual(['high', effort])
		expect(sent[1]?.messages.at(-1)).toMatchObject({
			role: 'user',
			content: 'Dependent queued task',
		})
	},
)

it('turns ultrafast on with the first /ultrafast typed after the model and reasoning pickers', async () => {
	const screen = await open()
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	await press(screen, '1')
	await shows(screen, 'Effort level set to default (this conversation)')
	await submit(screen, '/ultrafast')
	await shows(screen, 'Ultrafast on')
	await submit(screen, '/ultrafast')
	await shows(screen, 'Ultrafast off')
})

it('hands a command typed over the post-model reasoning picker to the composer instead of dropping it', async () => {
	const screen = await open()
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	// No pick first: the person types the next command while the picker is still up.
	await submit(screen, '/ultrafast')
	await shows(screen, 'Ultrafast on')
	expect(screen.viewport().join('\n')).not.toContain('Select Reasoning Level')
	expect(screen.viewport().join('\n')).not.toContain(
		'Effort level set to default (this conversation)',
	)
})

it('keeps a command typed one key at a time over the post-model reasoning picker', async () => {
	const screen = await open()
	await chooseNextModel(screen)
	await shows(screen, `Select Reasoning Level for ${NEXT}`)
	for (const ch of '/ultrafast') await press(screen, ch)
	await press(screen, '\r')
	await shows(screen, 'Ultrafast on')
	expect(screen.viewport().join('\n')).not.toContain(
		'Effort level set to default (this conversation)',
	)
})

it('refuses a typed model name when the live list cannot be read, and changes nothing', async () => {
	const screen = await open()
	listingDown = true
	await submit(screen, '/model gpt-5.6-luna')
	await shows(screen, 'Couldn’t check "gpt-5.6-luna"')
	await shows(screen, 'the model was not changed')
	expect(constructed).toHaveLength(1)
})
