/** Return steers the active turn; Tab remains a durable next-turn FIFO. */

import { InMemoryTaskStore, type Message } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Preferences } from '../../integrations/providers/index.js'
import type { SideRequest } from '../../integrations/small-model/side-model.js'
import type { UserCommand } from '../../user-commands/store.js'
import { genericPresenter } from '../__fixtures__/generic-presenter.js'
import type { AgentEvent, AgentSession, SendOptions } from '../agent.js'
import {
	initPrompt,
	kernelCommandDescriptors,
	matchSlashCommands,
	mergeHostCommands,
} from '../slashCommands.js'
import type { TuiContext } from '../types.js'
import { renderToScreen } from './support/screen.js'

const PREFS: Preferences = {
	version: 3,
	providers: [{ id: 'openai' }],
	subagents: { active: [] },
}
const image = { data: 'AAAA', mediaType: 'image/png' as const }

const sent: Message[][] = []
const sentOptions: SendOptions[] = []
const delivered: Message[][] = []
const sideRequests: SideRequest[] = []
let taskStore = new InMemoryTaskStore()
const { defaultEditor, discoveredUserCommands } = vi.hoisted(() => ({
	defaultEditor: vi.fn(),
	discoveredUserCommands: [] as UserCommand[],
}))

let releaseFirstTurn: () => void = () => {}
let firstTurnGate = Promise.resolve()
let drainFirstTurn = true

vi.mock('../../integrations/clipboard/image.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../integrations/clipboard/image.js')>()),
	readClipboardImage: () => ({ kind: 'image' as const, image }),
}))
vi.mock('../../integrations/trust/store.js', () => ({
	isTrusted: () => true,
	trustDir: () => {},
}))
vi.mock('../../integrations/updates.js', () => ({
	checkUpdates: async () => [],
}))
vi.mock('../external-editor.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../external-editor.js')>()
	return { ...actual, editDraftInExternalEditor: defaultEditor }
})
vi.mock('../../user-commands/store.js', () => ({
	discoverUserCommands: () => discoveredUserCommands,
}))
vi.mock('../mentions.js', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../mentions.js')>()
	return {
		...actual,
		listMentionableFiles: async () => ['src/app.ts', 'src/other.ts'],
	}
})
vi.mock('../../integrations/sessions/store.js', () => ({
	// The /resume and /abandon paths ask for the parked turn first; none here.
	activeConversationTurn: async () => undefined,
	openSessions: async () => ({
		tenantId: 'tenant',
	}),
	startConversation: async () => 'd5700245-2b3e-4529-b3fb-bf747e847ca0',
	requireWritableConversation: async () => {},
	listRecent: async () => [],
	loadConversation: async () => [],
}))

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
			sideModel: {
				route: async () => ({ providerId: 'provider', model: 'model', source: 'main' }),
				smallProvider: async () => undefined,
				ask: async (request) => {
					sideRequests.push(request)
					return 'Temporary answer'
				},
			},
			sandbox: { unconfined: true, enforced: [], required: [] },
			compact: async () => null,
			providerSummary: 'provider',
			modelSummary: 'model',
			reasoningEffortLevels: [],
			toolNames: () => [],
			presenter: genericPresenter,
			currentTaskStore: () => taskStore,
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
				throw new Error('resumePaused is not part of this test')
			},
			close: async () => {},
			promptExemptTools: () => [],
			send: async function* (messages, options): AsyncIterable<AgentEvent> {
				const turn = sent.length
				sent.push([...messages])
				sentOptions.push(options ?? {})
				yield {
					kind: 'delta',
					text: turn === 0 ? 'first answer\n\n' : 'queued answer\n\n',
				}
				if (turn === 0) await firstTurnGate
				const live = turn === 0 && !drainFirstTurn ? [] : (options?.inboundMessages?.() ?? [])
				delivered.push([...live])
				if (turn === 0 && live.length > 0) {
					options?.onConversationMessages?.([
						...messages,
						{ role: 'assistant', content: 'first answer', timestamp: 2 },
						...live,
						{ role: 'assistant', content: 'steered answer', timestamp: 4 },
					])
					yield { kind: 'delta', text: 'steered answer\n\n' }
				} else {
					options?.onConversationMessages?.([
						...messages,
						{ role: 'assistant', content: 'queued answer', timestamp: 6 },
					])
				}
				yield { kind: 'done', stopReason: 'end_turn' }
			},
		}),
	}
})

const { App } = await import('../App.js')

const ctx: TuiContext = { cwd: '/w', version: '0.0.0-test' }

