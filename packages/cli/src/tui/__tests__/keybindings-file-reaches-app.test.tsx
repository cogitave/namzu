/** The App reads the keybindings file on mount, says once what it ignored, reloads on a save, and /keybindings opens it. */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { InMemoryTaskStore } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import { keybindingsTemplate } from '../keybindings.js'
import { isAction, setKeyOverrides } from '../keymap.js'
import type { TuiContext } from '../types.js'
import { renderToScreen } from './support/screen.js'

const PREFS: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}

/**
 * The fake watcher: the App's `startKeybindings` is run over it, so a test fires a file change by hand.
 * `fire` returns a promise that settles when the reload that change causes has been read and applied,
 * so a test awaits that event rather than watching the clock.
 */
const { watcher } = vi.hoisted(() => ({
	watcher: {
		fire: (_name: string | null): Promise<void> => Promise.resolve(),
		waiting: [] as Array<() => void>,
		starts: 0,
		stops: 0,
		loads: 0,
	},
}))

vi.mock('../keybindings-watch.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../keybindings-watch.js')>()
	return {
		...actual,
		startKeybindings: (opts: Parameters<typeof actual.startKeybindings>[0]) => {
			watcher.starts += 1
			const handle = actual.startKeybindings({
				...opts,
				onLoad: (result) => {
					watcher.loads += 1
					opts.onLoad(result)
					for (const done of watcher.waiting.splice(0)) done()
				},
				debounceMs: 0,
				watch: (_dir, onChange) => {
					watcher.fire = (name) => {
						const reloaded = new Promise<void>((resolve) => watcher.waiting.push(resolve))
						onChange(name)
						return reloaded
					}
					return {
						close() {
							watcher.stops += 1
						},
					}
				},
			})
			return handle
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
vi.mock('../../integrations/sessions/store.js', () => ({
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: 'tenant' }),
	startConversation: async () => 'd5700245-2b3e-4529-b3fb-bf747e847ca0',
	requireWritableConversation: async () => {},
	listRecent: async () => [],
	loadConversation: async () => [],
}))
vi.mock('../agent.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../agent.js')>()
	return {
		...actual,
		probeAgentSession: async () => ({ preferences: PREFS, needsRepickReason: null, detected: [] }),
		createAgentSession: async (): Promise<AgentSession> => ({
			hasProvider: true,
			sandbox: { unconfined: true, enforced: [], required: [] },
			compact: async () => null,
			providerSummary: 'provider',
			modelSummary: 'model',
			reasoningEffortLevels: [],
			toolNames: () => [],
			presenter: genericPresenter,
			currentTaskStore: () => new InMemoryTaskStore(),
			errorHint: null,
			errorKind: null,
			instructionFiles: [],
			skippedInstructionFiles: [],
			mcpConnected: [],
			mcpFailed: [],
			agentIds: [],
			configNotices: [],
			resumeDurable: async () => {
				throw new Error('not used')
			},
			resumePaused: () => {
				throw new Error('not used')
			},
			close: async () => {},
			promptExemptTools: () => [],
			send: async function* (): AsyncIterable<AgentEvent> {
				yield { kind: 'done', stopReason: 'end_turn' }
			},
		}),
	}
})

const { App } = await import('../App.js')

const ctx: TuiContext = { cwd: '/w', version: '0.0.0-test' }
const IGNORED = 'Some keyboard shortcuts in your keybindings file were ignored.'

type TestScreen = Awaited<ReturnType<typeof renderToScreen>>

/** Render turn by turn until the screen shows what the test needs; a screen that never does ends at Vitest's own timeout. */
async function waitUntil(screen: TestScreen, predicate: () => boolean): Promise<void> {
	await screen.waitForRender()
	while (!predicate()) await screen.waitForRender()
}

const everything = (screen: TestScreen): string =>
	[...screen.scrollback(), ...screen.viewport()].join('\n')
/** How many times the screen shows a line: the viewport may repeat what the scrollback holds, so the larger of the two. */
const shown = (screen: TestScreen, needle: string): number =>
	Math.max(
		screen.scrollback().join('\n').split(needle).length - 1,
		screen.viewport().join('\n').split(needle).length - 1,
	)

let home = ''
let file = ''
let savedHome: string | undefined

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), 'namzu-kb-app-'))
	file = join(home, 'keybindings.json')
	savedHome = process.env.NAMZU_HOME
	process.env.NAMZU_HOME = home
	watcher.fire = () => Promise.resolve()
	watcher.waiting = []
	watcher.starts = 0
	watcher.stops = 0
	watcher.loads = 0
})

