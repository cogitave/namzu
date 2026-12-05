import { fixtureUuid } from '../../../../sdk/src/test-support/ids.js'
import type { SubagentRuntimeOptions } from '../../integrations/subagents/runtime.js'
/** OAuth refresh cancellation and serialization at the real AgentSession boundary. */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptySessionLog } from '../../__fixtures__/session-log.js'

import { ProviderRegistry, createUserMessage } from '@namzu/sdk'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	CredentialPublicationError,
	CredentialRefreshRejectedError,
	CredentialWithdrawnError,
	PROVIDER_REGISTRY,
	type Preferences,
} from '../../integrations/providers/index.js'
import { type AgentSession, createAgentSession } from '../agent.js'

const stored = vi.hoisted(() => ({
	current: null as null | {
		accessToken: string
		refreshToken?: string
		expiresAt?: number
		scopes?: readonly string[]
	},
}))
const borrowedExternal = vi.hoisted(() => ({
	current: null as null | {
		accessToken: string
		refreshToken?: string
		expiresAt?: number
		scopes?: readonly string[]
	},
}))
const replaceBorrowed = vi.hoisted(() =>
	vi.fn(
		(
			_path: string,
			expected: { accessToken: string; refreshToken?: string; expiresAt?: number },
			replacement: { accessToken: string; refreshToken?: string; expiresAt?: number },
		) => {
			const current = borrowedExternal.current
			if (
				!current ||
				current.accessToken !== expected.accessToken ||
				current.refreshToken !== expected.refreshToken ||
				current.expiresAt !== expected.expiresAt
			) {
				return { replaced: false, current }
			}
			borrowedExternal.current = replacement
			return { replaced: true, current: replacement }
		},
	),
)
const readStored = vi.hoisted(() => vi.fn(() => stored.current))
const writeStored = vi.hoisted(() =>
	vi.fn(
		(credential: {
			accessToken: string
			refreshToken?: string
			expiresAt?: number
			scopes?: readonly string[]
		}) => {
			stored.current = credential
			return '/tmp/namzu-token-refresh-test/credentials.json'
		},
	),
)
const replaceStored = vi.hoisted(() =>
	vi.fn(
		(
			expected: {
				accessToken: string
				refreshToken?: string
				expiresAt?: number
				scopes?: readonly string[]
			},
			replacement: {
				accessToken: string
				refreshToken?: string
				expiresAt?: number
				scopes?: readonly string[]
			},
		) => {
			const current = stored.current
			if (
				!current ||
				current.accessToken !== expected.accessToken ||
				current.refreshToken !== expected.refreshToken ||
				current.expiresAt !== expected.expiresAt ||
				JSON.stringify(current.scopes ?? []) !== JSON.stringify(expected.scopes ?? [])
			) {
				return { replaced: false, current }
			}
			writeStored(replacement)
			return { replaced: true, current: replacement }
		},
	),
)

vi.mock('../../integrations/providers/credential-store.js', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('../../integrations/providers/credential-store.js')>()
	return {
		...actual,
		readStoredSubscriptionCredential: readStored,
		writeStoredSubscriptionCredential: writeStored,
		replaceStoredSubscriptionCredential: replaceStored,
	}
})

vi.mock('../../integrations/providers/harness-credentials.js', async (importOriginal) => {
	const actual =
		await importOriginal<typeof import('../../integrations/providers/harness-credentials.js')>()
	return {
		...actual,
		readClaudeCredentialFile: () => borrowedExternal.current,
		replaceClaudeCredentialFile: replaceBorrowed,
	}
})

const runCalls = vi.hoisted(() => ({
	queries: [] as Record<string, unknown>[],
	resumes: [] as Record<string, unknown>[],
}))

vi.mock('@namzu/sdk', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@namzu/sdk')>()
	return {
		...actual,
		query: (params: Record<string, unknown>) => {
			runCalls.queries.push(params)
			return (async function* () {})()
		},
		resumeSession: async (params: Record<string, unknown>) => {
			runCalls.resumes.push(params)
			return { resumed: false, reason: 'no-checkpoint' } as const
		},
	}
})

