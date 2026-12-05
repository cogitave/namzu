import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { BROWSER_PANE_CAPABILITY, createAcpPaneLink } from '../acp-browser-pane.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime } from '../acp.js'

/**
 * The desktop runs `namzu acp --desktop`; the host `computer_use` tool is only
 * mounted when the session is built with `enableComputerUse`. These tests read
 * the options the runtime hands the session builder. No session is real and no
 * desktop is touched.
 */

let root: string
let cwd: string
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-acp-desktop-cu-'))
	cwd = join(root, 'project')
	mkdirSync(cwd)
	mkdirSync(join(root, 'state'))
	vi.stubEnv('NAMZU_HOME', join(root, 'state'))
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	removeTempDir(root)
})

async function optionsSeen(
	runtimeOptions?: Parameters<typeof createCliAcpRuntime>[2],
	config: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
	let seen: Record<string, unknown> = {}
	const deps = {
		probe: async () => ({
			preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
			detected: [],
		}),
		decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
		resolveProjectContext: (value: unknown) => value,
		resolveSession: async (sessionId: string) => ({ sessionId }),
		createSession: async (_p: unknown, _d: unknown, options: Record<string, unknown>) => {
			seen = options
			return {
				hasProvider: true,
				errorHint: null,
				mcpFailed: [],
				send: async function* () {
					yield { kind: 'done', stopReason: 'end_turn' }
				},
				close: async () => {},
				presenter: {
					presentCall: () => ({ kind: 'generic', label: 'Fixture' }),
					presentResult: () => ({ kind: 'generic', label: 'Fixture' }),
				},
				jobs: () => [],
			}
		},
	} as unknown as AcpRuntimeDependencies
	const runtime = createCliAcpRuntime(
		{ config, formatter: { name: 'text', print() {}, info() {}, error() {} } },
		deps,
		runtimeOptions,
	)
	await runtime.gateway.prompt({
		sessionId: 'session-cu',
		cwd,
		prompt: 'hello',
		history: [],
		signal: new AbortController().signal,
		onEvent() {},
		ask: async () => ({ kind: 'approve' }),
		filesystem: undefined,
	})
	return seen
}

it('mounts the host computer for the desktop once computer use is turned on', async () => {
	const seen = await optionsSeen({ computerUse: true }, { computerUse: { enabled: true } })
	expect(seen.enableComputerUse).toBe(true)
})

it('offers the host computer to the desktop with a switch that follows the setting', async () => {
	const off = await optionsSeen({ computerUse: true })
	expect(off.enableComputerUse).toBe(true)
	expect((off.computerUseSwitch as () => boolean)()).toBe(false)
	const disabled = await optionsSeen({ computerUse: true }, { computerUse: { enabled: false } })
	expect((disabled.computerUseSwitch as () => boolean)()).toBe(false)
	const on = await optionsSeen({ computerUse: true }, { computerUse: { enabled: true } })
	expect((on.computerUseSwitch as () => boolean)()).toBe(true)
	// The apps on the list still reach the session.
	expect(
		(
			await optionsSeen(
				{ computerUse: true },
				{ computerUse: { enabled: true, deniedApps: ['Banking'] } },
			)
		).deniedComputerApps,
	).toEqual(['Banking'])
})

it('reads the switch again between two turns of one session', async () => {
	let enabled = false
	let seen: Record<string, unknown> = {}
	const deps = {
		probe: async () => ({
			preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
			detected: [],
		}),
		decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
		resolveProjectContext: () => ({
			config: { computerUse: { enabled } },
			formatter: { name: 'text', print() {}, info() {}, error() {} },
		}),
		resolveSession: async (sessionId: string) => ({ sessionId }),
		createSession: async (_p: unknown, _d: unknown, options: Record<string, unknown>) => {
			seen = options
			return {
				hasProvider: true,
				errorHint: null,
				mcpFailed: [],
				send: async function* () {
					yield { kind: 'done', stopReason: 'end_turn' }
				},
				close: async () => {},
				presenter: {
					presentCall: () => ({ kind: 'generic', label: 'Fixture' }),
					presentResult: () => ({ kind: 'generic', label: 'Fixture' }),
				},
				jobs: () => [],
			}
		},
	} as unknown as AcpRuntimeDependencies
	const runtime = createCliAcpRuntime(
		{ config: {}, formatter: { name: 'text', print() {}, info() {}, error() {} } },
		deps,
		{ computerUse: true },
	)
	await runtime.gateway.prompt({
		sessionId: 'session-cu-live',
		cwd,
		prompt: 'hello',
		history: [],
		signal: new AbortController().signal,
		onEvent() {},
		ask: async () => ({ kind: 'approve' }),
		filesystem: undefined,
	})
	const computerUseSwitch = seen.computerUseSwitch as () => boolean
	expect(computerUseSwitch()).toBe(false)
	enabled = true
	expect(computerUseSwitch()).toBe(true)
	enabled = false
	expect(computerUseSwitch()).toBe(false)
})

