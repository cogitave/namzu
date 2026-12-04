import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SearchToolsTool, createUserMessage, toolset } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sessionMemoryStore } from '../../__fixtures__/session-memory.js'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { HOSTS, waitOptionsFromHost } from '../../config/session-options.js'
import * as mcp from '../../integrations/mcp/servers.js'
import {
	type DetectedProvider,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import { compilePermissions } from '../../permissions/rules.js'
import { type AgentEvent, type AgentSessionOptions, createAgentSession } from '../agent.js'

interface Request {
	readonly messages: readonly {
		readonly role: string
		readonly content?: unknown
	}[]
	readonly tools: readonly { readonly function: { readonly name: string } }[]
}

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
// What a session sends before anything is loaded: the file and shell tools,
// the skill tool, the delegation tools and discovery.
const core = [
	'bash',
	'edit',
	'glob',
	'grep',
	'job',
	'wait_for_job',
	'read',
	'write',
	// Eager so the built-in skills are one call away.
	'skill',
	'Agent',
	// A session that can launch an agent loads the task tools at boot, so a turn that
	// launches its first agent can wait for it without a search.
	'wait_for_task',
	'agent_task_list',
	'send_message',
	'stop_task',
	// Reading a page is the first step of most web work, so it rides every request
	// where web fetch is on (these sessions turn it on).
	'web_fetch',
	// Saving and forgetting are a request of one turn; delete_memory stays behind a search.
	'save_memory',
	'update_memory',
	'search_memory',
]
// Deferred by default: named in the catalogue, loaded through search_tools.
const deferredByDefault = [
	'web_search',
	'delete_memory',
	'task_create',
	'task_list',
	'monitor',
	'notebook_edit',
]
const save = {
	title: 'Fixture fact',
	summary: 'Exact evidence',
	content: 'Retained fixture evidence',
}
let cwd: string
let requests: Request[]

function response(tool?: {
	readonly name: string
	readonly input: unknown
}): Response {
	const chunk = {
		id: 'chatcmpl-deferred-fixture',
		object: 'chat.completion.chunk',
		created: 1,
		model: 'deepseek-chat',
		choices: [
			{
				index: 0,
				delta: tool
					? {
							tool_calls: [
								{
									index: 0,
									id: `call_${requests.length}`,
									type: 'function',
									function: {
										name: tool.name,
										arguments: JSON.stringify(tool.input),
									},
								},
							],
						}
					: { content: 'Done.' },
				finish_reason: tool ? 'tool_calls' : 'stop',
			},
		],
		usage: { prompt_tokens: 12, completion_tokens: 1, total_tokens: 13 },
	}
	return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
		status: 200,
		headers: { 'content-type': 'text/event-stream' },
	})
}

function mockProvider(next: (request: Request, index: number) => Response): void {
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (_input, init) => {
			const request = JSON.parse(String(init?.body)) as Request
			requests.push(request)
			return next(request, requests.length - 1)
		}),
	)
}

async function open(options: AgentSessionOptions = {}) {
	const session = await createAgentSession(preferences, detected, {
		cwd,
		sandbox: { enabled: false },
		plugins: { enabled: false },
		web: { search: 'live', fetch: true },
		memory: { recall: false },
		limits: { maxIterations: 4 },
		...options,
	})
	expect(session.hasProvider, session.errorHint ?? undefined).toBe(true)
	return session
}

function names(request: Request): string[] {
	return request.tools.map((tool) => tool.function.name).sort()
}

beforeEach(async () => {
	cwd = await mkdtemp(join(tmpdir(), 'namzu-session-tool-loading-'))
	requests = []
	await mkdir(join(cwd, '.namzu'))
	await writeFile(join(cwd, 'AGENTS.md'), 'PROJECT_INSTRUCTION_MUST_REMAIN: work carefully.')
	await writeFile(join(cwd, '.namzu', 'MEMORY.md'), 'CURATED_MEMORY_MUST_REMAIN: fixture evidence.')
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	vi.unstubAllEnvs()
	removeTempDir(cwd)
})

