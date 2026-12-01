/** The colour a command printed reaches the screen: in the live tail while it runs and in its row when it ends, and no code is drawn as text. */

import { createRequire } from 'node:module'
import {
	BashTool,
	type SessionEvent,
	ToolManager,
	createToolPresenter,
	generateTurnId,
} from '@namzu/sdk'

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { testToolset } from '../../test-support/toolset.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import type { TuiContext } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

const gates = new Map<string, { promise: Promise<void>; open: () => void }>()
function gate(name: string) {
	let entry = gates.get(name)
	if (!entry) {
		let open = () => {}
		const promise = new Promise<void>((resolve) => {
			open = resolve
		})
		entry = { promise, open }
		gates.set(name, entry)
	}
	return entry
}

const PREFS: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}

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
			toolNames: () => ['computer_use'],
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
			send: async function* (): AsyncIterable<AgentEvent> {
				const registry = new ToolManager({
					toolsets: [testToolset(BashTool)],
					messages: () => [],
				})
				const presenter = createToolPresenter(registry)
				const turnId = generateTurnId()
				const base = { turnId, toolUseId: 'call-1', toolName: 'bash' }
				const events: unknown[] = [
					{ type: 'tool_executing', ...base, input: { command: 'tool --color' } },
					{
						type: 'tool_progress',
						...base,
						message: `${ESC}[2K${ESC}[32mgreen live${ESC}[0m line`,
					},
				]
				for (const event of events) {
					const mapped = actual.toAgentEvent(event as SessionEvent, presenter)
					if (mapped) yield mapped
				}
				await gate('finish').promise
				const done = actual.toAgentEvent(
					{
						type: 'tool_completed',
						...base,
						result: `STDOUT:\n${ESC}[31mred final${ESC}[0m text`,
						isError: false,
						facts: {
							kind: 'command',
							exitCode: 1,
							stdout: { head: `${ESC}[31mred final${ESC}[0m text`, totalBytes: 30 },
						},
					} as unknown as SessionEvent,
					presenter,
				)
				if (done) yield done
				yield { kind: 'done', stopReason: 'end_turn' }
			},
		}),
	}
})

const { App } = await import('../App.js')
const ctx: TuiContext = { cwd: '/work', version: '0.0.0-test' }
let mounted: Screen | null = null

afterEach(async () => {
	for (const entry of gates.values()) entry.open()
	gates.clear()
	await mounted?.unmount()
	mounted = null
	vi.restoreAllMocks()
})

async function waitUntil(screen: Screen, predicate: () => boolean, attempts = 120): Promise<void> {
	for (let index = 0; index < attempts && !predicate(); index += 1) {
		await screen.waitForRender()
	}
	expect(predicate()).toBe(true)
}

async function send(prompt: string): Promise<Screen> {
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 120, rows: 40, scrollback: 200 })
	mounted = screen
	await waitUntil(screen, () => screen.scrollback().join('\n').includes('a-model'))
	screen.press(prompt)
	await screen.waitForRender()
	screen.press('\r')
	return screen
}

const inkRequire = createRequire(createRequire(import.meta.url).resolve('ink'))
const chalk = (await import(inkRequire.resolve('chalk'))).default as { level: number }
const originalLevel = chalk.level
beforeAll(() => {
	chalk.level = 3
})
afterAll(() => {
	chalk.level = originalLevel
})

const ESC = '\u001b'
const everything = (screen: Screen) => [...screen.scrollback(), ...screen.viewport()].join('\n')

function foregroundOf(screen: Screen, text: string): string | undefined {
	const rows = screen.viewport()
	for (let row = 0; row < rows.length; row += 1) {
		const col = rows[row]?.indexOf(text) ?? -1
		if (col >= 0) return screen.cell(row, col).fg
	}
	return undefined
}

it('draws the colour of a running command and of its finished row, and never a code as text', async () => {
	const screen = await send('run it')
	await waitUntil(screen, () => everything(screen).includes('green live'))
	expect(everything(screen)).not.toContain('\\u{001b}')
	expect(foregroundOf(screen, 'green live')).toBe('palette:2')
	// The part of the line with no colour of its own keeps the row's tone.
	expect(foregroundOf(screen, 'line')).not.toBe('palette:2')

	gate('finish').open()
	await waitUntil(screen, () => everything(screen).includes('red final'))
	expect(everything(screen)).not.toContain('\\u{001b}')
	expect(everything(screen)).not.toContain('[31m')
	expect(foregroundOf(screen, 'red final')).toBe('palette:1')
})