it('offers a bare ACP client the same tool, with the setting deciding and nobody to ask', async () => {
	const on = { computerUse: { enabled: true } }
	const bare = await optionsSeen(undefined, on)
	expect(bare.enableComputerUse).toBe(true)
	expect((bare.computerUseSwitch as () => boolean)()).toBe(true)
	// No card to answer on: whatever needs a person is refused, and windows stay look-only.
	expect(bare.computerUseUnattended).toBe(true)
	expect(bare.browserWindows).toBe('look')
	expect(bare.readBrowserWindows).toBeUndefined()
	const off = await optionsSeen({ computerUse: false }, {})
	expect((off.computerUseSwitch as () => boolean)()).toBe(false)
	// The desktop has a person at the window: its questions are asked.
	const desktop = await optionsSeen({ computerUse: true }, on)
	expect('computerUseUnattended' in desktop).toBe(false)
})

it('sees a browser-windows and image-generation change on the next turn', async () => {
	let config: Record<string, unknown> = {
		computerUse: { enabled: true, browserWindows: 'ask' },
		imageGeneration: { enabled: true },
	}
	let seen: Record<string, unknown> = {}
	const deps = {
		probe: async () => ({
			preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
			detected: [],
		}),
		decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
		resolveProjectContext: () => ({
			config,
			formatter: { name: 'text', print() {}, info() {}, error() {} },
		}),
		resolveSession: async (sessionId: string) => ({ sessionId }),
		createSession: async (_p: unknown, _d: unknown, options: Record<string, unknown>) => {
			seen = options
			return {
				hasProvider: true,
				errorHint: null,
				mcpFailed: [],
				send: async function* () {
					yield { kind: 'done', stopReason: 'end_turn' }
				},
				close: async () => {},
				presenter: {
					presentCall: () => ({ kind: 'generic', label: 'Fixture' }),
					presentResult: () => ({ kind: 'generic', label: 'Fixture' }),
				},
				jobs: () => [],
			}
		},
	} as unknown as AcpRuntimeDependencies
	const runtime = createCliAcpRuntime(
		{ config: {}, formatter: { name: 'text', print() {}, info() {}, error() {} } },
		deps,
		{ computerUse: true },
	)
	await runtime.gateway.prompt({
		sessionId: 'session-cu-windows',
		cwd,
		prompt: 'hello',
		history: [],
		signal: new AbortController().signal,
		onEvent() {},
		ask: async () => ({ kind: 'approve' }),
		filesystem: undefined,
	})
	const windows = seen.readBrowserWindows as () => string
	const images = seen.readImageGenerationEnabled as () => boolean
	expect(windows()).toBe('ask')
	expect(images()).toBe(true)
	config = {
		computerUse: { enabled: true, browserWindows: 'look' },
		imageGeneration: { enabled: false },
	}
	expect(windows()).toBe('look')
	expect(images()).toBe(false)
})

it('mounts the browser tools for the desktop with the config the terminal reads', async () => {
	const seen = await optionsSeen(
		{ computerUse: true },
		{
			browser: {
				defaultProfile: 'work',
				headless: 'always',
				sites: { 'https://example.com': 'act' },
				signInDetection: 'page',
			},
		},
	)
	expect(seen.browser).toMatchObject({
		profile: 'work',
		headless: 'always',
		signInDetection: 'page',
		sites: { 'https://example.com': 'act', '*': 'ask' },
	})
	// The site rules ride in front of the permission table.
	expect((seen.rules as unknown[]).length).toBeGreaterThan(0)
})

