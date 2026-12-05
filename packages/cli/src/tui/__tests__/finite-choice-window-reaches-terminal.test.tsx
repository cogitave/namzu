import { fixtureUuid } from '../../../../sdk/src/test-support/ids.js'
/**
 * Long finite choices must keep the absolute cursor inside the real viewport.
 *
 * Index-only tests cannot see this defect: both model and resume handlers can
 * move to item 13 while Ink still draws a list taller than the terminal, so
 * the selected row has scrolled above the screen. This drives the production
 * renderer and reads the emulated terminal rather than a frame string.
 */

import { afterEach, expect, it, vi } from 'vitest'

import type { DetectedProvider, Preferences } from '../../integrations/providers/index.js'
import { Picker } from '../Picker.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentSession, ModelListing } from '../agent.js'
import type { TuiContext } from '../types.js'
import { type Screen, renderToScreen } from './support/screen.js'

const PREFS: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}

const DETECTED = [
	{
		entry: {
			id: 'openai',
			label: 'A Provider',
			// The picker names a row after its VENDOR, and a row with no name
			// renders nothing at all.
			vendor: 'openai',
			defaultModel: 'model-default',
			requiresApiKey: true,
			envVars: ['A_KEY'],
			constructible: true,
		},
		source: { kind: 'env', envName: 'A_KEY' },
		apiKey: 'not-a-real-key',
		alternatives: [],
	} as unknown as DetectedProvider,
]

const MODELS: ModelListing = {
	kind: 'ok',
	models: Array.from({ length: 30 }, (_, index) => ({
		id: `model-${index + 1}`,
		name: `Model ${index + 1}`,
	})),
}

const RECENT = Array.from({ length: 30 }, (_, index) => ({
	id: fixtureUuid(`ses_${index + 1}`),
	title: `Conversation ${index + 1}`,
	updatedAt: new Date(1_700_000_000_000 + index * 1_000).toISOString(),
	count: 2,
	named: false,
}))
const loadedConversationIds: string[] = []

vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))
vi.mock('../../integrations/updates.js', () => ({ checkUpdates: async () => [] }))
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({ tenantId: 't', index: { syncPending: false }, root: '/tmp/.namzu' }),
	startConversation: async () => 'conv',
	requireWritableConversation: async () => {},
	appendMessages: async () => {},
	replaceConversation: async () => {},
	listRecent: async () => RECENT,
	loadConversation: async (_sessions: unknown, id: string) => {
		loadedConversationIds.push(id)
		return []
	},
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
			providerSummary: 'A Provider',
			modelSummary: 'model-default',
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
			compact: async () => null,
			resumeDurable: async () => {
				throw new Error('not used by the finite-choice test')
			},
			resumePaused: () => {
				throw new Error('resumePaused is not part of this test')
			},
			close: async () => {},
			send: async function* () {},
		}),
	}
})

const { App } = await import('../App.js')
const ctx: TuiContext = { cwd: '/w', version: '0.0.0-test' }
const mounted: Screen[] = []

afterEach(async () => {
	for (const screen of mounted.splice(0)) await screen.unmount()
})

async function waitUntil(
	_screen: Screen,
	predicate: () => boolean,
	timeoutMs?: number,
): Promise<void> {
	await vi.waitFor(() => expect(predicate()).toBe(true), timeoutMs)
}

function viewport(screen: Screen): string {
	return screen.viewport().join('\n')
}

it('pages to model boundaries while keeping the absolute id visible and selectable', async () => {
	const onSubmit = vi.fn()
	const screen = await renderToScreen(
		<Picker
			detected={DETECTED}
			onSubmit={onSubmit}
			onCancel={vi.fn()}
			describeModels={async () => MODELS}
		/>,
		{ cols: 100, rows: 14 },
	)
	mounted.push(screen)

	screen.press('\r')
	// The model step opens with its title while the listing is still on its way
	// ("Asking … what it has…"); keys pressed then move nothing, and the cursor
	// starts over when the listing lands. Wait for the count it brings.
	await waitUntil(screen, () => viewport(screen).includes('Choose a model'))
	await waitUntil(screen, () => viewport(screen).includes('/31'))
	screen.press('\x1b[6~')
	screen.press('\x1b[6~')
	screen.press('\x1b[F')
	screen.press('\x1b[H')
	screen.press('\x1b[F')
	screen.press('\x1b[5~')
	// Six keys can take more than one frame to reach the screen on a busy
	// machine: wait for the frame that shows where they land, not the next one.
	await waitUntil(screen, () => viewport(screen).includes('❯ 24. Model 23'))

	const output = viewport(screen)
	expect(output).toContain('❯ 24. Model 23')
	expect(output).toContain('24/31')
	expect(output).not.toContain('1. model-default')

	// Navigation and Enter may arrive in one terminal chunk. The applied id must
	// follow the synchronous cursor, not the React frame rendered above.
	screen.press('\x1b[H')
	screen.press('\x1b[6~')
	screen.press('\r')
	await waitUntil(screen, () => onSubmit.mock.calls.length === 1)
	expect(onSubmit.mock.calls[0]?.[0]).toEqual({ provider: 'openai', model: 'model-7' })
})

it('pages through App resume boundaries without selecting an offscreen conversation', async () => {
	loadedConversationIds.length = 0
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 100, rows: 16 })
	mounted.push(screen)
	await waitUntil(screen, () => screen.scrollback().join('\n').includes('model-default'))

	screen.press('/resume')
	await screen.waitForRender()
	screen.press('\r')
	await waitUntil(screen, () => viewport(screen).includes('Resume a conversation'))
	screen.press('\x1b[6~')
	screen.press('\x1b[6~')
	screen.press('\x1b[F')
	screen.press('\x1b[H')
	screen.press('\x1b[6~')
	await screen.waitForRender()

	const output = viewport(screen)
	expect(output).toContain('› Conversation 8')
	expect(output).toContain('8/30')
	expect(output).not.toContain('Conversation 30')

	screen.press('\x1b[6~')
	screen.press('\r')
	await waitUntil(screen, () => loadedConversationIds.length === 1)
	expect(loadedConversationIds).toEqual(['bbf21bec-b94c-46f4-9df0-abf70420d5ec'])
})