async function waitUntil(
	screen: Awaited<ReturnType<typeof renderToScreen>>,
	predicate: () => boolean,
	message: string,
): Promise<void> {
	for (let attempt = 0; attempt < 120; attempt += 1) {
		await screen.waitForRender()
		if (predicate()) return
		await new Promise<void>((resolve) => setImmediate(resolve))
	}
	throw new Error(message)
}

async function typeAndPress(
	screen: Awaited<ReturnType<typeof renderToScreen>>,
	text: string,
	key: string,
): Promise<void> {
	screen.press(text)
	await screen.waitForRender()
	screen.press(key)
	await screen.waitForRender()
}

beforeEach(() => {
	sent.length = 0
	sentOptions.length = 0
	delivered.length = 0
	sideRequests.length = 0
	taskStore = new InMemoryTaskStore()
	discoveredUserCommands.length = 0
	defaultEditor.mockReset().mockResolvedValue('edited by configured host editor')
	drainFirstTurn = true
	firstTurnGate = new Promise<void>((resolve) => {
		releaseFirstTurn = resolve
	})
})

afterEach(() => {
	releaseFirstTurn()
	vi.restoreAllMocks()
})

it('opens a side chat during a main reply, keeps follow-ups there, and discards it on Esc', async () => {
	const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
	const visible = (text: string) => screen.viewport().some((line) => line.includes(text))
	try {
		await waitUntil(screen, () => visible('Type a message'), 'App never became ready')
		await typeAndPress(screen, 'main prompt', '\r')
		await waitUntil(screen, () => sent.length === 1, 'the main turn did not start')
		await typeAndPress(screen, '/btw private question', '\r')
		await waitUntil(screen, () => visible('Temporary answer'), 'side reply was not rendered')
		expect(visible('Temporary side chat')).toBe(true)
		await typeAndPress(screen, 'private follow-up', '\r')
		await waitUntil(screen, () => sideRequests.length === 2, 'follow-up never reached the model')
		expect(sideRequests[1]?.body).toContain('Person: private question')
		expect(sideRequests[1]?.body).toContain('Namzu: Temporary answer')
		// Ink waits briefly to distinguish a standalone Esc from an escape sequence.
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
		try {
			screen.press('\x1b')
			await screen.waitForRender()
			await vi.advanceTimersByTimeAsync(20)
		} finally {
			vi.useRealTimers()
		}
		await screen.waitForRender()
		expect(visible('Temporary side chat')).toBe(false)
		expect(visible('private question')).toBe(false)
		expect(visible('private follow-up')).toBe(false)
		expect(sent).toHaveLength(1)
		expect(sentOptions[0]?.signal?.aborted).not.toBe(true)
		releaseFirstTurn()
	} finally {
		await screen.unmount()
	}
})

