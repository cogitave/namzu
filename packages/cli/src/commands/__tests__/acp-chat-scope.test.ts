import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type AcpPermissionAsker, generateSessionId } from '@namzu/sdk'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { openSessions } from '../../integrations/sessions/store.js'
import type { AgentSessionOptions } from '../../tui/agent.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime } from '../acp.js'
import { DESKTOP_CHAT_MARKER } from '../desktop-chat-workspace.js'

let root: string
let chats: string
let project: string
let seen: AgentSessionOptions[]
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'namzu-acp-chat-scope-'))
	chats = join(root, 'chats')
	project = join(root, 'project')
	for (const dir of [chats, project, join(root, 'state')]) mkdirSync(dir)
	writeFileSync(join(chats, '.desktop-chat.json'), DESKTOP_CHAT_MARKER)
	vi.stubEnv('NAMZU_HOME', join(root, 'state'))
	seen = []
})
afterEach(() => {
	vi.unstubAllEnvs()
	removeTempDir(root)
})

function start(cwd: string, sessionId: string, ask?: AcpPermissionAsker) {
	const deps = {
		probe: async () => ({
			preferences: { version: 3, providers: [{ id: 'mock' }], subagents: { active: [] } },
			detected: [],
		}),
		decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
		resolveProjectContext: (value: unknown) => value,
		resolveSession: async (id: string) => ({ sessionId: id }),
		openSessions: (dir: string) =>
			openSessions(dir, { stateRoot: join(root, 'state'), indexBackend: 'scan' }),
		createSession: async (_p: unknown, _d: unknown, options: AgentSessionOptions) => {
			seen.push(options)
			return {
				hasProvider: true,
				errorHint: null,
				mcpFailed: [],
				close: async () => {},
				send: async function* (
					_messages: unknown,
					hooks: { onPermission: (request: unknown) => Promise<unknown> },
				) {
					if (ask && options.cwd) {
						await hooks.onPermission({
							toolCalls: [
								{
									id: 'write-1',
									name: 'write',
									input: { path: join(options.cwd, 'new.txt'), content: 'Merhaba\n' },
									isDestructive: true,
								},
							],
						})
					}
					yield { kind: 'done', stopReason: 'end_turn' }
				},
				presenter: {
					presentCall: () => ({ kind: 'generic', label: 'x' }),
					presentResult: () => ({ kind: 'generic', label: 'x' }),
				},
				jobs: () => [],
			}
		},
	} as unknown as AcpRuntimeDependencies
	const runtime = createCliAcpRuntime(
		{ config: {}, formatter: { name: 'text', print() {}, info() {}, error() {} } },
		deps,
		{ announce: () => {} },
	)
	return runtime.gateway.prompt({
		sessionId,
		cwd,
		prompt: 'hello',
		history: [],
		signal: new AbortController().signal,
		onEvent() {},
		ask: ask ?? (async () => ({ kind: 'approve' })),
		filesystem: undefined,
	})
}

it('gives each no-project conversation its own folder and memory, and a project none', async () => {
	const a = generateSessionId()
	const b = generateSessionId()
	const p = generateSessionId()
	await start(chats, a)
	await start(chats, b)
	await start(project, p)
	const [first, second, inProject] = seen
	expect(first?.hostName).toBe('Namzu Desktop')
	expect(first?.memoryDirectory).toBeTruthy()
	expect(first?.cwd).not.toBe(chats)
	expect(first?.memoryDirectory).not.toBe(second?.memoryDirectory)
	expect(first?.cwd).not.toBe(second?.cwd)
	expect(existsSync(first?.cwd ?? '')).toBe(true)
	expect(inProject?.memoryDirectory).toBeUndefined()
	expect(inProject?.cwd).toBe(project)
})

it('returns to the same folder and memory when the conversation is resumed', async () => {
	const id = generateSessionId()
	await start(chats, id)
	await start(chats, id)
	expect(seen[1]?.cwd).toBe(seen[0]?.cwd)
	expect(seen[1]?.memoryDirectory).toBe(seen[0]?.memoryDirectory)
})

it('leaves a conversation that began before scoping on the shared chats folder', async () => {
	const id = generateSessionId()
	const state = await openSessions(chats, { stateRoot: join(root, 'state'), indexBackend: 'scan' })
	const log = state.paths.sessionLog({ sessionId: id })
	mkdirSync(join(log, '..'), { recursive: true })
	writeFileSync(log, '')
	await start(chats, id)
	expect(seen[0]?.memoryDirectory).toBeUndefined()
	expect(seen[0]?.cwd).toBe(chats)
})

it('previews a new file inside the private workspace of a no-project chat', async () => {
	const ask = vi.fn<AcpPermissionAsker>(async () => ({ kind: 'approve' }))
	await start(chats, generateSessionId(), ask)
	expect(ask.mock.calls[0]?.[0].toolCalls[0]?.preview).toMatchObject({
		before: null,
		after: 'Merhaba\n',
	})
})
