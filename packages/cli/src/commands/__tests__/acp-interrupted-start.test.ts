import { spawn } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { asSessionId, currentPlace, turnHolder } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import {
	closeSessions,
	openSessions,
	readConversationFacts,
} from '../../integrations/sessions/store.js'
import { holderIsGone, readProviderRetryStatus } from '../acp-provider-retry.js'
import { type AcpRuntimeDependencies, createCliAcpRuntime } from '../acp.js'
import { interruptedAtStart } from './support/interrupted-at-start.js'

let root: string
let state: Awaited<ReturnType<typeof openSessions>>
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), 'namzu-interrupted-start-'))
	vi.stubEnv('NAMZU_HOME', join(root, 'state'))
	state = await openSessions(root, { stateRoot: join(root, 'state') })
})
afterEach(() => {
	closeSessions(state)
	vi.unstubAllEnvs()
	removeTempDir(root)
})

function runtime(createSession?: unknown) {
	return createCliAcpRuntime(
		{ config: {}, formatter: { name: 'text', print: () => {}, info: () => {}, error: () => {} } },
		{
			probe: async () => ({
				preferences: {
					version: 3,
					providers: [{ id: 'zen', model: 'original-model' }],
					subagents: { active: [] },
				},
				detected: [],
				needsRepickReason: null,
			}),
			...(createSession ? { createSession } : {}),
			decideTrust: ({ cwd }: { cwd: string }) => ({ allowed: true, cwd }),
			resolveProjectContext: (ctx: unknown) => ctx,
			resolveSession: async (sessionId: string) => ({ sessionId: asSessionId(sessionId) }),
			openSessions: (cwd: string) => openSessions(cwd, { stateRoot: join(root, 'state') }),
		} as unknown as AcpRuntimeDependencies,
	)
}

/** A process id that belonged to a process that has exited: awaited, not slept for. */
async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
	const pid = child.pid
	if (pid === undefined) throw new Error('could not start a child')
	await new Promise<void>((resolve) => child.once('exit', () => resolve()))
	return pid
}

