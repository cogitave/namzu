import type { BackgroundJob, PeerAgentNode } from '@namzu/sdk'
import { PEER_AGENTS_MAX, PeerRecordSchema } from '@namzu/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubagentActivity } from '../../integrations/subagents/activity.js'
import type { TeamMemberView } from '../../integrations/teams/view.js'
import type { WorkflowRunView } from '../../integrations/workflows/view.js'
import {
	FEED_LINGER_MS,
	askOf,
	buildAgentFeed,
	createAgentFeed,
	sessionDetailLine,
} from '../feed.js'

const NOW = 1_800_000_000_000

function agent(
	over: Partial<SubagentActivity> & Pick<SubagentActivity, 'viewId'>,
): SubagentActivity {
	return {
		agentId: 'general-purpose',
		description: over.viewId,
		prompt: 'SECRET PROMPT',
		batchId: 'b',
		workflowId: 'turn-1',
		workflowGroupId: 'g',
		phaseId: 'p',
		workflow: 'Delegated work',
		phase: 'Work',
		phaseSequence: 0,
		status: 'working',
		startedAt: NOW - 60_000,
		transcript: [],
		...over,
	}
}

function run(over: Partial<WorkflowRunView> = {}): WorkflowRunView {
	return {
		runId: 'r1',
		workflowId: 'wf:r1',
		groupId: 'g1',
		name: 'audit',
		description: '',
		status: 'running',
		startedAt: NOW - 120_000,
		phases: [
			{ index: 1, title: 'survey', declared: true },
			{ index: 2, title: 'review', declared: true },
		],
		agents: [
			{ index: 1, label: 'a', phaseIndex: 1, status: 'done', queuedAt: 0, tokens: 0, toolCalls: 0 },
			{
				index: 2,
				label: 'b',
				phaseIndex: 1,
				status: 'running',
				queuedAt: 0,
				tokens: 0,
				toolCalls: 0,
			},
			{
				index: 3,
				label: 'c',
				phaseIndex: 2,
				status: 'queued',
				queuedAt: 0,
				tokens: 0,
				toolCalls: 0,
			},
		],
		logs: [],
		...over,
	}
}

const none = { agents: [], runs: [], members: [], jobs: [] }
const job = (over: Partial<BackgroundJob>): BackgroundJob =>
	({
		id: 'j1',
		owner: 's',
		command: 'npm run test:watch',
		status: 'running',
		startedAt: NOW - 5000,
		...over,
	}) as BackgroundJob