it('mounts the browser tools for the desktop with no browser config at all, asking about every site', async () => {
	const seen = await optionsSeen({ computerUse: true })
	expect(seen.browser).toMatchObject({ sites: { '*': 'ask' } })
})

it('leaves a bare ACP client and a switched-off browser without them', async () => {
	expect('browser' in (await optionsSeen())).toBe(false)
	expect('browser' in (await optionsSeen({ computerUse: false }))).toBe(false)
	expect(
		'browser' in (await optionsSeen({ computerUse: true }, { browser: { enabled: false } })),
	).toBe(false)
})

const paneLink = (offered: boolean) =>
	createAcpPaneLink({
		offers: (capability) => offered && capability === BROWSER_PANE_CAPABILITY,
		ask: async () => ({}),
	})
const paneOf = (seen: Record<string, unknown>) => (seen.browser as { pane?: () => unknown }).pane

it('hands the browser the Browser pane when the app named it at initialize', async () => {
	const link = paneLink(true)
	const seen = await optionsSeen({ computerUse: true, browserPane: link })
	expect(paneOf(seen)?.()).toBeDefined()
	// A connection that ended offers nothing more: the browser opens its own.
	link.close('gone')
	expect(paneOf(seen)?.()).toBeUndefined()
})

it('leaves the pane out for an app that did not name it, and for a browser set to never show a window', async () => {
	expect(paneOf(await optionsSeen({ computerUse: true, browserPane: paneLink(false) }))?.()).toBe(
		undefined,
	)
	const link = paneLink(true)
	expect(
		paneOf(
			await optionsSeen(
				{ computerUse: true, browserPane: link },
				{ browser: { headless: 'always' } },
			),
		),
	).toBeUndefined()
	// Without a pane link (a bare client, an older host) the browser options are as they were.
	expect(paneOf(await optionsSeen({ computerUse: true }))).toBeUndefined()
})

it('passes the site rules the app enforces under the engine’s own', async () => {
	const asked: Record<string, unknown>[] = []
	const recording = createAcpPaneLink({
		offers: () => true,
		ask: async (_method, params) => {
			asked.push(params)
			return { tabId: 't1' }
		},
	})
	const seen = await optionsSeen(
		{ computerUse: true, browserPane: recording },
		{ browser: { sites: { 'https://bank.example': 'deny' } } },
	)
	const channel = paneOf(seen)?.() as { listTabs(): Promise<unknown> }
	await channel.listTabs()
	expect(asked[0]).toMatchObject({ rules: { deny: ['bank.example'] } })
})

it('gives the desktop the code index and open_url, and any other client the index only', async () => {
	const desktop = await optionsSeen({ computerUse: true })
	expect(desktop.codeAnalysis).toEqual({})
	expect(desktop.openUrl).toBe(true)
	const bare = await optionsSeen()
	expect(bare.codeAnalysis).toEqual({})
	expect(bare.openUrl).toBeUndefined()
})

it('leaves the code index out of a conversation whose settings switched it off', async () => {
	const seen = await optionsSeen({ computerUse: true }, { codeAnalysis: { enabled: false } })
	expect(seen.codeAnalysis).toEqual({ enabled: false })
})

it('tells the desktop when the computer helper is starting and when it is done', async () => {
	const announce = vi.fn()
	const seen = await optionsSeen({ computerUse: true, announce })
	const startup = seen.onComputerStartup as (sessionId: string, starting: boolean) => void
	startup('session-cu', true)
	startup('session-cu', false)
	expect(announce.mock.calls).toEqual([
		['namzu/session/activity', { sessionId: 'session-cu', phase: 'computer-start' }],
		['namzu/session/activity', { sessionId: 'session-cu', phase: 'preparing' }],
	])
})

it('stays quiet about activity when computer use is not offered', async () => {
	const announce = vi.fn()
	const seen = await optionsSeen({ announce })
	const startup = seen.onComputerStartup as
		| ((sessionId: string, starting: boolean) => void)
		| undefined
	startup?.('session-cu', true)
	expect(announce).not.toHaveBeenCalled()
})
