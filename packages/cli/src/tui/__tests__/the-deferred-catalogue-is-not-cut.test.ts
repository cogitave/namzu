import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MockLLMProvider, ProviderRegistry, createUserMessage } from '@namzu/sdk'
import { afterEach, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	type DetectedProvider,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import {
	type CliSessions,
	closeSessions,
	openSessions,
	startConversation,
} from '../../integrations/sessions/store.js'
import { type AgentSession, createAgentSession } from '../agent.js'

const roots: string[] = []
const opened: AgentSession[] = []
const catalogues: CliSessions[] = []
afterEach(async () => {
	for (const session of opened.splice(0)) await session.close()
	for (const sessions of catalogues.splice(0)) closeSessions(sessions)
	vi.restoreAllMocks()
	for (const root of roots.splice(0)) removeTempDir(root)
})

const preferences: Preferences = {
	version: 3,
	providers: [{ id: 'openrouter', model: 'deepseek/deepseek-v4.1-flash-1017' }],
	subagents: { active: [] },
}
const detected: DetectedProvider[] = [
	{
		entry: PROVIDER_REGISTRY.openrouter,
		source: { kind: 'env', envName: 'OPENROUTER_API_KEY' },
		apiKey: 'not-a-real-key',
		alternatives: [],
	},
]

async function send(session: AgentSession, prompt: string): Promise<void> {
	for await (const _event of session.send([createUserMessage(prompt)], {
		permissionMode: 'auto',
	})) {
		// Consume the production adapter and kernel.
	}
}

async function open(provider: MockLLMProvider, hosted: boolean) {
	const cwd = await mkdtemp(join(tmpdir(), 'namzu-catalogue-'))
	roots.push(cwd)
	vi.spyOn(ProviderRegistry, 'create').mockReturnValue({ provider } as never)
	if (!hosted) {
		const bare = await createAgentSession(preferences, detected, {
			cwd,
			sandbox: { enabled: false },
			ephemeral: true,
		})
		opened.push(bare)
		return bare
	}
	const sessions = await openSessions(cwd, {
		stateRoot: await mkdtemp(join(tmpdir(), 'namzu-catalogue-home-')),
	})
	roots.push(sessions.root)
	catalogues.push(sessions)
	const sessionId = await startConversation(sessions)
	const session = await createAgentSession(preferences, detected, {
		cwd,
		stateRoot: sessions.root,
		conversationSessions: sessions,
		scope: {
			sessionId,
			topicId: sessions.topicId,
			projectId: sessions.projectId,
			tenantId: sessions.tenantId,
		},
		sandbox: { enabled: false },
		memory: { recall: false },
		// Automatic recall makes its own request before the turn; this is the model's own call.
		compaction: { recallEvidence: false },
	})
	opened.push(session)
	return session
}

/**
 * The deferred-tool catalogue is read from the system prompt of a real session:
 * every line says what its tool is for in full, none is cut mid-phrase, and
 * `session_cost` is listed there rather than sent with every request.
 */
it('lists every deferred tool with a line that is not cut, and defers session_cost', async () => {
	const provider = new MockLLMProvider({ turns: [{ text: 'Hello.' }] })
	const session = await open(provider, true)
	await send(session, 'Say hello.')

	const request = provider.requests[0]
	const system = (request?.messages ?? [])
		.filter((message) => message.role === 'system')
		.map((message) => String(message.content))
		.join('\n')
	const block = system.match(/<deferred_tools>\n([\s\S]*?)<\/deferred_tools>/)?.[1] ?? ''
	const lines = block.split('\n').filter((line) => line.startsWith('- '))
	expect(lines.length).toBeGreaterThan(5)
	const cut = lines.filter((line) => /…( \(loads with [^)]*\))?$/.test(line))
	expect(cut).toEqual([])
	expect(lines.some((line) => line.startsWith('- session_cost: '))).toBe(true)
	const offered = request?.tools?.map((tool) => tool.function.name) ?? []
	expect(offered).not.toContain('session_cost')
	expect(offered).toContain('search_tools')
})
