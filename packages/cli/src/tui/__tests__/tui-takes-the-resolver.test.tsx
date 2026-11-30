/**
 * The TUI takes the session options the saved settings decide from the one resolver every other
 * host reads (`sessionOptionsFromConfig`), instead of copying config keys across two hops.
 *
 * Drives the real `runCli` (only the TUI entry mocked) and then the real `App` (only
 * `createAgentSession` mocked). Two keys were mapped by the resolver and dropped by the TUI's own
 * copy: `disableMcpSkills` and `permissionSettings`.
 */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render } from 'ink-testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import type { NamzuCliConfig } from '../../config/schema.js'
import { sessionOptionsFromConfig } from '../../config/session-options.js'
import type { Preferences } from '../../integrations/providers/index.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession } from '../agent.js'
import type { TuiContext } from '../types.js'

const PREFS: Preferences = { version: 3, providers: [{ id: 'openai' }], subagents: { active: [] } }

const launchTui = vi.hoisted(() => vi.fn(async (_ctx: TuiContext) => {}))
vi.mock('../index.js', () => ({ launchTui }))

/** Every options object the App passed to `createAgentSession`. */
const sessionOptions: Record<string, unknown>[] = []

vi.mock('../../integrations/trust/store.js', () => ({ isTrusted: () => true, trustDir: () => {} }))
// Only the network call, not the module: `cli.ts` reads more of it than the
// App does, and a wholesale replacement is a mock that fails on an export it
// was never told about.
vi.mock('../../integrations/updates.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../integrations/updates.js')>()),
	checkUpdates: async () => [],
}))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: 't' }),
	// runCli imports ACP's default dependency table; this fixture never opens
	// an ACP journal, so an accidental call must remain visible.
	openSessionScope: vi.fn(async () => {
		throw new Error('ACP journal reads are outside this TUI configuration fixture')
	}),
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
		createAgentSession: async (
			_prefs: unknown,
			_detected: unknown,
			options: Record<string, unknown>,
		): Promise<AgentSession> => {
			sessionOptions.push(options)
			return {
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
				send: async function* (): AsyncIterable<AgentEvent> {
					yield { kind: 'done' } as AgentEvent
				},
			}
		},
	}
})

const { runCli } = await import('../../cli.js')
const { App } = await import('../App.js')

const roots: string[] = []
const mounted: Array<{ unmount: () => void }> = []
const originalIsTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

afterEach(() => {
	for (const m of mounted.splice(0)) m.unmount()
	sessionOptions.length = 0
	launchTui.mockClear()
	vi.restoreAllMocks()
	vi.unstubAllEnvs()
	if (originalIsTTY) Object.defineProperty(process.stdout, 'isTTY', originalIsTTY)
	else Reflect.deleteProperty(process.stdout, 'isTTY')
	for (const root of roots.splice(0)) removeTempDir(root)
})

/** A config file, a TTY, and the context `cli.ts` hands the TUI. */
async function launchContext(config: unknown, args: string[] = []): Promise<TuiContext> {
	const root = mkdtempSync(join(tmpdir(), 'namzu-resolver-tui-'))
	roots.push(root)
	const home = join(root, 'home')
	const cwd = join(root, 'workspace')
	mkdirSync(home)
	mkdirSync(cwd)
	vi.stubEnv('NAMZU_HOME', home)
	vi.spyOn(process, 'cwd').mockReturnValue(cwd)
	Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true })
	// The user's own file: a project file is read only after the folder is trusted, in the App.
	writeFileSync(join(home, 'config.yaml'), JSON.stringify(config))
	await expect(runCli({ argv: ['node', 'namzu', ...args] })).resolves.toBe(0)
	expect(launchTui).toHaveBeenCalledOnce()
	return launchTui.mock.calls[0]![0]
}

/** What the App hands `createAgentSession`, from the context the CLI built. */
async function sessionOptionsFor(
	config: unknown,
	args: string[] = [],
): Promise<{ ctx: TuiContext; options: Record<string, unknown> }> {
	const ctx = await launchContext(config, args)
	const harness = render(<App ctx={ctx} />)
	mounted.push(harness)
	await vi.waitFor(() => expect(sessionOptions.length).toBeGreaterThan(0), { timeout: 20_000 })
	const options = sessionOptions[0] as Record<string, unknown>
	return { ctx, options }
}