describe('the two composer destinations', () => {
	it('suggests an example on the first prompt only, and then asks for a message plainly', async () => {
		const screen = await renderToScreen(<App ctx={ctx} examplePrompts />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => /❯ Try ".+"/.test(screen.viewport().join('\n')),
				'the first prompt never suggested an example',
			)
			expect(screen.viewport().join('\n')).not.toContain('Type a message')
			screen.press('hello')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'the first turn did not start')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Type a message'),
				'the plain placeholder did not return',
			)
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('submits the exact cursor-edited draft through App', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('helo')
			await screen.waitForRender()
			screen.press('\x1b[D')
			await screen.waitForRender()
			screen.press('l')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'cursor-edited turn did not start')

			expect(sent[0]?.at(-1)).toMatchObject({ role: 'user', content: 'hello' })
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('submits an authored multiline draft rather than turning its newline into a paste', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('first')
			screen.press('\n')
			screen.press('second')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'multiline turn did not start')

			expect(sent[0]?.at(-1)).toMatchObject({ role: 'user', content: 'first\nsecond' })
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('searches prior App submissions and sends the selected prompt', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'fix alpha', '\r')
			await waitUntil(screen, () => sent.length === 1, 'first history turn did not start')
			releaseFirstTurn()
			await waitUntil(screen, () => delivered.length === 1, 'first history turn did not settle')

			screen.press('fix')
			screen.press('\x12')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('history “fix” · 1/1')),
				'App did not expose the history selection',
			)
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 2, 'selected history prompt did not start')

			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'fix alpha' })
		} finally {
			await screen.unmount()
		}
	})

	it('runs a slash command beyond the visible window from one input burst', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('/')
			const toolsIndex = matchSlashCommands('/', []).findIndex((command) => command.name === 'cost')
			expect(toolsIndex).toBeGreaterThan(5)
			for (let index = 0; index < toolsIndex; index += 1) screen.press('\x1b[B')
			screen.press('\r')
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('No usage reported yet')),
				'burst-selected /cost command never reached App',
			)

			expect(sent).toHaveLength(0)
		} finally {
			await screen.unmount()
		}
	})

	it('opens a tall command palette with /help and dispatches its selected command', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 40,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('/help')
			screen.press('\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Choose a command')),
				'/help did not reach the command palette',
			)

			const commands = mergeHostCommands(kernelCommandDescriptors())
			// A 40-row terminal has room for twelve command rows. The twelfth exact
			// label distinguishes this from the old seven-row finite overlay.
			const twelfth = commands[11]
			expect(twelfth).toBeDefined()
			expect(screen.viewport().some((line) => line.includes(`/${twelfth?.name}`))).toBe(true)

			screen.press('tasks')
			await screen.waitForRender()
			screen.press('\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('No tasks currently running')),
				'the command selected from /help never re-entered App dispatch',
			)
			expect(sent).toHaveLength(0)
		} finally {
			await screen.unmount()
		}
	})

	it('keeps a refused project command visible without dispatching its colliding builtin', async () => {
		discoveredUserCommands.push({
			name: 'tools',
			description: 'project-owned collision',
			template: '',
			path: '/w/.namzu/commands/tools.md',
			source: 'project',
			problem: '"/tools" is a built-in command, so this file is not used.',
		})
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 40,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('/help')
			screen.press('\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Choose a command')),
				'/help did not reach the command palette',
			)
			screen.press('tools built-in')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('"/tools" is a built-in command')
			screen.press('\r')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('Choose a command')
			expect(screen.viewport().join('\n')).toContain('0/1')
			expect(screen.scrollback().join('\n')).not.toContain('No tools registered yet')
			expect(sent).toHaveLength(0)
		} finally {
			await screen.unmount()
		}
	})

	it('keeps unavailable feedback discoverable without opening or applying a rating', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, '/help', '\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Choose a command')),
				'Help picker did not open',
			)
			screen.press('feedback')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain(
				'Nothing to rate yet. Wait for an assistant answer.',
			)
			expect(screen.viewport().join('\n')).toContain('0/1')
			screen.press('\r')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('Choose a command')
			expect(screen.viewport().join('\n')).not.toContain('Rate the last answer')
			expect(sent).toHaveLength(0)
		} finally {
			await screen.unmount()
		}
	})

	it('turns /mention into the session-owned selectable project-file menu', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('@')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('› @src/app.ts')),
				'typing @ did not show the hydrated project files',
			)

			screen.press('\x1b[B')
			screen.press('\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('@src/other.ts ▏')),
				'the selected project file was not restored into the composer',
			)
			expect(sent).toHaveLength(0)
		} finally {
			await screen.unmount()
		}
	})

	it('drains Return into the active SDK turn and keeps Tab for the following turn', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'start here', '\r')
			await waitUntil(screen, () => sent.length === 1, 'first turn did not start')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('first answer')),
				'first streamed answer never reached the viewport',
			)
			const bannerRow = screen.viewport().findIndex((line) => line.includes('Namzu v'))
			const firstPromptRow = screen.viewport().findIndex((line) => line.includes('start here'))
			expect(bannerRow, 'the banner is not on screen').toBeGreaterThanOrEqual(0)
			expect(
				firstPromptRow,
				`the submitted prompt did not flow down from the banner:\n${screen.viewport().join('\n')}`,
			).toBeGreaterThan(bannerRow)
			expect(firstPromptRow).toBeLessThan(14)
			const composerRow = screen.viewport().findIndex((line) => line.includes('Type a message'))
			expect(composerRow).toBeGreaterThan(firstPromptRow)
			expect(screen.viewport().join('\n')).not.toContain('enter queue')

			// Alt+V belongs to clipboard attachment, independently of computer-use.
			screen.press('\x1bv')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('enter queue'),
				'active-turn controls did not appear for an attached image draft',
			)
			await typeAndPress(screen, 'also inspect this', '\r')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('also inspect this [1 attachment]')),
				'live-input preview never appeared',
			)
			expect(delivered).toEqual([])
			expect(screen.viewport().join('\n')).toContain('also inspect this [1 attachment]')

			await typeAndPress(screen, 'then do this', '\t')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('❯ then do this')),
				'Tab submission never entered the next-turn queue',
			)
			expect(screen.viewport().join('\n')).toContain('ctrl+x ctrl+s to send now')
			expect(screen.viewport().join('\n')).toContain('Press up to edit queued messages')

			// Pending rows, then their hint, then the working row, then the input frame.
			const rows = screen.viewport()
			const rowOf = (needle: string) =>
				rows.findIndex((line) =>
					needle === 'Working' ? /Working|Writing|Thinking/u.test(line) : line.includes(needle),
				)
			expect(rowOf('also inspect this')).toBeGreaterThanOrEqual(0)
			expect(rowOf('also inspect this')).toBeLessThan(rowOf('then do this'))
			expect(rowOf('then do this')).toBeLessThan(rowOf('ctrl+x ctrl+s to send now'))
			expect(rowOf('ctrl+x ctrl+s to send now')).toBeLessThan(rowOf('Working'))
			expect(rowOf('Working')).toBeLessThan(rowOf('Press up to edit queued messages'))

			releaseFirstTurn()
			await waitUntil(screen, () => delivered[0]?.length === 1, 'SDK never drained the live input')
			await waitUntil(screen, () => sent.length === 2, 'Tab-queued turn never started')

			expect(sentOptions[0]?.inboundMessages).toBeTypeOf('function')
			expect(delivered[0]).toMatchObject([
				{ role: 'user', content: '[Image #1]also inspect this', attachments: [image] },
			])
			expect(sent[1]?.map((message) => [message.role, message.content])).toEqual([
				['user', 'start here'],
				['assistant', 'first answer'],
				['user', '[Image #1]also inspect this'],
				['assistant', 'steered answer'],
				['user', 'then do this'],
			])
			expect(
				sent[1]?.find(
					(message) => message.role === 'user' && message.content === '[Image #1]also inspect this',
				),
			).toMatchObject({ attachments: [image] })
			// The steered message is recorded by the kernel's turn recorder; what
			// App owns is that the next turn's history carries it, asserted above.

			const transcript = screen.scrollback().join('\n')
			expect(transcript.indexOf('first answer')).toBeLessThan(
				transcript.indexOf('also inspect this'),
			)
			expect(transcript.indexOf('also inspect this')).toBeLessThan(
				transcript.indexOf('steered answer'),
			)
		} finally {
			await screen.unmount()
		}
	})

	it('wakes the active turn without draining its input and removes cancelled waiters', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'start delegated work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'first turn did not start')
			const waitForInbound = sentOptions[0]?.waitForInbound
			expect(waitForInbound).toBeTypeOf('function')
			if (!waitForInbound) throw new Error('App did not supply the input wake callback')

			const cancelled = new AbortController()
			const removeCancelledListener = vi.spyOn(cancelled.signal, 'removeEventListener')
			const cancelledWait = waitForInbound(cancelled.signal)
			const cancellation = new Error('delegated wait cancelled')
			const rejected = expect(cancelledWait).rejects.toBe(cancellation)
			cancelled.abort(cancellation)
			await rejected
			expect(removeCancelledListener).toHaveBeenCalledTimes(1)
			expect(removeCancelledListener).toHaveBeenCalledWith('abort', expect.any(Function))

			const active = new AbortController()
			const removeActiveListener = vi.spyOn(active.signal, 'removeEventListener')
			let woke = false
			const wake = waitForInbound(active.signal).then(() => {
				woke = true
			})
			await screen.waitForRender()
			expect(woke).toBe(false)
			await typeAndPress(screen, 'also inspect the new evidence', '\r')
			await waitUntil(screen, () => woke, 'Return did not wake the waiting active turn')
			await wake
			expect(removeActiveListener).toHaveBeenCalledTimes(1)
			expect(removeCancelledListener).toHaveBeenCalledTimes(1)
			expect(delivered).toEqual([])
			expect(sent).toHaveLength(1)
			expect(screen.viewport().join('\n')).toContain('also inspect the new evidence')

			// Readiness remains true until the provider boundary asks for the messages.
			await expect(waitForInbound(new AbortController().signal)).resolves.toBeUndefined()
			expect(delivered).toEqual([])
			releaseFirstTurn()
			await waitUntil(screen, () => delivered.length === 1, 'provider boundary never drained input')
			expect(delivered[0]).toMatchObject([
				{ role: 'user', content: 'also inspect the new evidence' },
			])
			expect(sent).toHaveLength(1)
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('requeues an undrained steer at its original position relative to Tab input', async () => {
		drainFirstTurn = false
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active', '\r')
			await waitUntil(screen, () => sent.length === 1, 'first turn did not start')

			// This Return happened before the Tab submission. If the first turn ends
			// without asking the SDK for live input, that chronology must survive the
			// fallback into the ordinary FIFO.
			await typeAndPress(screen, 'return-first', '\r')
			await typeAndPress(screen, 'tab-second', '\t')
			releaseFirstTurn()

			await waitUntil(screen, () => sent.length === 3, 'fallback queue did not drain')
			expect(sent[1]?.at(-1)).toMatchObject({
				role: 'user',
				content: 'return-first',
			})
			expect(sent[2]?.at(-1)).toMatchObject({
				role: 'user',
				content: 'tab-second',
			})
		} finally {
			await screen.unmount()
		}
	})

	it('keeps an undrained steer ahead of a replacement for a recalled earlier Tab message', async () => {
		drainFirstTurn = false
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Type a message'),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'queued A', '\t')
			await typeAndPress(screen, 'steer S', '\r')
			screen.press('\x1b[1;3A')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('❯ queued A'),
				'earlier queued item was not recalled',
			)
			screen.press('\x15') // Ctrl+U clears the recalled draft.
			await screen.waitForRender()
			await typeAndPress(screen, 'queued B', '\t')
			releaseFirstTurn()
			await waitUntil(screen, () => sent.length === 3, 'undelivered input was not requeued')
			expect(sent.slice(1).map((messages) => messages.at(-1)?.content)).toEqual([
				'steer S',
				'queued B',
			])
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('recalls the newest queued prompt with its image without overwriting a live draft', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'older queued', '\t')
			screen.press('\x1bv')
			await screen.waitForRender()
			await typeAndPress(screen, 'newer queued', '\t')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('newer queued'),
				'queued preview did not appear',
			)

			screen.press(' ')
			screen.press(' ')
			await screen.waitForRender()
			screen.press('\x1b[1;3A')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('newer queued')
			// The queued message names its image in the queue; the composer holds none.
			expect(
				screen
					.viewport()
					.join('\n')
					.match(/Image #1/g),
			).toHaveLength(1)
			screen.press('\x15')
			await screen.waitForRender()

			screen.press('\x1bv')
			await screen.waitForRender()
			screen.press('\x1b[1;3A')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('Image #1')
			expect(screen.viewport().join('\n')).toContain('newer queued')
			screen.press('\x7f') // Remove this draft-only image, leaving the queued one intact.
			await screen.waitForRender()

			screen.press('keep this draft')
			await screen.waitForRender()
			screen.press('\x1b[1;3A') // Alt+Up
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('keep this draft')
			expect(screen.viewport().join('\n')).toContain('newer queued')
			expect(screen.scrollback().join('\n')).toContain(
				'Send or clear the current draft before recalling a queued message.',
			)

			screen.press('\x15') // Clear this one-line draft without sending it.
			await screen.waitForRender()
			// Both key events arrive before React can restore the first recalled
			// draft. The second must not pop the older FIFO entry as well.
			screen.press('\x1b[1;3A')
			screen.press('\x1b[1;3A')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Image #1'),
				'queued attachment was not restored to the composer',
			)
			expect(screen.viewport().join('\n')).toContain('newer queued')
			expect(screen.viewport().join('\n')).toContain('older queued')
			expect(screen.viewport().join('\n')).not.toContain('keep this draft')
			expect(sent).toHaveLength(1)

			// Sending the restored draft back to the queue must preserve FIFO and
			// the image bytes; recall itself must not start a model turn.
			screen.press('\t')
			await screen.waitForRender()
			releaseFirstTurn()
			await waitUntil(screen, () => sent.length === 3, 'queued prompts never ran')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'older queued' })
			expect(sent[2]?.at(-1)).toMatchObject({
				role: 'user',
				content: '[Image #1]newer queued',
				attachments: [image],
			})
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('keeps typing that arrives immediately after Alt+Up and submits the restored image', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Type a message'),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			screen.press('\x1bv')
			await screen.waitForRender()
			await typeAndPress(screen, 'queued text', '\t')
			screen.press('\x1b[1;3A')
			screen.press(' suffix')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('queued text suffix'),
				'typing after recall was lost',
			)
			screen.press('\r')
			releaseFirstTurn()
			await waitUntil(
				screen,
				() => delivered[0]?.length === 1,
				'the recalled steer was not delivered',
			)
			expect(delivered[0]?.[0]).toMatchObject({
				role: 'user',
				content: '[Image #1]queued text suffix',
				attachments: [image],
			})
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('keeps a new paste chip when Alt+Up arrives before a render', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		const pasted = 'first pasted line\nsecond pasted line\nthird\nfourth'
		try {
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Type a message'),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'queued original', '\t')
			screen.press(`\x1b[200~${pasted}\x1b[201~`)
			screen.press('\x1b[1;3A')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('Pasted text #1')
			expect(screen.viewport().join('\n')).toContain('queued original')
			screen.press('\r')
			releaseFirstTurn()
			await waitUntil(screen, () => delivered[0]?.length === 1, 'the paste was not steered')
			expect(delivered[0]?.[0]).toMatchObject({ role: 'user', content: pasted })
			await waitUntil(screen, () => sent.length === 2, 'the queued prompt was lost')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'queued original' })
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('recalls a queued slash command as typed while keeping its model prompt expanded', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Type a message'),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, '/init ', '\t')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('❯ /init'),
				'the authored command was not previewed',
			)
			screen.press('\x1b[1;3A')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('❯ /init'),
				'the authored command was not recalled',
			)
			screen.press(' ')
			screen.press('\t')
			releaseFirstTurn()
			await waitUntil(screen, () => sent.length === 2, 'the recalled command did not run')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: initPrompt([]) })
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('Esc on an empty box takes every waiting message back and the reply goes on; a second Esc stops it', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			screen.press('\x1bv')
			await screen.waitForRender()
			await typeAndPress(screen, 'interrupt with image', '\r')
			await typeAndPress(screen, 'after interruption', '\t')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('❯ after interruption'),
				'pending next-turn input was not visible',
			)

			// Kitty's complete Esc sequence has no terminal ambiguity delay.
			screen.press('\x1b[27u')
			await waitUntil(
				screen,
				() => !screen.viewport().join('\n').includes('Queued · ctrl+x'),
				'Esc did not take the waiting messages back',
			)
			const taken = screen.viewport().join('\n')
			expect(taken).toContain('interrupt with image')
			expect(taken).not.toContain('ctrl+x ctrl+s to send now')
			expect(screen.scrollback().join('\n')).not.toContain('Interrupted')
			// The box holds them in the order they were sent, one per line.
			expect(taken.indexOf('interrupt with image')).toBeLessThan(
				taken.indexOf('after interruption'),
			)

			screen.press('\x1b[27u')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'a second Esc did not interrupt the active turn',
			)
			releaseFirstTurn()
			await screen.waitForRender()
			// Nothing waiting was left to run: the reply stopped and the box kept the text.
			expect(sent).toHaveLength(1)
			expect(delivered[0]).toEqual([])
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('send-now with a slash command in the box runs the command and leaves the reply alone', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'waiting message', '\t')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Queued · ctrl+x'),
				'the waiting row never appeared',
			)
			await typeAndPress(screen, '/help', '')
			screen.press('\x18')
			screen.press('\x13')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('Choose a command'),
				'the command did not run',
			)
			expect(screen.scrollback().join('\n')).not.toContain('Interrupted')
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('Up on an empty box takes every waiting message into the box, one per line, and sends none', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'first steer', '\r')
			await typeAndPress(screen, 'second queued', '\t')
			await typeAndPress(screen, 'third steer', '\r')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('⎿  Queued · ctrl+x ctrl+s to send now'),
				'the waiting rows and their hint never appeared',
			)

			screen.press('\x1b[A')
			await waitUntil(
				screen,
				() => !screen.viewport().join('\n').includes('Queued · ctrl+x'),
				'Up did not empty the waiting list',
			)
			const view = screen.viewport().join('\n')
			const at = (needle: string) => view.indexOf(needle)
			expect(at('first steer')).toBeGreaterThanOrEqual(0)
			expect(at('first steer')).toBeLessThan(at('second queued'))
			expect(at('second queued')).toBeLessThan(at('third steer'))

			// Up with text in the box is the cursor and history again, not the queue.
			screen.press('\x1b[A')
			await screen.waitForRender()
			releaseFirstTurn()
			await screen.waitForRender()
			// Nothing was sent: the reply ended with nothing delivered and no second turn.
			expect(delivered[0]).toEqual([])
			expect(sent).toHaveLength(1)
			// The same text sends as one message when Enter is pressed.
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 2, 'the taken-back text never sent')
			expect(sent[1]?.at(-1)?.content).toBe('first steer\nsecond queued\nthird steer')
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('ctrl+x ctrl+s with text in the box sends that text now, after the waiting steer', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'earlier steer', '\r')
			screen.press('urgent text')
			await screen.waitForRender()
			screen.press('\x18')
			screen.press('\x13')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'the chord did not interrupt the active turn',
			)
			releaseFirstTurn()
			await waitUntil(screen, () => sent.length === 3, 'the sent-now messages never ran')
			expect(sent.slice(1).map((messages) => messages.at(-1)?.content)).toEqual([
				'earlier steer',
				'urgent text',
			])
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('ctrl+x ctrl+s sends a waiting steer now, as Esc does', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'do this instead', '\r')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('ctrl+x ctrl+s to send now'),
				'the send-now hint never appeared',
			)
			screen.press('\x18')
			screen.press('\x13')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'the chord did not interrupt the active turn',
			)
			releaseFirstTurn()
			await waitUntil(screen, () => sent.length === 2, 'the steer never started its own turn')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'do this instead' })
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('a lone ctrl+s is still the history search, not send-now', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'waiting steer', '\r')
			screen.press('\x13')
			await screen.waitForRender()
			expect(screen.scrollback().join('\n')).not.toContain('Interrupted')
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('Esc without a steer holds queued input so it can be recalled instead of lost', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'keep after stop', '\t')
			// With the box empty Esc takes the queue back; a draft makes it stop the reply.
			screen.press('x')
			await screen.waitForRender()
			screen.press('\x1b[27u')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'Esc did not interrupt the active turn',
			)
			releaseFirstTurn()
			await waitUntil(screen, () => delivered.length === 1, 'interrupted turn never settled')
			expect(sent).toHaveLength(1)
			expect(screen.viewport().join('\n')).toContain('keep after stop')

			screen.press('\x15')
			await screen.waitForRender()
			screen.press('\x1b[1;3A')
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('❯ keep after stop')),
				'queued input was not recalled',
			)
			expect(sent).toHaveLength(1)
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 2, 'recalled input never started')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'keep after stop' })
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('a fresh Enter after Esc runs before the held next-turn queue', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'held follow-up', '\t')
			screen.press('x')
			await screen.waitForRender()
			screen.press('\x1b[27u')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'Esc did not interrupt the active turn',
			)
			releaseFirstTurn()
			await waitUntil(screen, () => delivered.length === 1, 'interrupted turn never settled')
			expect(sent).toHaveLength(1)
			screen.press('\x15')
			await screen.waitForRender()
			await typeAndPress(screen, 'urgent new instruction', '\r')
			await waitUntil(screen, () => sent.length === 3, 'fresh instruction and held queue never ran')
			expect(sent.slice(1).map((messages) => messages.at(-1)?.content)).toEqual([
				'urgent new instruction',
				'held follow-up',
			])
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})

	it('releasing the last held queue item by recall lets a Tab resubmission run', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, { cols: 110, rows: 28 })
		try {
			await waitUntil(
				screen,
				() => screen.viewport().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active work', '\r')
			await waitUntil(screen, () => sent.length === 1, 'active turn did not start')
			await typeAndPress(screen, 'revise after stop', '\t')
			screen.press('x')
			await screen.waitForRender()
			screen.press('\x1b[27u')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Interrupted'),
				'Esc did not interrupt',
			)
			releaseFirstTurn()
			await waitUntil(screen, () => delivered.length === 1, 'interrupted turn never settled')
			screen.press('\x15')
			await screen.waitForRender()
			screen.press('\x1b[1;3A')
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('❯ revise after stop'),
				'recall did not restore the draft',
			)
			screen.press('\t')
			await waitUntil(screen, () => sent.length === 2, 'the resubmitted prompt remained held')
			expect(sent[1]?.at(-1)).toMatchObject({ role: 'user', content: 'revise after stop' })
		} finally {
			releaseFirstTurn()
			await screen.unmount()
		}
	})
})

