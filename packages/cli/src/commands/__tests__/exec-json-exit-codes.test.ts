/**
 * What `exec --json`'s exit code says, case by case.
 *
 * The command had a stated rule — *started and failed → 0; refused to start →
 * non-zero* — that did not sort the cases it was applied to. An unknown option,
 * a missing prompt, a `--cwd` that is not there and a tool server that will not
 * connect are all refusals to start, and all four exited `0` while an untrusted
 * folder exited `77`.
 *
 * The axis that does sort them, and which every assertion below is an
 * instance of: **can the caller reach the turn it asked for by changing what it
 * sends?**
 *
 * Every case asserts three things together, because each one alone is
 * satisfiable by a defect. The code, so a host branching on `$?` is right; the
 * `error` event, so the reason is on the stream a host actually reads; and the
 * terminating `done`, because the NDJSON contract is that every turn ends with
 * one and a refusal that forgot it would leave a line-scanner waiting forever.
 *
 * These tests read the handler's RETURN VALUE. Every existing test of this
 * command discards it, which is why moving four cases across the line broke
 * none of them.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { openSessions } from '../../integrations/sessions/store.js'
import { fakeAgentSession } from '../../tui/__fixtures__/agent-session.js'
import { createAgentSession, probeAgentSession } from '../../tui/agent.js'
import type { CommandContext } from '../types.js'
import { execJsonCommand } from './exec-json-command.js'

vi.mock('../../integrations/sessions/store.js', () => ({
	openSessions: vi.fn(async () => ({}) as never),
	resolveConversation: vi.fn(async () => 'conv-1' as never),
	loadConversation: vi.fn(async () => []),
	closeSessions: vi.fn(),
}))

const trusted = { value: true }
vi.mock('../../integrations/trust/store.js', () => ({
	trustListProblem: () => undefined,
	isTrusted: () => trusted.value,
	trustDir: () => {},
}))

vi.mock('../../tui/agent.js', () => ({
	probeAgentSession: vi.fn(async () => ({
		preferences: { version: 3, providers: [{ id: 'anthropic' }], subagents: { active: [] } },
		needsRepickReason: null,
		credentialGap: null,
		detected: [],
	})),
	createAgentSession: vi.fn(async () => fakeAgentSession()),
}))

const ctx = { config: {} } as unknown as CommandContext

let stdinWasTTY: boolean | undefined

/** Run the command and keep BOTH halves of what it answered. */
async function run(rawArgs: string[]): Promise<{ code: number; out: string }> {
	const lines: string[] = []
	const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
		lines.push(String(chunk))
		return true
	})
	try {
		const code = (await execJsonCommand.handler({ rawArgs, ctx } as never)) as number
		return { code, out: lines.join('') }
	} finally {
		spy.mockRestore()
	}
}

/** Assert the shared half: it said why, and it ended the stream. */
function reported({ out }: { out: string }): void {
	expect(out, 'the failure was not on the stream').toContain('"kind":"error"')
	expect(out, 'the stream was left unterminated').toContain('"kind":"done"')
}

beforeEach(() => {
	// A terminal, so the stateless path reads nothing rather than waiting on a
	// pipe vitest never closes — the same reason, and the same note, as
	// `a-named-conversation-is-not-substituted`.
	stdinWasTTY = process.stdin.isTTY
	Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true })
	trusted.value = true
	vi.mocked(openSessions).mockImplementation(async () => ({}) as never)
	vi.mocked(probeAgentSession).mockImplementation(async () => ({
		preferences: { version: 3, providers: [{ id: 'anthropic' }], subagents: { active: [] } },
		needsRepickReason: null,
		credentialGap: null,
		detected: [],
	}))
	vi.mocked(createAgentSession).mockImplementation(async () => fakeAgentSession())
})

afterEach(() => {
	Object.defineProperty(process.stdin, 'isTTY', { value: stdinWasTTY, configurable: true })
	vi.restoreAllMocks()
})