describe('explicit tool loading reaches the real session and query', () => {
	it('defers every schema outside the resident set when no loading is chosen', async () => {
		mockProvider(() => response())
		const session = await open({})
		try {
			for await (const _ of session.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(requests).toHaveLength(1)
			const sent = names(requests[0])
			expect(sent).toEqual([...core, 'search_tools'].sort())
			for (const name of deferredByDefault) expect(sent).not.toContain(name)
			const prompt = JSON.stringify(requests[0].messages)
			expect(prompt).toContain('<deferred_tools>')
			for (const name of deferredByDefault) expect(prompt).toContain(name)
		} finally {
			await session.close()
		}
	})

	// One real session and request per entry point, with the options its descriptor gives it.
	// A host that a background job's end can wake loads `wait_for_job` behind a search (and names it
	// in the deferred catalogue); a host that ends with its turn keeps it loaded.
	for (const name of Object.keys(HOSTS) as (keyof typeof HOSTS)[]) {
		const wakes = HOSTS[name].wakesOnJobEnd
		it(`${name}: wait_for_job is ${wakes ? 'deferred' : 'loaded'}`, async () => {
			mockProvider(() => response())
			const session = await open({ ...waitOptionsFromHost(HOSTS[name]) })
			try {
				for await (const _ of session.send([createUserMessage('Inspect the fixture')])) {
					// Drain the real query through the fake provider transport.
				}
				const sent = names(requests[0])
				const catalogue = JSON.stringify(requests[0].messages)
				if (wakes) {
					expect(sent).not.toContain('wait_for_job')
					expect(catalogue).toContain('wait_for_job')
					// The rest of the shell set is unchanged.
					expect(sent).toEqual(
						[...core.filter((tool) => tool !== 'wait_for_job'), 'search_tools'].sort(),
					)
				} else {
					expect(sent).toContain('wait_for_job')
					expect(sent).toEqual([...core, 'search_tools'].sort())
				}
			} finally {
				await session.close()
			}
		})
	}

	it('names which hosts are woken by a job ending', () => {
		const woken = Object.entries(HOSTS)
			.filter(([, host]) => host.wakesOnJobEnd)
			.map(([name]) => name)
		expect(woken).toEqual(['terminal', 'acpDesktop'])
	})

	it('keeps the plan exit tool loaded where plan approval is on, and leaves it out elsewhere', async () => {
		mockProvider(() => response())
		const planning = await open({ planApproval: true })
		try {
			for await (const _ of planning.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			const sent = names(requests[0])
			// No search first: the plan-mode reminder ends in a call to it.
			expect(sent).toContain('exit_plan_mode')
			expect(sent).toEqual([...core, 'exit_plan_mode', 'search_tools'].sort())
			// The tool that proposes planning stays behind the catalogue.
			expect(sent).not.toContain('enter_plan_mode')
		} finally {
			await planning.close()
		}

		requests = []
		mockProvider(() => response())
		const plain = await open({})
		try {
			for await (const _ of plain.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(names(requests[0])).not.toContain('exit_plan_mode')
		} finally {
			await plain.close()
		}
	})

	it('keeps every schema when loading is eager and background work is off', async () => {
		vi.stubEnv('NAMZU_DISABLE_BACKGROUND_TASKS', '1')
		mockProvider(() => response())
		const session = await open({ toolLoading: 'eager' })
		try {
			for await (const _ of session.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(requests).toHaveLength(1)
			expect(names(requests[0])).toEqual(
				expect.arrayContaining([
					...core,
					'web_search',
					'web_fetch',
					'notebook_edit',
					'save_memory',
					'task_create',
					'task_list',
				]),
			)
			expect(names(requests[0])).not.toContain('search_tools')
			expect(names(requests[0])).toHaveLength(27)
			expect(JSON.stringify(requests[0].messages)).not.toContain('Before using a tool listed under')
		} finally {
			await session.close()
		}
	})

	it('answers a call to a tool that is not loaded with a short note naming search_tools', async () => {
		mockProvider((_request, index) =>
			index === 0
				? response({ name: 'task_create', input: { subject: 'Check fixture evidence' } })
				: response(),
		)
		const session = await open({})
		try {
			const events: AgentEvent[] = []
			for await (const event of session.send([createUserMessage('Track the check')]))
				events.push(event)
			expect(events.at(-1), JSON.stringify(events)).toMatchObject({ kind: 'done' })
			// The refusal is one tool result; the model is asked again, not stopped.
			expect(requests).toHaveLength(2)
			const result = JSON.stringify(requests[1].messages.at(-1))
			expect(result).toContain('search_tools')
			expect(result).not.toContain('Task created:')
		} finally {
			await session.close()
		}
	})

	it('mounts the monitor tool eagerly when loading is eager, with no search_tools for its sake', async () => {
		mockProvider(() => response())
		const session = await open({ toolLoading: 'eager' })
		try {
			for await (const _ of session.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(requests).toHaveLength(1)
			expect(names(requests[0])).toEqual(
				expect.arrayContaining([...core, 'save_memory', 'task_create', 'task_list']),
			)
			expect(names(requests[0])).toContain('monitor')
			expect(names(requests[0])).not.toContain('search_tools')
			expect(names(requests[0])).toHaveLength(28)
			expect(JSON.stringify(requests[0].messages)).not.toContain('Before using a tool listed under')
		} finally {
			await session.close()
		}
	})

	it('offers narration only to a host with an operator watching', async () => {
		// `narrate_work` answers with "the operator saw this". A headless run
		// has no rail for the line to appear above, so the tool is mounted
		// under the same condition `ask_user_question` is: somebody is there.
		mockProvider(() => response())
		const headless = await open({})
		try {
			for await (const _ of headless.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(names(requests[0])).not.toContain('narrate_work')
		} finally {
			await headless.close()
		}

		requests = []
		mockProvider(() => response())
		const watched = await open({ askUser: true })
		try {
			for await (const _ of watched.send([createUserMessage('Inspect the fixture')])) {
				// Drain the real query through the fake provider transport.
			}
			expect(names(requests[0])).toContain('ask_user_question')
			expect(names(requests[0])).not.toContain('narrate_work')
		} finally {
			await watched.close()
		}
	})

	it('does not require optional web tools when selecting the eager core', async () => {
		mockProvider(() => response())
		const session = await open({
			toolLoading: 'deferred',
			web: { search: 'off', fetch: false },
		})
		try {
			for await (const _ of session.send([createUserMessage('Inspect the fixture')])) {
				// No network capability is configured for this send.
			}
			expect(requests).toHaveLength(1)
			// With web fetch off, the one web tool that rides every request is not mounted.
			expect(names(requests[0])).toEqual(
				[...core.filter((name) => name !== 'web_fetch'), 'search_tools'].sort(),
			)
		} finally {
			await session.close()
		}
	})

	it('loads the requested runtime task tool and keeps it active for the next send', async () => {
		mockProvider((_request, index) => {
			if (index === 0)
				return response({
					name: 'search_tools',
					input: { query: 'task_create' },
				})
			if (index === 1 || index === 3)
				return response({
					name: 'task_create',
					input: { subject: 'Check fixture evidence' },
				})
			return response()
		})
		const session = await open({ toolLoading: 'deferred' })
		const initialSessionTools = session.toolNames()
		try {
			for (let turn = 0; turn < 2; turn++) {
				const events: AgentEvent[] = []
				for await (const event of session.send([createUserMessage('Track the fixture check')], {
					permissionMode: 'plan',
					extraSystem: 'SAVED_SUMMARY_MUST_REMAIN: earlier saved summary.',
				}))
					events.push(event)
				expect(events.at(-1), JSON.stringify(events)).toMatchObject({
					kind: 'done',
					stopReason: 'end_turn',
				})
				expect(requests).toHaveLength(turn === 0 ? 3 : 5)
				const [first, second, third] = requests.slice(turn === 0 ? 0 : 3)
				// Availability is derived from what the session's own history has
				// revealed (plan.md v3 §2), and that history persists across sends
				// of the same session — so once turn 0 reveals `task_create`, turn
				// 1's own first request already carries it active, unlike turn 0's.
				// `task_update` and `task_list` load with it, in the same search.
				expect(names(first)).toEqual(
					(turn === 0
						? [...core, 'search_tools']
						: [...core, 'search_tools', 'task_create', 'task_list', 'task_update']
					).sort(),
				)
				expect(names(second)).toContain('task_create')
				expect(names(second)).toContain('task_update')
				expect(names(second)).toContain('task_list')
				if (third) {
					expect(names(third)).toContain('task_create')
					expect(JSON.stringify(third.messages)).toContain('Task created:')
				} else {
					expect(JSON.stringify(second.messages)).toContain('Task created:')
				}
				const prompt = JSON.stringify(first.messages)
				for (const retained of [
					'PROJECT_INSTRUCTION_MUST_REMAIN',
					'SAVED_SUMMARY_MUST_REMAIN',
					'## How you work',
					'### Planning and delegating',
					'## Plan mode',
					'## Environment',
					cwd,
					'<deferred_tools>',
					'Agent',
					'save_memory',
					'A tool listed under deferred_tools has no schema until it is loaded',
				])
					expect(prompt).toContain(retained)
				expect(
					JSON.stringify(first.messages.filter((message) => message.role === 'system')),
				).not.toContain('CURATED_MEMORY_MUST_REMAIN')
				expect(
					JSON.stringify(first.messages.filter((message) => message.role === 'user')),
				).toContain('CURATED_MEMORY_MUST_REMAIN')
				// A send's runtime tools and activation never mutate the source registry.
				expect(session.toolNames()).toEqual(initialSessionTools)
			}
		} finally {
			await session.close()
		}
	})

	it('keeps discovery callable when the session already owns an active search_tools', async () => {
		// Supply an existing discovery definition at the session's tool boundary.
		// query only mounts discovery when absent, so deferring this entry strands it.
		vi.spyOn(mcp, 'connectMcpServers').mockResolvedValue({
			tools: [SearchToolsTool],
			toolsets: [toolset('mcp:test', [SearchToolsTool])],
			connected: [],
			failed: [],
			pending: [],
			ready: Promise.resolve(),
			listPrompts: async () => [],
			getPrompt: async () => {
				throw new Error('No prompts in the discovery fixture')
			},
			listResources: async () => [],
			readResource: async () => null,
			callTool: async () => undefined,
			watchResource: async () => ({ ok: false as const, reason: 'not used' }),
			onSettled: () => () => {},
			current: () => ({ connected: [], failed: [], pending: [] }),
			close: async () => {},
		})
		mockProvider((_request, index) =>
			index === 0 ? response({ name: 'search_tools', input: { query: 'task_list' } }) : response(),
		)
		const session = await open({ toolLoading: 'deferred' })
		try {
			for await (const _ of session.send([createUserMessage('Find the planning list')])) {
				// Drain the discovery result and the next provider request.
			}
			expect(requests).toHaveLength(2)
			expect(names(requests[0])).toContain('search_tools')
			expect(names(requests[0])).not.toContain('task_list')
			expect(names(requests[1])).toContain('task_list')
		} finally {
			await session.close()
		}
	})

	it.each(['plan', 'strict', 'explicit deny', 'explicit allow'] as const)(
		'keeps %s permission enforcement on a memory save',
		async (policy) => {
			mockProvider((_request, index) => {
				if (index === 0) return response({ name: 'save_memory', input: save })
				return response()
			})
			const session = await open({
				toolLoading: 'deferred',
				...(policy === 'explicit deny' || policy === 'explicit allow'
					? {
							rules: compilePermissions({
								save_memory: policy === 'explicit deny' ? 'deny' : 'allow',
							}).rules,
						}
					: {}),
			})
			try {
				const events: AgentEvent[] = []
				for await (const event of session.send([createUserMessage('Store the fixture fact')], {
					permissionMode: policy === 'plan' || policy === 'strict' ? policy : 'auto',
				}))
					events.push(event)
				expect(requests, JSON.stringify(events)).toHaveLength(2)
				// The memory tools ride the first request: no search comes before a save.
				expect(names(requests[0])).toContain('save_memory')
				// With no stateRoot option the session keeps memory in the application
				// home, partitioned by the directory's Project. The positive allow case
				// proves this is the store the tool actually uses.
				const memories = await sessionMemoryStore(cwd).list()
				if (policy === 'explicit allow') {
					expect(JSON.stringify(requests[1].messages)).toContain('Memory saved:')
					expect(memories.totalCount).toBe(1)
					expect(memories.entries[0]).toMatchObject({
						title: save.title,
						summary: save.summary,
					})
				} else {
					expect(JSON.stringify(requests[1].messages)).toMatch(/refus|denied/i)
					expect(JSON.stringify(requests[1].messages)).not.toContain('Memory saved:')
					expect(memories).toEqual({ entries: [], totalCount: 0 })
				}
			} finally {
				await session.close()
			}
		},
	)
})