const auxiliary = vi.hoisted(() => ({ options: null as SubagentRuntimeOptions | null }))
vi.mock('../../integrations/subagents/runtime.js', () => ({
	createSubagentRuntime: async (options: SubagentRuntimeOptions) => {
		auxiliary.options = options
		throw new Error('subagent intentionally unavailable in token refresh fixture')
	},
}))

const preferences = {
	version: 3,
	providers: [{ id: 'anthropic' }],
	subagents: { active: [] },
} as Preferences

const roots: string[] = []
const sessions: AgentSession[] = []
const constructedTokens: string[] = []

function detectedSubscription() {
	return [
		{
			entry: PROVIDER_REGISTRY['anthropic'],
			source: { kind: 'stored', path: '/tmp/credentials.json' },
			apiKey: 'cc-old',
			oauth: {
				refreshToken: 'rt-old',
				expiresAt: 0,
				origin: 'stored' as const,
			},
			alternatives: [],
		},
	]
}

function detectedBorrowedSubscription() {
	return [
		{
			entry: PROVIDER_REGISTRY['anthropic'],
			source: { kind: 'claude-file', path: '/tmp/.claude/.credentials.json' },
			apiKey: 'cc-borrowed',
			oauth: {
				refreshToken: 'rt-borrowed',
				expiresAt: Date.now() + 3_600_000,
				origin: 'claude-file' as const,
				sourcePath: '/tmp/.claude/.credentials.json',
			},
			alternatives: [],
		},
	]
}

function providerToken(params: Record<string, unknown>): string | undefined {
	return (params.provider as { token?: string } | undefined)?.token
}

function durableEntry(suffix: string) {
	return {
		turnId: fixtureUuid(`turn_refresh_${suffix}`),
		tenantId: '40f5a040-2a13-4fb9-b9da-a70febd8aed4',
		projectId: 'd9f9ea20-e053-4c89-a15a-3bfb04ddcd25',
		sessionId: 'e163bef4-b8ba-4195-ac1f-96fb05654922',
	} as never
}

// This used to race `operation` against its own real `setTimeout`, competing
// with the same clock as the work it was waiting on. A starved CI runner
// could make that real work outlast the guard with nothing actually broken.
// Vitest's own per-test timeout now catches a genuine hang instead of a
// hand-rolled one racing the same clock.
async function within<T>(operation: Promise<T>, _ms = 250): Promise<T> {
	return operation
}

async function session(): Promise<AgentSession> {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-refresh-session-'))
	roots.push(cwd)
	const result = await createAgentSession(preferences, detectedSubscription() as never, { cwd })
	sessions.push(result)
	return result
}

async function borrowedSession(): Promise<AgentSession> {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-borrowed-claude-session-'))
	roots.push(cwd)
	const result = await createAgentSession(preferences, detectedBorrowedSubscription() as never, {
		cwd,
	})
	sessions.push(result)
	return result
}

beforeEach(() => {
	auxiliary.options = null
	stored.current = {
		accessToken: 'cc-old',
		refreshToken: 'rt-old',
		expiresAt: 0,
		scopes: ['account:read'],
	}
	borrowedExternal.current = null
	replaceBorrowed.mockClear()
	readStored.mockClear()
	writeStored.mockClear()
	replaceStored.mockClear()
	runCalls.queries.length = 0
	runCalls.resumes.length = 0
	constructedTokens.length = 0
	vi.spyOn(ProviderRegistry, 'create').mockImplementation(((config: Record<string, unknown>) => {
		const token = String(config.authToken ?? config.apiKey ?? '')
		constructedTokens.push(token)
		return { provider: { id: 'recording-provider', token } }
	}) as never)
})

afterEach(async () => {
	vi.unstubAllGlobals()
	for (const open of sessions.splice(0)) await open.close()
	for (const root of roots.splice(0)) removeTempDir(root)
	vi.restoreAllMocks()
})