describe('one terminal event per streamed run', () => {
	it('reports MCP refusals before the turn and held drift before done', async () => {
		let changed = false
		vi.mocked(createAgentSession).mockResolvedValue(
			fakeAgentSession({
				mcpStatus: () => ({
					connected: [
						{
							name: 'tickets',
							toolCount: 1,
							tools: ['mcp__tickets__create'],
							refused: [{ kind: 'tools', name: 'delete', reason: 'denied' }],
							drift: { added: [], removed: [], changed: changed ? ['create'] : [] },
						},
					],
					failed: [],
				}),
				send: async function* () {
					changed = true
					yield { kind: 'done', stopReason: 'end_turn' }
				},
			}),
		)
		const { code, out } = await run(['hello'])
		expect(code).toBe(0)
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(events.filter((event) => event.kind === 'notice')).toEqual([
			{
				kind: 'notice',
				message: 'tool server "tickets": tools name refused by policy: delete (denied)',
			},
			{
				kind: 'notice',
				message: 'tool server "tickets": tool changed; earlier definition held: create',
			},
		])
		expect(events.at(-1)?.kind).toBe('done')
	})

	it('publishes the settled result separately from streamed candidates, into the keyed conversation', async () => {
		vi.mocked(createAgentSession).mockClear()
		vi.mocked(createAgentSession).mockResolvedValue(
			fakeAgentSession({
				send: async function* () {
					yield { kind: 'delta', text: 'Rejected candidate.' }
					yield { kind: 'delta', text: 'Corrected answer.' }
					yield { kind: 'done', stopReason: 'end_turn', text: 'Corrected answer.' }
				},
			}),
		)
		const { out, code } = await run(['--session', '0614a7ea-f67e-4e8a-b36c-6de629acfb18', 'hello'])
		expect(code).toBe(0)
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(events.filter((event) => event.kind === 'delta')).toHaveLength(2)
		expect(events.at(-1)).toEqual({
			kind: 'done',
			stopReason: 'end_turn',
			text: 'Corrected answer.',
		})
		// The kernel records the turn in the conversation's log while it runs;
		// the command hands the session that log rather than writing after it.
		expect(vi.mocked(createAgentSession).mock.calls.at(-1)?.[2]).toMatchObject({
			scope: { sessionId: 'conv-1' },
			conversationSessions: {},
		})
	})

	it('includes a failed turn’s explanation in its final result', async () => {
		const message = 'Stopped after 4 identical validation failures for "edit" in this turn.'
		vi.mocked(createAgentSession).mockResolvedValue(
			fakeAgentSession({
				send: async function* () {
					yield { kind: 'error', message }
				},
			}),
		)

		const { code, out } = await run(['add a line'])
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(code).toBe(0)
		expect(events.filter((event) => event.kind === 'done')).toEqual([
			{ kind: 'done', stopReason: 'error', text: message },
		])
		expect(events.at(-2)).toEqual({ kind: 'error', message })
		expect(events.at(-1)?.kind).toBe('done')
	})

	it('runs a stateless turn in an in-memory log, writing nothing', async () => {
		vi.mocked(createAgentSession).mockClear()
		const { code } = await run(['hello'])
		expect(code).toBe(0)
		const options = vi.mocked(createAgentSession).mock.calls.at(-1)?.[2]
		expect(options).toMatchObject({ ephemeral: true })
		expect(options).not.toHaveProperty('conversationSessions')
	})

	it('exits 75 with turn_in_progress when the keyed conversation already has an active turn', async () => {
		vi.mocked(createAgentSession).mockResolvedValue(
			fakeAgentSession({
				send: async function* () {
					yield {
						kind: 'error',
						message: 'This conversation already has a paused turn.',
						turnInProgress: {
							sessionId: 'conv-1',
							activeTurnId: '019a0000-0000-7000-8000-00000000abcd',
							state: 'paused',
						},
					}
				},
			}),
		)
		const { out, code } = await run(['--session', '0614a7ea-f67e-4e8a-b36c-6de629acfb18', 'hello'])
		expect(code).toBe(75)
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(events).toContainEqual(
			expect.objectContaining({
				kind: 'error',
				code: 'turn_in_progress',
				turnInProgress: expect.objectContaining({
					activeTurnId: '019a0000-0000-7000-8000-00000000abcd',
					state: 'paused',
				}),
			}),
		)
		expect(events.at(-1)).toMatchObject({ kind: 'done', sessionId: 'conv-1' })
	})

	describe('a conversation whose last turn was interrupted', () => {
		const INTERRUPTED = {
			kind: 'error' as const,
			message: 'This conversation already has a interrupted reply.',
			turnInProgress: {
				sessionId: 'conv-1',
				activeTurnId: '019a0000-0000-7000-8000-00000000abcd',
				state: 'interrupted' as const,
			},
		}
		const sessionWith = (closeUncheckpointedTurn: (turnId: never) => Promise<boolean>) => {
			let sends = 0
			return fakeAgentSession({
				closeUncheckpointedTurn,
				send: async function* () {
					sends += 1
					if (sends === 1) {
						yield INTERRUPTED
						return
					}
					yield { kind: 'done', stopReason: 'end_turn', text: 'fresh' }
				},
			})
		}

		it('closes a turn with no checkpoint, says so once, and starts the new turn', async () => {
			const close = vi.fn(async () => true)
			vi.mocked(createAgentSession).mockResolvedValue(sessionWith(close))
			const { out, code } = await run(['--session', '0614a7ea-f67e-4e8a-b36c-6de629acfb18', 'hi'])
			expect(code).toBe(0)
			expect(close).toHaveBeenCalledWith('019a0000-0000-7000-8000-00000000abcd')
			const events = out
				.trim()
				.split('\n')
				.map((line) => JSON.parse(line))
			expect(events.filter((event) => event.kind === 'notice')).toHaveLength(1)
			expect(events.some((event) => event.code === 'turn_in_progress')).toBe(false)
			expect(events.at(-1)).toMatchObject({ kind: 'done', text: 'fresh' })
		})

		it('still exits 75 when the interrupted turn has a checkpoint', async () => {
			vi.mocked(createAgentSession).mockResolvedValue(sessionWith(async () => false))
			const { out, code } = await run(['--session', '0614a7ea-f67e-4e8a-b36c-6de629acfb18', 'hi'])
			expect(code).toBe(75)
			expect(out).toContain('turn_in_progress')
		})
	})

	it('keeps the stop reason and emits done once', async () => {
		const { out, code } = await run(['hello'])
		expect(code).toBe(0)
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(events.filter((event) => event.kind === 'done')).toEqual([
			{ kind: 'done', stopReason: 'end_turn' },
		])
		expect(events.at(-1)?.kind).toBe('done')
	})
	it('reports a stream exception before a single terminal event', async () => {
		vi.mocked(createAgentSession).mockResolvedValue(
			fakeAgentSession({
				send: async function* () {
					yield { kind: 'done', stopReason: 'end_turn' }
					throw new Error('stream teardown failed')
				},
			}),
		)
		const { out } = await run(['hello'])
		const events = out
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
		expect(events.filter((event) => event.kind === 'done')).toHaveLength(1)
		expect(events.at(-1)?.kind).toBe('done')
		expect(out).toContain('stream teardown failed')
	})
})