describe('buildAgentFeed', () => {
	it('is empty for a session with nothing running', () => {
		expect(buildAgentFeed(none, NOW)).toEqual([])
	})

	it('lists a workflow with its phases as detail and its agents under it', () => {
		const nodes = buildAgentFeed(
			{
				...none,
				runs: [run()],
				agents: [
					agent({
						viewId: 'v1',
						description: 'scout',
						workflowId: 'wf:r1',
						workflowRunId: 'r1',
						latestActivity: 'reading x.ts',
					}),
					agent({
						viewId: 'v2',
						description: 'writer',
						workflowId: 'wf:r1',
						workflowRunId: 'r1',
						status: 'completed',
						completedAt: NOW - 1000,
					}),
				],
			},
			NOW,
		)
		expect(nodes[0]).toMatchObject({
			kind: 'workflow',
			state: 'working',
			name: 'audit',
			detail: 'survey 1/2 · review 0/1',
		})
		expect(nodes[1]).toMatchObject({
			kind: 'agent',
			parent: nodes[0]?.id,
			state: 'working',
			detail: 'general-purpose · reading x.ts',
		})
		expect(nodes[2]).toMatchObject({ state: 'finished', detail: 'done' })
	})

	it("lists plain agents, teammates and shell tasks, and leaves out monitors and a teammate's own agent row", () => {
		const member: TeamMemberView = {
			name: 'tester',
			viewId: 'vt',
			state: 'working',
			color: 'blue',
			since: 0,
		}
		const nodes = buildAgentFeed(
			{
				agents: [
					agent({
						viewId: 'v1',
						description: 'helper',
						status: 'failed',
						error: 'boom',
						completedAt: NOW - 1000,
					}),
					agent({
						viewId: 'vt',
						description: 'tests',
						latestActivity: 'running the billing tests',
					}),
				],
				runs: [],
				members: [
					member,
					{
						...member,
						name: 'ask',
						viewId: 'x',
						state: 'waiting',
						ask: { tool: 'bash', action: 'rm -r build' },
					},
				],
				jobs: [
					job({}),
					job({ id: 'm', kind: 'monitor' }),
					job({ id: 'j2', status: 'exited', exitCode: 2, exitedAt: NOW - 1000 }),
				],
			},
			NOW,
		)
		expect(nodes.map((n) => [n.kind, n.name, n.state, n.detail])).toEqual([
			['agent', 'helper', 'failed', 'failed · boom'],
			['teammate', '@tester', 'working', 'running the billing tests'],
			['teammate', '@ask', 'needs-you', 'needs approval · bash rm -r build'],
			['task', 'npm run test:watch', 'working', 'running'],
			['task', 'npm run test:watch', 'failed', 'failed · exit 2'],
		])
	})

	it('drops ended rows after the linger, and keeps running ones however old', () => {
		const old = NOW - FEED_LINGER_MS - 1
		const nodes = buildAgentFeed(
			{
				...none,
				agents: [
					agent({ viewId: 'old', status: 'completed', completedAt: old }),
					agent({ viewId: 'fresh', status: 'completed', completedAt: NOW - 1000 }),
					agent({ viewId: 'long', startedAt: 1 }),
				],
				runs: [run({ status: 'completed', endedAt: old })],
			},
			NOW,
		)
		expect(nodes.map((n) => n.name)).toEqual(['fresh', 'long'])
	})

	it('carries no prompt, makes text one safe line, and always satisfies the record schema', () => {
		const nodes = buildAgentFeed(
			{
				...none,
				agents: [
					agent({
						viewId: 'v',
						description: 'evil\u001b[31m\nname‮',
						latestActivity: 'x'.repeat(500),
					}),
				],
				jobs: [job({ command: 'echo "$TOKEN"\nrm -rf /' })],
			},
			NOW,
		)
		const text = JSON.stringify(nodes)
		expect(text).not.toContain('SECRET PROMPT')
		for (const bad of ['\u001b', '\u202e', '\\n']) expect(text).not.toContain(bad)
		const record = {
			v: 1,
			sessionId: 's',
			ref: 'abcdef',
			pid: 1,
			startedAt: 1,
			kind: 'tui',
			cwd: '/',
			permissionMode: 'default',
			state: 'idle',
			acceptsMessages: true,
			address: 'a',
			token: 't',
			protocol: 'namzu-peer/1',
			cliVersion: '1',
			agents: nodes,
		}
		const parsed = PeerRecordSchema.safeParse(record)
		expect(parsed.success ? 'ok' : parsed.error.message).toBe('ok')
	})

	it('stays within the cap, dropping the oldest ended rows first', () => {
		const many = Array.from({ length: PEER_AGENTS_MAX + 10 }, (_, n) =>
			agent({
				viewId: `v${n}`,
				...(n < 5 ? { status: 'completed' as const, completedAt: NOW - 100 - n } : {}),
				startedAt: NOW - n,
			}),
		)
		const nodes = buildAgentFeed({ ...none, agents: many }, NOW)
		expect(nodes).toHaveLength(PEER_AGENTS_MAX)
		expect(nodes.some((n) => n.state === 'finished')).toBe(false)
	})
})