describe('a reply whose host went away in its first instant', () => {
	it('is read, not changed, by the durable status alone', async () => {
		const f = await interruptedAtStart(state)
		expect((await f.log.activeTurn())?.state).toBe('interrupted')
		// The status is a read: whatever it says, it closes nothing. Closing is the host's act.
		await readProviderRetryStatus(state, f.sessionId)
		expect((await f.log.activeTurn())?.state).toBe('interrupted')
	})

	it('is settled as stopped when the next host asks whether the conversation can go on', async () => {
		const f = await interruptedAtStart(state)
		const host = runtime()
		try {
			// The Desktop asks this before every message, and a refusal here is what the person reads.
			expect(await host.providerRetryStatus?.(f.sessionId, root)).toEqual({})
			expect(await f.log.activeTurn()).toBeNull()
			const facts = await readConversationFacts(state, f.sessionId)
			expect(facts?.activeTurn).toBeUndefined()
			const records = (await f.log.readAll()).entries.map((entry) => entry.record)
			const closing = records.find((record) => record.type === 'turn_failed')
			expect(closing).toMatchObject({ turnId: f.turnId })
			// The person's message stays in the conversation: it was sent, and it is not taken back.
			expect(records.some((record) => record.type === 'message' && record.role === 'user')).toBe(
				true,
			)
		} finally {
			await host.close()
		}
	})

	it('is closed by a message sent to a host that never asked, instead of refusing it', async () => {
		const f = await interruptedAtStart(state)
		const send = vi.fn((_messages: unknown, _options: unknown) =>
			(async function* () {
				yield { kind: 'done', stopReason: 'end_turn' } as const
			})(),
		)
		const host = runtime(
			vi.fn(async () => ({
				hasProvider: true,
				errorHint: null,
				mcpFailed: [],
				close: async () => {},
				send,
				reasoningEffortLevels: [],
				reasoningEffortDefault: undefined,
				presenter: {
					presentCall: () => ({ kind: 'generic', label: 'Fixture' }),
					presentResult: () => ({ kind: 'generic', label: 'Fixture' }),
				},
			})),
		)
		try {
			await host.gateway.prompt({
				sessionId: f.sessionId,
				cwd: root,
				signal: new AbortController().signal,
				onEvent: () => {},
				ask: async () => ({ kind: 'reject' as const }),
				history: [],
				filesystem: undefined,
				prompt: 'Carry on',
			})
			// The host closes it before the message goes to the kernel, so the turn is over by then.
			expect(send).toHaveBeenCalledTimes(1)
			expect(await f.log.activeTurn()).toBeNull()
		} finally {
			await host.close()
		}
	})

	it('keeps the refusal while another host still holds the conversation', async () => {
		const f = await interruptedAtStart(state, { stillHeld: true })
		const host = runtime()
		try {
			const status = await host.providerRetryStatus?.(f.sessionId, root)
			expect(status?.notice).toContain('active turn to settle')
			expect((await f.log.activeTurn())?.state).toBe('running')
		} finally {
			await f.log.release(f.lease)
			await host.close()
		}
	})

	it('is settled when the host was killed and its lease is still unexpired', async () => {
		const pid = await deadPid()
		const f = await interruptedAtStart(state, {
			stillHeld: true,
			holder: (turnId) => turnHolder(turnId, { pid }),
		})
		// The killed host gave nothing back: its lease reads as live, and so as running.
		expect((await f.log.activeTurn())?.state).toBe('running')
		const host = runtime()
		try {
			expect(await host.providerRetryStatus?.(f.sessionId, root)).toEqual({})
			expect(await f.log.activeTurn()).toBeNull()
			const records = (await f.log.readAll()).entries.map((entry) => entry.record)
			expect(records.some((record) => record.type === 'turn_failed')).toBe(true)
			expect(records.some((record) => record.type === 'message' && record.role === 'user')).toBe(
				true,
			)
			// The conversation takes a new turn at once.
			const lease = await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })
			expect(lease).not.toBeNull()
		} finally {
			await host.close()
		}
	})

	it('keeps the refusal when the host named in the lease is still alive', async () => {
		// This test process stands for a live host on this machine that is not the asker: its parent.
		const f = await interruptedAtStart(state, {
			stillHeld: true,
			holder: (turnId) => turnHolder(turnId, { pid: process.ppid }),
		})
		const host = runtime()
		try {
			const status = await host.providerRetryStatus?.(f.sessionId, root)
			expect(status?.notice).toContain('active turn to settle')
			expect((await f.log.activeTurn())?.state).toBe('running')
		} finally {
			await f.log.release(f.lease)
			await host.close()
		}
	})

	it('keeps the refusal when the dead process id was issued in another place', async () => {
		// The hole: a folder shared between two process tables. This host cannot tell a live process
		// of the other place from one that does not exist, so it must not close the turn.
		const pid = await deadPid()
		const f = await interruptedAtStart(state, {
			stillHeld: true,
			holder: (turnId) => turnHolder(turnId, { pid, place: 'ffffffffffff' }),
		})
		const host = runtime()
		try {
			const status = await host.providerRetryStatus?.(f.sessionId, root)
			expect(status?.notice).toContain('active turn to settle')
			expect((await f.log.activeTurn())?.state).toBe('running')
			const records = (await f.log.readAll()).entries.map((entry) => entry.record)
			expect(records.some((record) => record.type === 'turn_failed')).toBe(false)
		} finally {
			await f.log.release(f.lease)
			await host.close()
		}
	})

	it('keeps the refusal when the dead process id carries no place (an older version wrote it)', async () => {
		const pid = await deadPid()
		const f = await interruptedAtStart(state, {
			stillHeld: true,
			holder: (turnId) => `namzu:${pid}:${turnId}`,
		})
		const host = runtime()
		try {
			const status = await host.providerRetryStatus?.(f.sessionId, root)
			expect(status?.notice).toContain('active turn to settle')
			expect((await f.log.activeTurn())?.state).toBe('running')
		} finally {
			await f.log.release(f.lease)
			await host.close()
		}
	})

	describe('a reply that finished while its host was killed before giving the conversation back', () => {
		/** The turn is closed and the lease, named by `holder`, is still held and unexpired. */
		async function finishedButHeld(holder: (turnId: string) => string) {
			const f = await interruptedAtStart(state)
			const closer = await f.log.claim({ holder: 'closer', ttlMs: 60_000 })
			if (!closer) throw new Error('Fixture writer unavailable')
			await f.log.abandonTurn(closer, f.turnId, 'closed for the test')
			await f.log.release(closer)
			expect(await f.log.activeTurn()).toBeNull()
			// The host that ran the reply took the lease for its last records and never gave it back.
			const lease = await f.log.claim({ holder: holder(f.turnId), ttlMs: 5 * 60_000 })
			if (!lease) throw new Error('Fixture writer unavailable')
			return { ...f, lease }
		}

		it('is free again as soon as the next host asks, not after the lease runs out', async () => {
			const pid = await deadPid()
			const f = await finishedButHeld((turnId) => turnHolder(turnId, { pid }))
			// Before: the killed host's lease reads as live, so the next writer is refused.
			expect(await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })).toBeNull()
			const host = runtime()
			try {
				expect(await host.providerRetryStatus?.(f.sessionId, root)).toEqual({})
				const lease = await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })
				expect(lease).not.toBeNull()
			} finally {
				await host.close()
			}
		})

		it('is free again for a message sent to a host that never asked', async () => {
			const pid = await deadPid()
			const f = await finishedButHeld((turnId) => turnHolder(turnId, { pid }))
			const send = vi.fn((_messages: unknown, _options: unknown) =>
				(async function* () {
					yield { kind: 'done', stopReason: 'end_turn' } as const
				})(),
			)
			const host = runtime(
				vi.fn(async () => ({
					hasProvider: true,
					errorHint: null,
					mcpFailed: [],
					close: async () => {},
					send,
					reasoningEffortLevels: [],
					reasoningEffortDefault: undefined,
					presenter: {
						presentCall: () => ({ kind: 'generic', label: 'Fixture' }),
						presentResult: () => ({ kind: 'generic', label: 'Fixture' }),
					},
				})),
			)
			try {
				await host.gateway.prompt({
					sessionId: f.sessionId,
					cwd: root,
					signal: new AbortController().signal,
					onEvent: () => {},
					ask: async () => ({ kind: 'reject' as const }),
					history: [],
					filesystem: undefined,
					prompt: 'Carry on',
				})
				expect(send).toHaveBeenCalledTimes(1)
				expect(await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })).not.toBeNull()
			} finally {
				await host.close()
			}
		})

		it('is left held while the process named in the lease is still alive', async () => {
			const f = await finishedButHeld((turnId) => turnHolder(turnId, { pid: process.ppid }))
			const host = runtime()
			try {
				await host.providerRetryStatus?.(f.sessionId, root)
				expect(await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })).toBeNull()
			} finally {
				await f.log.release(f.lease)
				await host.close()
			}
		})

		it('is left held when the dead process id was issued in another place', async () => {
			const pid = await deadPid()
			const f = await finishedButHeld((turnId) =>
				turnHolder(turnId, { pid, place: 'ffffffffffff' }),
			)
			const host = runtime()
			try {
				await host.providerRetryStatus?.(f.sessionId, root)
				expect(await f.log.claim({ holder: 'next-host', ttlMs: 60_000 })).toBeNull()
			} finally {
				await f.log.release(f.lease)
				await host.close()
			}
		})
	})

	it('reads a holder as gone only for a turn-shaped name, in this place, with no process behind it', () => {
		const here = currentPlace()
		const dead = () => false
		const mine = (turnId: string, pid = 4242) => turnHolder(turnId, { pid, place: here })
		expect(holderIsGone(mine('turn_1'), 'turn_1', dead)).toBe(true)
		expect(holderIsGone(mine('turn_1'), 'turn_2', dead)).toBe(false)
		expect(holderIsGone('host-that-is-gone', 'turn_1', dead)).toBe(false)
		expect(holderIsGone(mine('turn_1', process.pid), 'turn_1', dead)).toBe(false)
		expect(holderIsGone(mine('turn_1'), 'turn_1', () => true)).toBe(false)
		// Another place, or none: a process id proves nothing there.
		const elsewhere = turnHolder('turn_1', { pid: 4242, place: '000000000000' })
		expect(holderIsGone(elsewhere, 'turn_1', dead)).toBe(false)
		expect(holderIsGone('namzu:4242:turn_1', 'turn_1', dead)).toBe(false)
		// The place is injected: the same name is gone from its own place and not from another.
		const there = turnHolder('turn_1', { pid: 4242, place: 'abcdefabcdef' })
		expect(holderIsGone(there, 'turn_1', dead, 'abcdefabcdef')).toBe(true)
		expect(holderIsGone(there, 'turn_1', dead, 'abcdefabcdee')).toBe(false)
	})
})