describe('exit 0 — the caller can reach the turn by sending something else', () => {
	it('an unknown option', async () => {
		const r = await run(['--format', 'json', 'hello'])
		expect(r.code).toBe(0)
		reported(r)
	})

	it('no prompt at all', async () => {
		const r = await run([])
		expect(r.code).toBe(0)
		reported(r)
	})

	it('a --cwd that does not exist', async () => {
		const r = await run(['--cwd', join(tmpdir(), 'namzu-no-such-dir-xyz'), 'hello'])
		expect(r.code).toBe(0)
		reported(r)
	})

	it('a --permission-mode that is not a mode', async () => {
		const r = await run(['--permission-mode', 'whatever', 'hello'])
		expect(r.code).toBe(0)
		reported(r)
	})

	it('an interactive command named headlessly', async () => {
		const r = await run(['/help'])
		expect(r.code).toBe(0)
		reported(r)
		expect(r.out).toContain('interactive')
	})

	it('a provider id that is not a provider', async () => {
		// `--provider` is a flag, so this is the caller's own text and the caller
		// fixes it. It arrives through the same `hasProvider === false` branch as
		// four environment failures, which is why the session has to say WHICH —
		// see the classification test in `agent-classifies-its-refusal`.
		vi.mocked(createAgentSession).mockImplementation(async () =>
			fakeAgentSession({
				hasProvider: false,
				errorHint: 'Unknown provider "not-a-provider" — pick another.',
				errorKind: 'invocation',
			}),
		)
		const r = await run(['--provider', 'not-a-provider', 'hello'])
		expect(r.code).toBe(0)
		reported(r)
	})

	it('a turn that started and then failed', async () => {
		// Unchanged, and the case the whole in-band contract is built for: the
		// turn ran, the host renders the failure, and retrying may well work.
		vi.mocked(createAgentSession).mockImplementation(async () =>
			fakeAgentSession({
				send: async function* () {
					yield { kind: 'error', message: 'the provider returned 503' } as never
					yield { kind: 'done' } as never
				},
			}),
		)
		const r = await run(['hello'])
		expect(r.code).toBe(0)
		expect(r.out).toContain('503')
	})

	it('a turn that paused forwards its checkpoint and still terminates in band', async () => {
		vi.mocked(createAgentSession).mockImplementation(async () =>
			fakeAgentSession({
				send: async function* () {
					yield {
						kind: 'paused',
						checkpointId: 'b1039b53-5dda-40f1-a6db-6f54a4e9374d',
						reason: 'slow down',
						failure: {
							code: 'provider_error',
							message: 'slow down',
							retryable: true,
							details: { providerCode: 'rate_limit', retryAfterMs: 4_000 },
						},
					} as never
				},
			}),
		)
		const r = await run(['hello'])

		expect(r.code).toBe(0)
		expect(r.out).toContain('"kind":"paused"')
		expect(r.out).toContain('"checkpointId":"b1039b53-5dda-40f1-a6db-6f54a4e9374d"')
		expect(r.out).toContain('"retryAfterMs":4000')
		expect(r.out).toContain('"kind":"done"')
	})
})

