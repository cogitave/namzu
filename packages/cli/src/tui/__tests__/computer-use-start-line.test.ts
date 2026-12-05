/**
 * What the start line says about computer use, and what a run with nobody to ask does with it.
 *
 * Drives the real `createAgentSession` over a fake desktop host. The line used to say
 * "computer-use no" for three different states (the setting is off, the host never offers it, the
 * desktop did not start); it now names each. A host with `computerUseUnattended` mounts the tool
 * when the setting is on, and anything that needs a person is refused at once, in plain words.
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ComputerUseBackendNotice } from '@namzu/computer-use'
import { type LogRecord, ToolManager, type Toolset } from '@namzu/sdk'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { HOSTS, capabilityOptionsFromConfig } from '../../config/session-options.js'
import type { DetectedProvider, Preferences } from '../../integrations/providers/index.js'
import { installCliLogging } from '../../logging.js'
import { SCREEN_NEEDS_PERSON } from '../computer-use-screen-approval.js'

const desktop = vi.hoisted(() => ({
	failInitialize: false,
	fallbackReason: undefined as string | undefined,
	started: 0,
	approvers: [] as Array<(subject: { app: string }, signal?: AbortSignal) => Promise<unknown>>,
}))

vi.mock('@namzu/computer-use', () => ({
	SubprocessComputerUseHost: class {
		readonly id = 'test-desktop'
		readonly capabilities = {
			displayServer: 'win32' as const,
			screenshot: true,
			mouse: true,
			keyboard: true,
			cursorPosition: true,
			clipboard: true,
			windowCapture: false,
			windows: false,
		}
		constructor(
			private readonly options?: {
				onBackend?: (notice: ComputerUseBackendNotice) => void
				foreground?: {
					approve?: (subject: { app: string }, signal?: AbortSignal) => Promise<unknown>
				}
			},
		) {
			if (options?.foreground?.approve) desktop.approvers.push(options.foreground.approve)
		}
		async initialize() {
			desktop.started += 1
			if (desktop.failInitialize) throw new Error('no display answered')
			this.options?.onBackend?.({
				backend: desktop.fallbackReason ? 'powershell' : 'cua-driver',
				...(desktop.fallbackReason ? { fallbackReason: desktop.fallbackReason } : {}),
				capabilities: { windowInput: false, uiTree: false, regionCapture: false },
			})
		}
		async dispose() {}
		execute = vi.fn()
		getDisplayGeometry = vi.fn()
	},
}))

let queryToolNames: readonly string[] = []
let queryPrompt = ''
vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: { toolsets: readonly Toolset[]; systemPrompt?: string }) => {
			queryPrompt = params.systemPrompt ?? ''
			const manager = new ToolManager({ toolsets: params.toolsets, messages: () => [] })
			queryToolNames = manager.toLLMTools().map((tool) => tool.function.name)
			return (async function* () {})()
		},
	}
})

vi.mock('../../integrations/subagents/runtime.js', () => ({
	createSubagentRuntime: async () => ({
		gatewayForTurn: async () => ({}) as never,
		completionInboxForTurn: async () => new (await import('@namzu/sdk')).CompletionInbox(),
		releaseTurn: async () => {},
		liveChildSessionIds: () => new Set<string>(),
		agentTool: {
			name: 'Agent',
			description: 'stub',
			inputSchema: { type: 'object', properties: {} },
			modelInputSchema: { type: 'object', properties: {}, additionalProperties: false },
			execute: async () => ({ success: true, output: '' }),
		},
		waitForTaskTool: {
			name: 'wait_for_task',
			description: 'stub',
			inputSchema: { type: 'object', properties: {} },
			modelInputSchema: { type: 'object', properties: {}, additionalProperties: false },
			execute: async () => ({ success: true, output: '' }),
		},
		allowedAgentIds: [],
	}),
}))

let workDir = ''
const open: Array<{ close(): Promise<void> }> = []

beforeEach(() => {
	workDir = mkdtempSync(join(tmpdir(), 'namzu-cu-start-'))
	queryToolNames = []
	queryPrompt = ''
	desktop.failInitialize = false
	desktop.fallbackReason = undefined
	desktop.started = 0
	desktop.approvers = []
})

afterEach(async () => {
	for (const session of open.splice(0)) await session.close()
	removeTempDir(workDir)
})

const prefs = {
	version: 3,
	providers: [{ id: 'anthropic' }],
	subagents: { active: [] },
} as Preferences

const detected = [
	{
		entry: {
			id: 'anthropic',
			label: 'Anthropic',
			defaultModel: 'claude-sonnet-4-5',
			requiresApiKey: true,
			envVars: ['ANTHROPIC_API_KEY'],
		},
		source: { kind: 'env', envName: 'ANTHROPIC_API_KEY' },
		apiKey: 'not-a-real-key',
		alternatives: [],
	},
] as unknown as DetectedProvider[]

/** The line the session says at start about every optional capability, computer use among them. */
async function startLine(options: {
	enableComputerUse?: boolean
	computerUseSwitch?: () => boolean
	computerUseUnattended?: boolean
}): Promise<{ line: string; tools: readonly string[]; session: Awaited<ReturnType<typeof make>> }> {
	const records: LogRecord[] = []
	installCliLogging({ emit: (record) => records.push(record) }, 'debug')
	const session = await make(options)
	for await (const _ of session.send([{ role: 'user', content: 'hello' } as never])) {
		// drain into the mocked query boundary
	}
	const summary = records.find(
		(record) => record.eventName === 'namzu.capability.detected' && record.severityText === 'info',
	)
	const line = String(summary?.body ?? '')
	const part = line.split(' · ').find((word) => word.startsWith('computer-use'))
	return { line: part ?? line, tools: queryToolNames, session }
}