describe('createAgentFeed', () => {
	afterEach(() => vi.useRealTimers())
	const row = (id: string): PeerAgentNode => ({
		id,
		kind: 'agent',
		state: 'working',
		name: id,
		since: 1,
	})

	it('publishes the first change off the caller, then at most once a second, with the latest list', () => {
		vi.useFakeTimers()
		vi.setSystemTime(NOW)
		const publish = vi.fn()
		const feed = createAgentFeed({ publish })
		feed.set([row('a')])
		// Not inside the call: the write is a disk sync and the caller is a render effect.
		expect(publish).not.toHaveBeenCalled()
		vi.advanceTimersByTime(0)
		expect(publish).toHaveBeenCalledTimes(1)
		feed.set([row('a'), row('b')])
		feed.set([row('a'), row('b'), row('c')])
		expect(publish).toHaveBeenCalledTimes(1)
		vi.advanceTimersByTime(999)
		expect(publish).toHaveBeenCalledTimes(1)
		vi.advanceTimersByTime(1)
		expect(publish).toHaveBeenCalledTimes(2)
		expect(feed.nodes().map((n) => n.id)).toEqual(['a', 'b', 'c'])
	})

	it('does not publish for a list that says what the last one said, nor after it is stopped', () => {
		vi.useFakeTimers()
		vi.setSystemTime(NOW)
		const publish = vi.fn()
		const feed = createAgentFeed({ publish })
		feed.set([row('a')])
		feed.set([row('a')])
		vi.advanceTimersByTime(0)
		expect(publish).toHaveBeenCalledTimes(1)
		feed.set([row('b')])
		feed.stop()
		vi.advanceTimersByTime(5000)
		expect(publish).toHaveBeenCalledTimes(1)
		feed.set([row('c')])
		expect(publish).toHaveBeenCalledTimes(1)
	})

	it('publishes an emptied list too, so the host stops showing what ended', () => {
		vi.useFakeTimers()
		vi.setSystemTime(NOW)
		const publish = vi.fn()
		const feed = createAgentFeed({ publish })
		feed.set([row('a')])
		vi.advanceTimersByTime(1000)
		feed.set([])
		vi.advanceTimersByTime(0)
		expect(publish).toHaveBeenCalledTimes(2)
		expect(feed.nodes()).toEqual([])
	})

	it('gives a start time that is not a number the value zero, never NaN', () => {
		const rows = buildAgentFeed({ ...none, jobs: [job({ startedAt: Number.NaN })] }, NOW)
		expect(rows).toHaveLength(1)
		expect(rows[0]?.since).toBe(0)
		expect(PeerRecordSchema.shape.agents.safeParse(rows).success).toBe(true)
	})
})

describe('a sub-agent waiting for approval', () => {
	it('reads needs approval with the tool and its target, from a call asked in its own session', () => {
		const rows = buildAgentFeed(
			{
				...none,
				agents: [
					agent({ viewId: 'one', sessionId: 'child-1' }),
					agent({ viewId: 'two', sessionId: 'child-2' }),
					agent({ viewId: 'three' }),
				],
				asks: [
					askOf('child-1', {
						name: 'edit',
						input: { file_path: 'db/schema.sql', content: 'SECRET' },
					}),
				],
			},
			NOW,
		)
		const byName = Object.fromEntries(rows.map((r) => [r.name, r]))
		expect(byName.one?.state).toBe('needs-you')
		expect(byName.one?.detail).toBe('needs approval · edit db/schema.sql')
		expect(byName.two?.state).toBe('working')
		expect(byName.three?.state).toBe('working')
		expect(JSON.stringify(rows)).not.toContain('SECRET')
		expect(PeerRecordSchema.shape.agents.safeParse(rows).success).toBe(true)
	})

	it('does not turn a finished agent back into one that waits', () => {
		const rows = buildAgentFeed(
			{
				...none,
				agents: [agent({ viewId: 'done', sessionId: 'c', status: 'completed', completedAt: NOW })],
				asks: [askOf('c', { name: 'bash', input: { command: 'ls' } })],
			},
			NOW,
		)
		expect(rows[0]?.state).toBe('finished')
	})

	it('names a call by the first of its file, command or address, cut short and made one line', () => {
		expect(
			askOf('s', { name: 'edit', input: { file_path: `src/${'x'.repeat(200)}` } }).target,
		).toHaveLength(60)
		expect(askOf('s', { name: 'webfetch', input: { url: 'https://a.test' } }).target).toBe(
			'https://a.test',
		)
		expect(askOf('s', { name: 'todo', input: 7 }).target).toBeUndefined()
	})
})

describe('the line a session row shows about itself', () => {
	it('is the question when one is open, else the last line of the latest reply, else nothing', () => {
		expect(sessionDetailLine({ question: 'Run migration 0042?', reply: 'done' })).toBe(
			'Run migration 0042?',
		)
		expect(sessionDetailLine({ reply: '# Done\n\nAll 12 tests pass.\n' })).toBe(
			'All 12 tests pass.',
		)
		expect(sessionDetailLine({ reply: '   \n\n' })).toBeUndefined()
		expect(sessionDetailLine({})).toBeUndefined()
	})

	it('is one safe line of at most 160 characters', () => {
		const line = sessionDetailLine({ reply: `ok\u0007${'y'.repeat(500)}` }) as string
		expect([...line].length).toBeLessThanOrEqual(160)
		expect(line).not.toContain('\u0007')
		expect(PeerRecordSchema.shape.detail.safeParse(line).success).toBe(true)
	})

	it('is carried by the feed, and a change asks for a write', () => {
		vi.useFakeTimers()
		vi.setSystemTime(NOW)
		const publish = vi.fn()
		const feed = createAgentFeed({ publish })
		feed.setDetail('first')
		vi.advanceTimersByTime(0)
		expect(publish).toHaveBeenCalledTimes(1)
		expect(feed.detail()).toBe('first')
		feed.setDetail('first')
		vi.advanceTimersByTime(5000)
		expect(publish).toHaveBeenCalledTimes(1)
		feed.setDetail(undefined)
		vi.advanceTimersByTime(1000)
		expect(publish).toHaveBeenCalledTimes(2)
		expect(feed.detail()).toBeUndefined()
	})
})