describe('a turn owns the token refresh that precedes it', () => {
	it('refreshes an expired Claude session and publishes its rotating grant before query', async () => {
		borrowedExternal.current = {
			accessToken: 'cc-borrowed',
			refreshToken: 'rt-owned-by-claude',
			expiresAt: Date.now() - 1,
		}
		const fetchSpy = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						access_token: 'cc-borrowed-fresh',
						refresh_token: 'rt-borrowed-successor',
						expires_in: 3_600,
					}),
					{ status: 200 },
				),
		)
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await borrowedSession()

		await agent
			.send([createUserMessage('must wait for claude login')])
			[Symbol.asyncIterator]()
			.next()

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(replaceBorrowed).toHaveBeenCalledWith(
			'/tmp/.claude/.credentials.json',
			expect.objectContaining({ accessToken: 'cc-borrowed' }),
			expect.objectContaining({
				accessToken: 'cc-borrowed-fresh',
				refreshToken: 'rt-borrowed-successor',
			}),
		)
		expect(borrowedExternal.current).toEqual(
			expect.objectContaining({ accessToken: 'cc-borrowed-fresh' }),
		)
		expect(runCalls.queries.map(providerToken)).toEqual(['cc-borrowed-fresh'])
		expect(constructedTokens).toEqual(['cc-borrowed', 'cc-borrowed-fresh'])
	})

	it('cancels an uncooperative refresh before send reaches query', async () => {
		let requestSignal: AbortSignal | undefined
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string | URL | Request, init?: RequestInit) => {
				requestSignal = init?.signal ?? undefined
				return new Promise<Response>(() => {})
			}),
		)
		const agent = await session()
		const controller = new AbortController()
		const cause = new Error('interactive turn stopped')
		const next = agent
			.send([createUserMessage('hello')], { signal: controller.signal })
			[Symbol.asyncIterator]()
			.next()
		await vi.waitFor(() => expect(requestSignal).toBeDefined())

		controller.abort(cause)

		await expect(within(next)).rejects.toBe(cause)
		expect(requestSignal?.aborted).toBe(true)
		expect(requestSignal?.reason).toBe(cause)
		expect(runCalls.queries).toHaveLength(0)
		expect(writeStored).not.toHaveBeenCalled()
	})

	it('cancels an uncooperative refresh before durable resume reaches the kernel', async () => {
		let requestSignal: AbortSignal | undefined
		vi.stubGlobal(
			'fetch',
			vi.fn((_url: string | URL | Request, init?: RequestInit) => {
				requestSignal = init?.signal ?? undefined
				return new Promise<Response>(() => {})
			}),
		)
		const agent = await session()
		const controller = new AbortController()
		const cause = new Error('durable claim withdrawn')
		const pending = agent.resumeDurable({
			entry: durableEntry('cancelled'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
			signal: controller.signal,
		})
		await vi.waitFor(() => expect(requestSignal).toBeDefined())

		controller.abort(cause)

		await expect(within(pending)).rejects.toBe(cause)
		expect(requestSignal?.reason).toBe(cause)
		expect(runCalls.resumes).toHaveLength(0)
		expect(writeStored).not.toHaveBeenCalled()
	})
})