async function make(options: {
	enableComputerUse?: boolean
	computerUseSwitch?: () => boolean
	computerUseUnattended?: boolean
}) {
	const { createAgentSession } = await import('../agent.js')
	const session = await createAgentSession(prefs, detected, {
		toolLoading: 'eager',
		cwd: workDir,
		...options,
	})
	open.push(session)
	return session
}

describe('the start line names the real state of computer use', () => {
	it('says off when the setting is off, the default: no tool, and the desktop is never started', async () => {
		const seen = await startLine({ enableComputerUse: true, computerUseSwitch: () => false })
		expect(seen.line).toBe('computer-use off')
		expect(seen.tools).not.toContain('computer_use')
		expect(desktop.started).toBe(0)
	})

	it('says off for the terminal app with the default configuration', async () => {
		const seen = await startLine(capabilityOptionsFromConfig({}, HOSTS.terminal))
		expect(seen.line).toBe('computer-use off')
		expect(seen.tools).not.toContain('computer_use')
	})

	it('says on, with the tool mounted, when the setting is on in a run with nobody to ask', async () => {
		const seen = await startLine({
			enableComputerUse: true,
			computerUseSwitch: () => true,
			computerUseUnattended: true,
		})
		expect(seen.line).toBe('computer-use on')
		expect(seen.tools).toContain('computer_use')
		expect(desktop.started).toBe(1)
	})

	it.each([undefined, 'Pinned build was missing'])(
		'tells the terminal only about fallback %s',
		async (reason) => {
			desktop.fallbackReason = reason
			const { session } = await startLine({
				enableComputerUse: true,
				computerUseSwitch: () => true,
			})
			expect(
				session.configNotices.filter((notice) => notice.startsWith('Computer use is using')),
			).toEqual(reason ? [`Computer use is using powershell. ${reason}`] : [])
		},
	)

	it('says unavailable, with the reason, when the setting is on and the desktop did not start', async () => {
		desktop.failInitialize = true
		const seen = await startLine({
			enableComputerUse: true,
			computerUseSwitch: () => true,
			computerUseUnattended: true,
		})
		expect(seen.line).toBe('computer-use unavailable (no display answered)')
		expect(seen.tools).not.toContain('computer_use')
	})

	it('says not in this run for a host that does not offer it, whatever the setting', async () => {
		const seen = await startLine({})
		expect(seen.line).toBe('computer-use not in this run (this host does not offer it)')
		expect(seen.tools).not.toContain('computer_use')
		expect(desktop.started).toBe(0)
	})
})

describe('a run with nobody to ask', () => {
	const subject = { app: 'Editor' }

	it('refuses a screen question at once, in plain words', async () => {
		await startLine({
			enableComputerUse: true,
			computerUseSwitch: () => true,
			computerUseUnattended: true,
		})
		const approve = desktop.approvers[0]
		expect(approve).toBeTypeOf('function')
		await expect(approve?.(subject)).resolves.toEqual({
			kind: 'refused',
			reason: SCREEN_NEEDS_PERSON,
		})
		expect(SCREEN_NEEDS_PERSON).toContain('needs a person')
		expect(SCREEN_NEEDS_PERSON).toContain('terminal app')
	})

	it('still lets a host with a person answer the question: nothing changes for the terminal', async () => {
		await startLine({ enableComputerUse: true, computerUseSwitch: () => true })
		await expect(desktop.approvers[0]?.(subject)).resolves.toBe('unavailable')
	})
})

describe('a one-turn run through the options the exec host produces', () => {
	const OFFER = 'is a switch the person controls'
	const subject = { app: 'Editor' }

	it('with the default configuration says off, mounts no tool and adds no offer line to the prompt', async () => {
		const seen = await startLine(capabilityOptionsFromConfig({}, HOSTS.exec))
		expect(seen.line).toBe('computer-use off')
		expect(seen.tools).not.toContain('computer_use')
		expect(queryPrompt).not.toContain(OFFER)
		expect(desktop.started).toBe(0)
	})

	it('with the setting on says on, mounts the tool, and refuses a screen question without asking a person', async () => {
		const seen = await startLine(
			capabilityOptionsFromConfig({ computerUse: { enabled: true } } as never, HOSTS.exec),
		)
		expect(seen.line).toBe('computer-use on')
		expect(seen.tools).toContain('computer_use')
		expect(queryPrompt).toContain(OFFER)
		await expect(desktop.approvers[0]?.(subject)).resolves.toEqual({
			kind: 'refused',
			reason: SCREEN_NEEDS_PERSON,
		})
	})
})

describe('a long-lived host that starts with the switch off', () => {
	it('tells the model about the switch on the turn after the person turns it on', async () => {
		let on = false
		const session = await make({
			enableComputerUse: true,
			computerUseUnattended: true,
			computerUseSwitch: () => on,
		})
		const turn = async () => {
			queryPrompt = ''
			for await (const _ of session.send([{ role: 'user', content: 'hello' } as never])) {
				// drain into the mocked query boundary
			}
			return queryPrompt
		}
		expect(await turn()).not.toContain('is a switch the person controls')
		on = true
		expect(await turn()).toContain('is a switch the person controls')
	})
})