afterEach(() => {
	if (savedHome === undefined) Reflect.deleteProperty(process.env, 'NAMZU_HOME')
	else process.env.NAMZU_HOME = savedHome
	setKeyOverrides(new Map())
	rmSync(home, { recursive: true, force: true })
	vi.restoreAllMocks()
})

describe('the keybindings file in the App', () => {
	it('is read on mount, warns once about what it ignored, and stops with the App', async () => {
		writeFileSync(file, '{"Chat":{"chat:stash":"alt+y","chat:nope":"ctrl+q"}}')
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(screen, () => everything(screen).includes(IGNORED))
			expect(watcher.starts).toBe(1)
			expect(isAction('chat:stash', 'y', { meta: true })).toBe(true)
			expect(everything(screen)).toContain('chat:nope')
			// A save that says the same thing is not announced again.
			const before = watcher.loads
			await watcher.fire('keybindings.json')
			expect(watcher.loads).toBe(before + 1)
			await screen.waitForRender()
			expect(shown(screen, IGNORED)).toBe(1)
		} finally {
			await screen.unmount()
		}
		expect(watcher.stops).toBe(1)
		expect(isAction('chat:stash', 'y', { meta: true })).toBe(false)
	})

	it('says nothing for a clean file', async () => {
		writeFileSync(file, '// mine\n{"Chat":{"chat:stash":"alt+y",},}')
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(screen, () => isAction('chat:stash', 'y', { meta: true }))
			await waitUntil(screen, () =>
				screen.scrollback().some((line) => line.includes('Type a message')),
			)
			expect(everything(screen)).not.toContain(IGNORED)
		} finally {
			await screen.unmount()
		}
	})

	it('reads the file again when it is saved, and warns again only when the list changes', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(screen, () =>
				screen.scrollback().some((line) => line.includes('Type a message')),
			)
			expect(isAction('chat:stash', 's', { ctrl: true })).toBe(true)
			writeFileSync(file, '{"Chat":{"chat:stash":"alt+y"}}')
			await watcher.fire('keybindings.json')
			await screen.waitForRender()
			expect(isAction('chat:stash', 'y', { meta: true })).toBe(true)
			expect(everything(screen)).not.toContain(IGNORED)
			writeFileSync(file, '{ broken')
			await watcher.fire('keybindings.json')
			await waitUntil(screen, () => everything(screen).includes(IGNORED))
			expect(isAction('chat:stash', 's', { ctrl: true })).toBe(true)
			expect(shown(screen, IGNORED)).toBe(1)
		} finally {
			await screen.unmount()
		}
	})

	it('/keybindings makes the file, opens it in the editor, and applies what the editor saved', async () => {
		const opened: Array<{ file?: string; seed: string }> = []
		const editor = vi.fn(async (request: { readonly seed: string; readonly file?: string }) => {
			opened.push({ seed: request.seed, ...(request.file ? { file: request.file } : {}) })
			// What the person does in the editor: switch one shortcut on, then close it.
			writeFileSync(file, '{"Chat":{"chat:stash":"alt+y"}}')
			return ''
		})
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(screen, () =>
				screen.scrollback().some((line) => line.includes('Type a message')),
			)
			screen.press('/keybindings')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => editor.mock.calls.length === 1)
			expect(opened).toEqual([{ seed: '', file }])
			await waitUntil(screen, () => isAction('chat:stash', 'y', { meta: true }))
			const text = everything(screen)
			expect(text).toContain('with a starting point')
			expect(text).toContain(file)
		} finally {
			await screen.unmount()
		}
	})

	it('/keybindings writes the starting point only when the file is missing', async () => {
		let seen = ''
		const editor = vi.fn(async (request: { readonly file?: string }) => {
			seen = readFileSync(request.file as string, 'utf8')
			return ''
		})
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(screen, () =>
				screen.scrollback().some((line) => line.includes('Type a message')),
			)
			screen.press('/keybindings')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => editor.mock.calls.length === 1)
			expect(seen).toBe(keybindingsTemplate())
			await waitUntil(screen, () => everything(screen).includes('Your keyboard shortcuts are in'))
			// Again: the file exists now and is left as the person has it.
			writeFileSync(file, '// mine\n{}')
			screen.press('/keybindings')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => editor.mock.calls.length === 2)
			expect(seen).toBe('// mine\n{}')
			expect(everything(screen)).toContain(`Opening ${file}.`)
		} finally {
			await screen.unmount()
		}
	})
})