describe('the external draft editor', () => {
	it('uses the configured host editor through the production App default', async () => {
		const screen = await renderToScreen(<App ctx={ctx} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('original draft')
			await screen.waitForRender()
			screen.press('\x07')
			await waitUntil(
				screen,
				() => defaultEditor.mock.calls.length === 1,
				'the production editor adapter was not reached',
			)

			expect(defaultEditor.mock.calls[0]?.[0]).toBe('original draft')
			expect(defaultEditor.mock.calls[0]?.[1]).toMatchObject({ cwd: '/w' })
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('edited by configured host editor'),
				'the configured editor result did not return',
			)
			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'the configured editor draft was not sent')
			expect(sent[0]?.at(-1)).toMatchObject({
				role: 'user',
				content: 'edited by configured host editor',
			})
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('releases raw input, replaces the text draft, and returns control to the composer', async () => {
		const pasted = 'p'.repeat(801)
		let releaseEditor = () => {}
		const editorGate = new Promise<void>((resolve) => {
			releaseEditor = resolve
		})
		let rawWhileEditorStarted: boolean | undefined
		const editor = vi.fn(async ({ seed }: { readonly seed: string }) => {
			rawWhileEditorStarted = screen.rawMode()
			await editorGate
			return 'edited\nfrom host\n'
		})
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			expect(screen.rawMode()).toBe(true)
			screen.press('first')
			screen.press('\n')
			screen.press('second')
			// A bracketed paste: long, one line, and marked by the terminal as a
			// paste, so it is held as a chip. (Unmarked type-ahead of the same
			// length is typed text — see composer-bracketed-paste.test.tsx.)
			screen.press(`\x1b[200~${pasted}\x1b[201~`)
			screen.press('\x16')
			await screen.waitForRender()
			expect(screen.viewport().join('\n')).toContain('Image #1')
			screen.press('\x07')
			await waitUntil(
				screen,
				() => editor.mock.calls.length === 1,
				'Ctrl+G did not open the editor',
			)

			expect(editor.mock.calls[0]?.[0]).toMatchObject({
				seed: `first\nsecond${pasted} [Image #1]`,
				cwd: '/w',
			})
			expect(rawWhileEditorStarted).toBe(false)
			screen.press('must not enter the draft')
			releaseEditor()
			await waitUntil(
				screen,
				() => screen.viewport().join('\n').includes('edited'),
				'the edited draft did not return to the composer',
			)
			expect(screen.rawMode()).toBe(true)

			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'the edited draft was not submitted')
			expect(sent[0]?.at(-1)).toMatchObject({
				role: 'user',
				content: 'edited\nfrom host [Image #1]',
				attachments: [image],
			})
			expect(sent[0]?.at(-1)?.content).not.toContain('must not enter')
			releaseFirstTurn()
		} finally {
			releaseEditor()
			await screen.unmount()
		}
	})

	it('keeps the original draft and reports a failed editor', async () => {
		const editor = vi.fn(async () => {
			throw new Error('editor refused the file')
		})
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			screen.press('keep this draft')
			await screen.waitForRender()
			screen.press('\x07')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('Cannot open your editor'),
				'the editor failure was not reported',
			)
			expect(screen.viewport().join('\n')).toContain('keep this draft')
			expect(screen.rawMode()).toBe(true)

			screen.press('\r')
			await waitUntil(screen, () => sent.length === 1, 'the preserved draft was not submitted')
			expect(sent[0]?.at(-1)).toMatchObject({ role: 'user', content: 'keep this draft' })
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('refuses to hand the terminal away while a model turn can still repaint it', async () => {
		const editor = vi.fn(async () => 'should not run')
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		try {
			await waitUntil(
				screen,
				() => screen.scrollback().some((line) => line.includes('Type a message')),
				'App never became ready',
			)
			await typeAndPress(screen, 'active turn', '\r')
			await waitUntil(screen, () => sent.length === 1, 'the active turn did not start')
			screen.press('draft while active')
			await screen.waitForRender()
			screen.press('\x07')
			await waitUntil(
				screen,
				() => screen.scrollback().join('\n').includes('wait for the current reply'),
				'the unstable editor admission was not refused',
			)

			expect(editor).not.toHaveBeenCalled()
			expect(screen.viewport().join('\n')).toContain('draft while active')
			releaseFirstTurn()
		} finally {
			await screen.unmount()
		}
	})

	it('withdraws the host editor when the terminal session closes', async () => {
		let editorSignal: AbortSignal | undefined
		const editor = vi.fn(
			({ signal }: { readonly signal: AbortSignal }) =>
				new Promise<string>((_resolve, reject) => {
					editorSignal = signal
					signal.addEventListener('abort', () => reject(signal.reason), { once: true })
				}),
		)
		const screen = await renderToScreen(<App ctx={ctx} externalEditor={editor} />, {
			cols: 110,
			rows: 28,
		})
		await waitUntil(
			screen,
			() => screen.scrollback().some((line) => line.includes('Type a message')),
			'App never became ready',
		)
		screen.press('\x07')
		await waitUntil(screen, () => editor.mock.calls.length === 1, 'Ctrl+G did not open the editor')

		await screen.unmount()

		expect(editorSignal?.aborted).toBe(true)
		expect(editorSignal?.reason).toMatchObject({ message: 'the terminal session closed' })
	})
})
