/**
 * `AgentSession.onWorkEnd` is what wakes a held goal round the moment the last
 * job or workflow run ends. These tests drive the session's own paths into it:
 * a job of the session's real registry that exits, and a real workflow run that
 * finishes. Nothing here calls the listener by hand.
 */

import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { BackgroundJobRegistry, createUserMessage } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	type DetectedProvider,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import { type SendOptions, createAgentSession } from '../agent.js'

const queryCalls: Record<string, unknown>[] = []
let fakeQuery = true
vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: Record<string, unknown>) => {
			if (!fakeQuery) return actual.query(params as never)
			queryCalls.push(params)
			return (async function* () {})()
		},
	}
})

const preferences: Preferences = {
	version: 3,
	providers: [{ id: 'deepseek' }],
	subagents: { active: [] },
}
const detected: DetectedProvider[] = [
	{
		entry: PROVIDER_REGISTRY.deepseek,
		source: { kind: 'env', envName: 'DEEPSEEK_API_KEY' },
		apiKey: 'not-a-real-key',
		alternatives: [],
	},
]

let cwd: string
beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), 'namzu-work-end-'))
	await mkdir(join(cwd, '.namzu'))
	fakeQuery = true
	queryCalls.length = 0
})
afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	removeTempDir(cwd)
})

function open() {
	return createAgentSession(preferences, detected, {
		cwd,
		sandbox: { enabled: false },
		plugins: { enabled: false },
		memory: { recall: false },
		limits: { maxIterations: 6 },
	})
}

/** A process whose end the test chooses: it closes when `end()` is called. */
function heldProcess() {
	const child = new EventEmitter() as EventEmitter & { pid: undefined }
	return {
		child: child as never,
		end: () => child.emit('close', 0, null),
	}
}

it('a job of this session that ends tells a waiter, and another owner’s job does not', async () => {
	const session = await open()
	try {
		for await (const _ of session.send([createUserMessage('hello')])) {
			// The fake query hands over the session's real registry and owner.
		}
		const registry = queryCalls[0]?.backgroundJobs as BackgroundJobRegistry
		expect(registry).toBeInstanceOf(BackgroundJobRegistry)
		const owner = queryCalls[0]?.backgroundJobOwner as string
		let told = 0
		const stop = session.onWorkEnd?.(() => {
			told++
		})
		expect(stop).toBeTypeOf('function')

		const foreign = heldProcess()
		registry.start({
			owner: 'another-session',
			command: 'x',
			workingDirectory: cwd,
			spawn: () => foreign,
		})
		foreign.end()
		expect(told).toBe(0)

		const own = heldProcess()
		registry.start({ owner, command: 'y', workingDirectory: cwd, spawn: () => own })
		expect(told).toBe(0)
		own.end()
		expect(told).toBe(1)

		stop?.()
		const later = heldProcess()
		registry.start({ owner, command: 'z', workingDirectory: cwd, spawn: () => later })
		later.end()
		expect(told).toBe(1)
	} finally {
		await session.close()
	}
})

it('a workflow run that finishes tells a waiter', async () => {
	fakeQuery = false
	const requests: { tools?: readonly { function: { name: string } }[]; messages: unknown }[] = []
	let mainCalls = 0
	const sse = (chunk: unknown) =>
		new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' },
		})
	const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'deepseek-chat' }
	const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (_input, init) => {
			const request = JSON.parse(String(init?.body)) as (typeof requests)[number]
			requests.push(request)
			const main = (request.tools ?? []).some((t) => t.function.name === 'stop_task')
			if (!main)
				return sse({
					...base,
					choices: [{ index: 0, delta: { content: 'answer' }, finish_reason: 'stop' }],
					usage,
				})
			mainCalls++
			if (mainCalls === 1)
				return sse({
					...base,
					choices: [
						{
							index: 0,
							delta: {
								tool_calls: [
									{
										index: 0,
										id: 'call_1',
										type: 'function',
										function: {
											name: 'workflow',
											arguments: JSON.stringify({
												script: `export const meta = { name: 'one', description: 'One', phases: [{ title: 'Go' }] }
return await agent('STEP', { label: 'only', phase: 'Go' })`,
											}),
										},
									},
								],
							},
							finish_reason: 'tool_calls',
						},
					],
					usage,
				})
			return sse({
				...base,
				choices: [{ index: 0, delta: { content: 'Done.' }, finish_reason: 'stop' }],
				usage,
			})
		}),
	)
	const session = await open()
	try {
		let told = 0
		session.onWorkEnd?.(() => {
			told++
		})
		for await (const _ of session.send([createUserMessage('go')], {
			workflowReview: {
				onPermission: async () => ({ kind: 'approve' }),
				currentPermissionMode: () => 'prompt',
			},
			hypermode: true,
		} as SendOptions)) {
			// drain
		}
		await session.workflows?.idle()
		expect(session.workflows?.runs()[0]?.status).toBe('completed')
		expect(told).toBe(1)
	} finally {
		await session.close()
	}
})