describe('the TUI takes the resolver output', () => {
	it('hands the App what the resolver decides, and the App passes it on unchanged', async () => {
		const { ctx, options } = await sessionOptionsFor({
			disableMcpSkills: true,
			permissions: { outsideRoot: 'refuse' },
			closingSummary: false,
			effort: 'high',
			outputStyle: 'terse',
			toolResultScreens: [],
		})
		expect(ctx.sessionOptions).toMatchObject({
			disableMcpSkills: true,
			permissionSettings: { outsideRoot: 'refuse' },
			closingSummary: false,
		})
		for (const [key, value] of Object.entries(ctx.sessionOptions ?? {})) {
			// The terminal's own layers: the code index default and the live skill state.
			if (key === 'codeAnalysis' || key === 'skills') continue
			expect(options[key], key).toEqual(value)
		}
	})

	it('reaches the session with the two keys the hand-copy dropped', async () => {
		const { options } = await sessionOptionsFor({
			disableMcpSkills: true,
			permissions: { outsideRoot: 'refuse' },
		})
		expect(options.disableMcpSkills).toBe(true)
		expect(options.permissionSettings).toMatchObject({ outsideRoot: 'refuse' })
	})

	it('adds the folders from --add-dir after the configured ones', async () => {
		const { options } = await sessionOptionsFor({ additionalDirectories: ['one'] }, [
			'--add-dir',
			'two',
		])
		expect(options.additionalDirectories).toEqual([
			expect.stringMatching(/workspace[\\/]one$/),
			expect.stringMatching(/workspace[\\/]two$/),
		])
	})

	it('keeps the terminal default of the code index, on unless switched off', async () => {
		expect((await sessionOptionsFor({})).options.codeAnalysis).toEqual({})
	})

	it('does not copy a resolver key by hand any more', () => {
		const here = dirname(fileURLToPath(import.meta.url))
		const app = readFileSync(join(here, '..', 'App.tsx'), 'utf8')
		const cli = readFileSync(join(here, '..', '..', 'cli.ts'), 'utf8')
		expect(cli).toMatch(/sessionOptions = sessionOptionsFromConfig\(/)
		expect(app).toMatch(/activeCtx\.sessionOptions/)
		// Every key the resolver can produce, read from the resolver itself so a key added to it is
		// covered without editing this test. The names the terminal's context spells differently are
		// mapped; the keys the terminal layers on top of the resolver on purpose are left out.
		const full = {
			permissionSettings: {},
			mcpServers: {},
			disableMcpSkills: true,
			plugins: {},
			skills: {},
			web: {},
			smallModel: 'm',
			hooks: {},
			disableSkillShellExecution: true,
			compaction: {},
			memory: {},
			limits: { maxTurns: 1 },
			workflow: {},
			handBack: { enabled: true },
			effort: 'high',
			closingSummary: false,
			outputStyle: 's',
			attribution: 'a',
			sandbox: {},
			decision: {},
			codeAnalysis: {},
			imageGeneration: {},
			additionalDirectories: ['d'],
			computerUse: { deniedApps: ['x'], browserWindows: {} },
			toolResultScreens: [],
			learningObservations: true,
		} as unknown as NamzuCliConfig
		const resolverKeys = Object.keys(sessionOptionsFromConfig(full, { cwd: '/w' }))
		expect(resolverKeys.length).toBeGreaterThan(20)
		const contextName: Record<string, string> = {
			savedEffort: 'effort',
			deniedComputerApps: 'computerUse',
			browserWindows: 'computerUse',
		}
		// Layers of the terminal's own: skills (live state), the code index default, and the image
		// generation and computer use settings, which the capability resolver reads for this host.
		const layered = new Set(['skills', 'codeAnalysis', 'imageGeneration', 'computerUse'])
		const names = [...new Set(resolverKeys.map((k) => contextName[k] ?? k))].filter(
			(k) => !layered.has(k),
		)
		const copy = new RegExp(`(\\.\\.\\.\\(|:\\s*)activeCtx\\.(${names.join('|')})\\b`)
		// Two reads are not session options: the Pal conversation's own `limits` (it has no resolver
		// call) and the permission mode default, which reads the saved permission settings.
		const appWithoutPal = app
			.replace(/\.\.\.\(activeCtx\.limits \? \{ limits: activeCtx\.limits \} : \{\}\)/, '')
			.replace(/settings: activeCtx\.permissionSettings,/, '')
		expect(appWithoutPal).not.toMatch(copy)
	})
})