describe('agents launched under one workflow name', () => {
	it('hang under a workflow row of that name, which says how many are done and ends with its members', () => {
		const labelled = (viewId: string, over: Partial<SubagentActivity> = {}) =>
			agent({ viewId, workflow: 'audit', workflowGroupId: 'g-audit', ...over })
		const rows = buildAgentFeed(
			{
				...none,
				agents: [
					labelled('a'),
					labelled('b', { status: 'completed', completedAt: NOW }),
					agent({ viewId: 'plain' }),
				],
			},
			NOW,
		)
		const flow = rows.find((r) => r.kind === 'workflow')
		expect(flow).toMatchObject({ name: 'audit', state: 'working', detail: '1/2 done' })
		const under = rows.filter((r) => r.parent === flow?.id).map((r) => r.name)
		expect(under).toEqual(['a', 'b'])
		expect(rows.find((r) => r.name === 'plain')?.parent).toBeUndefined()
		expect(PeerRecordSchema.shape.agents.safeParse(rows).success).toBe(true)
	})

	it('leaves the list once every member ended and the linger passed', () => {
		const done = (viewId: string) =>
			agent({
				viewId,
				workflow: 'audit',
				workflowGroupId: 'g-audit',
				status: 'completed',
				completedAt: NOW - FEED_LINGER_MS - 1,
			})
		expect(buildAgentFeed({ ...none, agents: [done('a'), done('b')] }, NOW)).toEqual([])
	})
})

describe('secrets never reach a row or the record', () => {
	const SECRET = 'sk-live-ABCDEF1234567890'

	it('shows the program of a command, never its text', () => {
		const ask = askOf('s', {
			name: 'Bash',
			input: { command: `curl -H "Authorization: Bearer ${SECRET}" https://x` },
		})
		expect(ask.target).toBe('curl')
		expect(JSON.stringify(ask)).not.toContain(SECRET)
		expect(askOf('s', { name: 'Bash', input: { command: `API_KEY=${SECRET} make` } }).target).toBe(
			undefined,
		)
		expect(askOf('s', { name: 'Bash', input: { command: '/usr/bin/ls -la' } }).target).toBe('ls')
	})

	it('keeps an address without its credentials or query, and a file as it is', () => {
		expect(
			askOf('s', { name: 'webfetch', input: { url: `https://u:p@a.test/x?token=${SECRET}#f` } })
				.target,
		).toBe('https://a.test/x')
		expect(askOf('s', { name: 'edit', input: { file_path: 'db/schema.sql' } }).target).toBe(
			'db/schema.sql',
		)
		expect(askOf('s', { name: 'grep', input: { pattern: SECRET } }).target).toBeUndefined()
	})

	it('takes secret-shaped text out of the session line', () => {
		const lines = [
			`Done.\nexport API_KEY=${SECRET}...`,
			`Authorization: Bearer ${SECRET}`,
			`used ${SECRET} to log in`,
			'password: hunter2',
			'clone https://user:pw@host.test/repo',
		]
		for (const reply of lines) {
			const line = sessionDetailLine({ reply }) as string
			expect(line).not.toMatch(/sk-live|hunter2|user:pw|ABCDEF/u)
		}
		expect(sessionDetailLine({ question: `Use ${SECRET}?` })).not.toContain(SECRET)
		expect(sessionDetailLine({ reply: 'All 12 tests pass.' })).toBe('All 12 tests pass.')
	})

	it('takes it out of a row detail too', () => {
		const out = buildAgentFeed(
			{
				agents: [
					agent({
						viewId: 'a',
						status: 'working',
						latestActivity: `calling with token=${SECRET}`,
					}),
				],
				runs: [],
				members: [],
				jobs: [],
			},
			NOW,
		)
		expect(JSON.stringify(out)).not.toContain(SECRET)
	})
})