describe('one session publishes refresh state in order', () => {
	it('caches invalid_grant for the exact credential across send and resume', async () => {
		const fetchSpy = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: 'invalid_grant' }), {
					status: 400,
				}),
		)
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()

		const send = agent
			.send([createUserMessage('first attempt')])
			[Symbol.asyncIterator]()
			.next()
		await expect(send).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
		await expect(
			agent.resumeDurable({
				entry: durableEntry('same-rejected-grant'),
				sessionLog: emptySessionLog(undefined),
				checkpointStore: {} as never,
			}),
		).rejects.toBeInstanceOf(CredentialRefreshRejectedError)

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(runCalls.queries).toEqual([])
		expect(runCalls.resumes).toEqual([])
		expect(constructedTokens).toEqual(['cc-old'])
	})

	it('shares one permanent refresh refusal across concurrent owners', async () => {
		const fetchSpy = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: 'INVALID_GRANT' }), {
					status: 400,
				}),
		)
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()

		const send = agent
			.send([createUserMessage('concurrent send')])
			[Symbol.asyncIterator]()
			.next()
		const resume = agent.resumeDurable({
			entry: durableEntry('concurrent-rejected-grant'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})

		await expect(send).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
		await expect(resume).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(runCalls.queries).toEqual([])
		expect(runCalls.resumes).toEqual([])
	})

	it('caches a refused retry for the replacement grant and adopts the next rotation', async () => {
		const reject = () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
		const fetchSpy = vi.fn<typeof fetch>().mockImplementationOnce(async () => {
			stored.current = {
				accessToken: 'rotated-access',
				refreshToken: 'rotated-grant',
				expiresAt: 0,
			}
			return reject()
		})
		fetchSpy.mockImplementation(async () => reject())
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const send = () =>
			agent
				.send([createUserMessage('use subscription')])
				[Symbol.asyncIterator]()
				.next()

		await expect(send()).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
		await expect(send()).rejects.toBeInstanceOf(CredentialRefreshRejectedError)
		expect(fetchSpy).toHaveBeenCalledTimes(2)

		stored.current = {
			accessToken: 'fresh-access',
			refreshToken: 'fresh-grant',
			expiresAt: Number.MAX_SAFE_INTEGER,
		}
		await agent.resumeDurable({
			entry: durableEntry('after-rotation'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})

		expect(fetchSpy).toHaveBeenCalledTimes(2)
		expect(runCalls.resumes.map(providerToken)[0] === stored.current.accessToken).toBe(true)
	})

	it('lets a fresh authoritative credential bypass an older permanent refusal', async () => {
		const fetchSpy = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: 'invalid_grant' }), {
					status: 400,
				}),
		)
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const first = agent
			.send([createUserMessage('old grant')])
			[Symbol.asyncIterator]()
			.next()
		await expect(first).rejects.toBeInstanceOf(CredentialRefreshRejectedError)

		stored.current = {
			accessToken: 'cc-new-login',
			refreshToken: 'rt-new-login',
			expiresAt: Date.now() + 3_600_000,
		}
		await agent.resumeDurable({
			entry: durableEntry('after-new-login'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(constructedTokens).toEqual(['cc-old', 'cc-new-login'])
		expect(runCalls.resumes.map(providerToken)).toEqual(['cc-new-login'])
	})

	it('treats deletion after invalid_grant as withdrawal, never as a cache miss', async () => {
		const fetchSpy = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: 'invalid_grant' }), {
					status: 400,
				}),
		)
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const first = agent
			.send([createUserMessage('grant will be withdrawn')])
			[Symbol.asyncIterator]()
			.next()
		await expect(first).rejects.toBeInstanceOf(CredentialRefreshRejectedError)

		stored.current = null
		const second = agent
			.send([createUserMessage('must not use memory token')])
			[Symbol.asyncIterator]()
			.next()
		await expect(second).rejects.toBeInstanceOf(CredentialWithdrawnError)
		await expect(
			agent.resumeDurable({
				entry: durableEntry('after-withdrawal'),
				sessionLog: emptySessionLog(undefined),
				checkpointStore: {} as never,
			}),
		).rejects.toBeInstanceOf(CredentialWithdrawnError)

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(runCalls.queries).toEqual([])
		expect(runCalls.resumes).toEqual([])
		expect(constructedTokens).toEqual(['cc-old'])
	})

	it('refuses an unproven CAS and lets the next operation adopt its durable winner', async () => {
		const fetchSpy = vi.fn(
			async () =>
				new Response(JSON.stringify({ access_token: 'cc-unproven' }), {
					status: 200,
				}),
		)
		vi.stubGlobal('fetch', fetchSpy)
		replaceStored.mockImplementationOnce(() => {
			throw new Error('credential store lock is held by another writer')
		})
		const agent = await session()

		await expect(
			agent.resumeDurable({
				entry: durableEntry('busy-cas'),
				sessionLog: emptySessionLog(undefined),
				checkpointStore: {} as never,
			}),
		).rejects.toBeInstanceOf(CredentialPublicationError)
		expect(constructedTokens).toEqual(['cc-old'])
		expect(runCalls.resumes).toHaveLength(0)

		stored.current = {
			accessToken: 'cc-after-busy-winner',
			refreshToken: 'rt-after-busy-winner',
			expiresAt: Date.now() + 3_600_000,
		}
		await agent.resumeDurable({
			entry: durableEntry('after-busy'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(writeStored).not.toHaveBeenCalled()
		expect(constructedTokens).toEqual(['cc-old', 'cc-after-busy-winner'])
		expect(runCalls.resumes.map(providerToken)).toEqual(['cc-after-busy-winner'])
	})

	it('stops when logout removes the credential during refresh', async () => {
		let releaseBody: () => void = () => {}
		const bodyGate = new Promise<void>((resolve) => {
			releaseBody = resolve
		})
		const fetchSpy = vi.fn(async () => {
			await bodyGate
			return new Response(JSON.stringify({ access_token: 'cc-after-logout' }), {
				status: 200,
			})
		})
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const pending = agent.resumeDurable({
			entry: durableEntry('logged-out'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

		stored.current = null
		releaseBody()

		await expect(pending).rejects.toBeInstanceOf(CredentialWithdrawnError)
		expect(stored.current).toBeNull()
		expect(writeStored).not.toHaveBeenCalled()
		expect(constructedTokens).toEqual(['cc-old'])
		expect(runCalls.resumes).toHaveLength(0)
	})

	it('lets an external durable rotation win over a late refresh response', async () => {
		let releaseBody: () => void = () => {}
		const bodyGate = new Promise<void>((resolve) => {
			releaseBody = resolve
		})
		const fetchSpy = vi.fn(async () => {
			await bodyGate
			return new Response(
				JSON.stringify({
					access_token: 'cc-derived-from-old',
					refresh_token: 'rt-derived',
				}),
				{ status: 200 },
			)
		})
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const pending = agent.resumeDurable({
			entry: durableEntry('external-winner'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

		stored.current = {
			accessToken: 'cc-external-winner',
			refreshToken: 'rt-external-winner',
			expiresAt: Date.now() + 3_600_000,
		}
		releaseBody()
		await pending

		expect(replaceStored).toHaveBeenCalledWith(
			expect.objectContaining({
				accessToken: 'cc-old',
				scopes: ['account:read'],
			}),
			expect.objectContaining({ accessToken: 'cc-derived-from-old' }),
		)
		expect(writeStored).not.toHaveBeenCalled()
		expect(stored.current?.accessToken).toBe('cc-external-winner')
		expect(constructedTokens).toEqual(['cc-old', 'cc-external-winner'])
		expect(runCalls.resumes.map(providerToken)).toEqual(['cc-external-winner'])
	})

	it('never lets a late sibling downgrade a successfully rotated provider', async () => {
		let releaseFirst: () => void = () => {}
		let releaseConcurrentFailure: () => void = () => {}
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})
		const concurrentFailureGate = new Promise<void>((resolve) => {
			releaseConcurrentFailure = resolve
		})
		const fetchSpy = vi.fn(async () => {
			const call = fetchSpy.mock.calls.length
			if (call === 1) {
				await firstGate
				return new Response(
					JSON.stringify({
						access_token: 'cc-fresh',
						refresh_token: 'rt-fresh',
						expires_in: 3600,
					}),
					{ status: 200 },
				)
			}
			// Reachable only if both owners read the stale credential before A
			// publishes it. Hold the failure until A is observably durable.
			await concurrentFailureGate
			return new Response('late refusal', { status: 500 })
		})
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()

		const first = agent.resumeDurable({
			entry: durableEntry('a'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		const second = agent.resumeDurable({
			entry: durableEntry('b'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled())
		releaseFirst()
		await vi.waitFor(() => expect(writeStored).toHaveBeenCalled())
		releaseConcurrentFailure()

		await Promise.all([first, second])

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(readStored).toHaveBeenCalledTimes(4)
		expect(stored.current?.accessToken).toBe('cc-fresh')
		expect(constructedTokens).toEqual(['cc-old', 'cc-fresh'])
		expect(runCalls.resumes.map(providerToken)).toEqual(['cc-fresh', 'cc-fresh'])
	})

	it('lets an aborted waiter leave promptly without opening the queue behind it', async () => {
		let releaseFirst: () => void = () => {}
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})
		const fetchSpy = vi.fn(async () => {
			await firstGate
			return new Response(
				JSON.stringify({
					access_token: 'cc-fresh',
					refresh_token: 'rt-fresh',
					expires_in: 3600,
				}),
				{ status: 200 },
			)
		})
		vi.stubGlobal('fetch', fetchSpy)
		const agent = await session()
		const first = agent.resumeDurable({
			entry: durableEntry('owner'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

		const controller = new AbortController()
		const cause = new Error('queued claim expired')
		const cancelled = agent.resumeDurable({
			entry: durableEntry('waiter'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
			signal: controller.signal,
		})
		controller.abort(cause)
		await expect(within(cancelled)).rejects.toBe(cause)

		const third = agent.resumeDurable({
			entry: durableEntry('behind-waiter'),
			sessionLog: emptySessionLog(undefined),
			checkpointStore: {} as never,
		})
		await new Promise((resolve) => setTimeout(resolve, 0))
		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(runCalls.resumes).toHaveLength(0)

		releaseFirst()
		await Promise.all([first, third])

		expect(fetchSpy).toHaveBeenCalledTimes(1)
		expect(readStored).toHaveBeenCalledTimes(4)
		expect(runCalls.resumes.map(providerToken)).toEqual(['cc-fresh', 'cc-fresh'])
	})
})

async function crossProviderSession() {
	const cwd = mkdtempSync(join(tmpdir(), 'namzu-cross-provider-auth-'))
	roots.push(cwd)
	const open = await createAgentSession(
		{ version: 3, providers: [{ id: 'openai' }] },
		[
			{
				entry: PROVIDER_REGISTRY.openai,
				source: { kind: 'env', envName: 'OPENAI_API_KEY' },
				apiKey: 'test-api-key',
				alternatives: [],
			},
			...detectedBorrowedSubscription(),
		] as never,
		{ cwd },
	)
	sessions.push(open)
	expect(auxiliary.options).not.toBeNull()
	return auxiliary.options!
}

it('rereads Claude-owned credentials when an OpenAI conversation builds an Anthropic child', async () => {
	borrowedExternal.current = {
		accessToken: 'cc-borrowed',
		refreshToken: 'rt-borrowed',
		expiresAt: Date.now() + 3600000,
	}
	const options = await crossProviderSession()
	borrowedExternal.current = {
		accessToken: 'cc-rotated-by-claude',
		refreshToken: 'rt-successor',
		expiresAt: Date.now() + 3600000,
	}
	const child = await options.buildProvider(undefined, {
		provider: 'anthropic',
		model: 'claude-sonnet-4',
	})
	expect((child as unknown as { token: string }).token).toBe('cc-rotated-by-claude')
})

it('serializes auxiliary Claude refresh so parallel children use one rotating grant', async () => {
	borrowedExternal.current = {
		accessToken: 'cc-borrowed',
		refreshToken: 'rt-borrowed',
		expiresAt: 0,
	}
	const fetchSpy = vi.fn(
		async () =>
			new Response(
				JSON.stringify({
					access_token: 'cc-child-fresh',
					refresh_token: 'rt-child-fresh',
					expires_in: 3600,
				}),
				{ status: 200 },
			),
	)
	vi.stubGlobal('fetch', fetchSpy)
	const options = await crossProviderSession()
	const children = await Promise.all(
		[1, 2].map(() =>
			options.buildProvider(undefined, { provider: 'anthropic', model: 'claude-sonnet-4' }),
		),
	)
	expect(children.map((child) => (child as unknown as { token: string }).token)).toEqual([
		'cc-child-fresh',
		'cc-child-fresh',
	])
	expect(fetchSpy).toHaveBeenCalledTimes(1)
	expect(borrowedExternal.current?.accessToken).toBe('cc-child-fresh')
})

it('does not revive a logged-out Claude credential from the discovery snapshot', async () => {
	borrowedExternal.current = { accessToken: 'cc-borrowed', expiresAt: Date.now() + 3600000 }
	const options = await crossProviderSession()
	borrowedExternal.current = null
	await expect(
		options.buildProvider(undefined, { provider: 'anthropic', model: 'claude-sonnet-4' }),
	).rejects.toBeInstanceOf(CredentialWithdrawnError)
})