describe('exit 1 — nothing the caller sends changes it', () => {
	it('a named conversation that cannot be opened', async () => {
		// The case #314 put on the wrong side. `resolveConversation` creates the
		// key on first use, so this can never be a key the host got wrong — the
		// only way here is the store itself, an unwritable `.namzu` or a corrupt
		// map file, and a host treating 0 as "render it and move on" would loop on
		// it.
		vi.mocked(openSessions).mockImplementation(async () => {
			throw new Error('EACCES: permission denied')
		})
		const r = await run(['--session', 'nightly', 'hello'])
		expect(r.code).toBe(1)
		reported(r)
	})

	it('no LLM provider available at all', async () => {
		vi.mocked(probeAgentSession).mockImplementation(async () => ({
			preferences: null,
			needsRepickReason: null,
			credentialGap: null,
			detected: [],
		}))
		const r = await run(['hello'])
		expect(r.code).toBe(1)
		reported(r)
	})

	it('a session that came up without a provider for an environment reason', async () => {
		vi.mocked(createAgentSession).mockImplementation(async () =>
			fakeAgentSession({
				hasProvider: false,
				errorHint: 'No credential found for Anthropic.',
				errorKind: 'environment',
			}),
		)
		const r = await run(['hello'])
		expect(r.code).toBe(1)
		reported(r)
	})

	it('a declared tool server that is not there', async () => {
		// Declared in `namzu.config.json`, not in the invocation, so no argument
		// brings it up. `namzu exec` already exits 1 here.
		vi.mocked(createAgentSession).mockImplementation(async () =>
			fakeAgentSession({ mcpFailed: [{ name: 'tickets', reason: 'ENOENT' }] as never }),
		)
		const r = await run(['hello'])
		expect(r.code).toBe(1)
		reported(r)
		expect(r.out).toContain('tickets')
	})

	it('a command file that will not parse', async () => {
		// The other half of the expansion refusal. No prompt fixes a file.
		const dir = mkdtempSync(join(tmpdir(), 'namzu-cmds-'))
		mkdirSync(join(dir, '.namzu', 'commands'), { recursive: true })
		// Frontmatter that opens and never closes — the reader's own definition of
		// a file it cannot use.
		writeFileSync(join(dir, '.namzu', 'commands', 'broken.md'), '---\ndescription: half a file\n')
		const r = await run(['--cwd', dir, '/broken', 'go'])
		expect(r.code).toBe(1)
		reported(r)
		expect(r.out, 'the reader did not say what was wrong with the file').toContain('frontmatter')
	})
})

describe('exit 77 — only a person can change it', () => {
	it('an untrusted folder', async () => {
		// Kept to this one condition. Being unambiguous is 77's entire
		// justification, and widening it spends the only thing it has.
		trusted.value = false
		const r = await run(['hello'])
		expect(r.code).toBe(77)
		reported(r)
	})
})

describe('flags this command does not implement', () => {
	it('refuses --continue rather than quietly running stateless', async () => {
		// The shared parser accepts both; this command reads neither. A host that
		// asked to reopen a conversation was given a fresh one, reported as an
		// ordinary success — the worst cell in the table this file is about, and
		// the one no exit code could have rescued.
		const r = await run(['--continue', 'hello'])
		expect(r.code).toBe(0)
		reported(r)
		expect(r.out, 'the refusal does not say what to use instead').toContain('--session')
	})

	it('refuses --resume the same way', async () => {
		const r = await run(['--resume', '5be5e0e7-6c3c-4013-971a-f75c0d2d2538', 'hello'])
		expect(r.code).toBe(0)
		reported(r)
		expect(r.out).toContain('--session')
	})
})

it('keeps own usage separate and carries the latest tree snapshot into a synthesized terminal event', async () => {
	const budget = {
		limit: 1_000,
		ownTokens: 90,
		treeTokens: 250,
		reservedTokens: 0,
		remainingTokens: 750,
		inFlightRequests: 0,
		unresolvedRequests: 0,
		unsettledChildren: 0,
		poisoned: false,
	}
	vi.mocked(createAgentSession).mockImplementation(async () =>
		fakeAgentSession({
			send: async function* () {
				yield {
					kind: 'usage',
					totalTokens: 90,
					cost: { totalCost: 0, cacheDiscount: 0, unpricedTokens: 90 },
					budget,
				}
				yield { kind: 'error', message: 'stopped', budget }
			},
		}),
	)
	const result = await run(['hello'])
	const events = result.out
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
	expect(events.find((event) => event.kind === 'usage')).toMatchObject({ totalTokens: 90, budget })
	expect(events.at(-1)).toEqual({ kind: 'done', stopReason: 'error', text: 'stopped', budget })
})
