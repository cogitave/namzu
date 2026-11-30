/**
 * What a session tells the host about its own agents. A sub-agent lives in the session's own
 * process and the host sees only a terminal, so the session writes a small list into the live
 * record it already publishes (`agents` in `PeerRecord`, written only inside a workspaces host).
 *
 * `buildAgentFeed` turns the session's four sources into that list: workflow runs with their
 * agents, plain agents, teammates and background shell tasks. It is bounded (at most
 * `PEER_AGENTS_MAX` rows, short single-line text) and carries no prompt, transcript or output.
 * `createAgentFeed` holds the latest list and asks for a publish at most once a second.
 */

import type { BackgroundJob, PeerAgentNode } from '@namzu/sdk'
import { PEER_AGENTS_MAX } from '@namzu/sdk'
import { sanitizeLine } from '../integrations/notifications/desktop/sanitize.js'
import {
	DEFAULT_AGENT_WORKFLOW,
	type SubagentActivity,
} from '../integrations/subagents/activity.js'
import type { TeamMemberView } from '../integrations/teams/view.js'
import type { WorkflowRunView } from '../integrations/workflows/view.js'
import { jobLabel } from '../tui/job-exit-row.js'

/** How long an ended agent, workflow or task stays in the list; the rail keeps them as long. */
export const FEED_LINGER_MS = 30_000
/** The least time between two writes of the record for this reason. */
export const FEED_MIN_GAP_MS = 1_000

const NAME_MAX = 80
const DETAIL_MAX = 160
const ID_MAX = 64

export interface FeedSources {
	/** The monitor's rows, a workflow's agents included (they carry `workflowRunId`). */
	readonly agents: readonly SubagentActivity[]
	readonly runs: readonly WorkflowRunView[]
	readonly members: readonly TeamMemberView[]
	readonly jobs: readonly BackgroundJob[]
	/** The calls waiting on the person right now, by the session that asked (a sub-agent's own session). */
	readonly asks?: readonly PendingAsk[]
}

/** One call a person has not answered yet, as far as a row needs it. */
export interface PendingAsk {
	/** The session the call was asked in; a sub-agent's is its own, never the conversation's. */
	readonly sessionId: string
	readonly tool: string
	readonly target?: string
}

const TARGET_KEYS = ['file_path', 'path'] as const

const SECRET_PATTERNS: readonly RegExp[] = [
	/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/giu,
	/\b[\w.-]*(?:key|token|secret|passw(?:or)?d|passwd|auth|credential|cookie)[\w.-]*\s*[=:]\s*\S+/giu,
	/\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|xox[a-z]|glpat|AKIA|AIza)[-_A-Za-z0-9]{8,}/gu,
	/\b[A-Fa-f0-9]{32,}\b/gu,
	/\b[A-Za-z0-9+/_-]{40,}={0,2}/gu,
	/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/giu,
]

/** Takes out what looks like a secret: key=value pairs, Bearer strings, well-known key shapes, long tokens. */
export function redactSecrets(text: string): string {
	let out = text
	for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, '…')
	return out
}

/** A command reduced to its program name; anything that is not a plain name (an assignment, a path with secrets) is dropped. */
function programOf(command: string): string {
	const first = command.trim().split(/\s+/u)[0] ?? ''
	const base = first.split('/').at(-1) ?? ''
	return /^[A-Za-z][\w.+-]{0,31}$/u.test(base) ? base : ''
}

/** An address without its credentials, query or fragment. */
function addressOf(url: string): string {
	try {
		const u = new URL(url)
		return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`
	} catch {
		return ''
	}
}

/**
 * What a call is about, in a few words: the tool and its file, the program a command runs, or an
 * address without query. Never the command's own text and never the whole input.
 */
export function askOf(sessionId: string, call: { name: string; input: unknown }): PendingAsk {
	const input =
		call.input !== null && typeof call.input === 'object'
			? (call.input as Record<string, unknown>)
			: {}
	const key = TARGET_KEYS.find((k) => typeof input[k] === 'string' && input[k] !== '')
	let target = key ? sanitizeLine(String(input[key]), 60) : ''
	if (!target && typeof input.command === 'string') target = programOf(input.command)
	if (!target && typeof input.url === 'string') target = sanitizeLine(addressOf(input.url), 60)
	return { sessionId, tool: sanitizeLine(call.name, 32), ...(target ? { target } : {}) }
}

/**
 * The one line a session row shows about itself: the question it waits on, else the last line of
 * its latest reply. Made safe, stripped of secret-shaped text and cut to 160 characters; the
 * prompt is never an input.
 */
export function sessionDetailLine(input: {
	readonly question?: string
	readonly reply?: string
}): string | undefined {
	const asked = input.question ? sanitizeLine(redactSecrets(input.question), DETAIL_MAX) : ''
	if (asked !== '') return asked
	const last = (input.reply ?? '')
		.split(/\r?\n/u)
		.map((line) => line.replace(/^[#>*\-\s`|]+/u, '').trim())
		.filter((line) => line !== '')
		.at(-1)
	const text = last ? sanitizeLine(redactSecrets(last), DETAIL_MAX) : ''
	return text === '' ? undefined : text
}

type Node = PeerAgentNode
type State = Node['state']

const id = (text: string): string => sanitizeLine(text, ID_MAX) || '?'
const name = (text: string): string => sanitizeLine(text, NAME_MAX) || '?'

function detail(...parts: readonly (string | undefined)[]): string | undefined {
	const text = parts
		.map((p) => (p ? sanitizeLine(redactSecrets(p), DETAIL_MAX) : ''))
		.filter((p) => p !== '')
		.join(' · ')
	return text === '' ? undefined : sanitizeLine(text, DETAIL_MAX)
}

const AGENT_STATE: Readonly<Record<SubagentActivity['status'], State>> = {
	starting: 'working',
	queued: 'idle',
	working: 'working',
	completed: 'finished',
	failed: 'failed',
	cancelled: 'stopped',
}

const RUN_STATE: Readonly<Record<WorkflowRunView['status'], State>> = {
	running: 'working',
	completed: 'finished',
	failed: 'failed',
	stopped: 'stopped',
}

const ENDED: ReadonlySet<State> = new Set(['finished', 'failed', 'stopped'])

function agentDetail(agent: SubagentActivity): string | undefined {
	switch (agent.status) {
		case 'queued':
			return 'queued'
		case 'completed':
			return detail('done', agent.summary)
		case 'failed':
			return detail('failed', agent.error)
		case 'cancelled':
			return 'stopped'
		default:
			return detail(agent.agentId, agent.latestActivity ?? agent.summary)
	}
}

function agentNode(
	agent: SubagentActivity,
	parent: string | undefined,
	asks: readonly PendingAsk[],
): Node {
	const base = AGENT_STATE[agent.status]
	// A running sub-agent whose own session has a call waiting on the person needs approval.
	const ask =
		base === 'working' && agent.sessionId !== undefined
			? asks.find((a) => a.sessionId === agent.sessionId)
			: undefined
	const state: State = ask ? 'needs-you' : base
	const words = ask
		? detail('needs approval', [ask.tool, ask.target].filter(Boolean).join(' '))
		: agentDetail(agent)
	return {
		id: id(`a:${agent.viewId}`),
		...(parent ? { parent } : {}),
		kind: 'agent',
		state,
		name: name(agent.description),
		...(words ? { detail: words } : {}),
		since: epoch(agent.completedAt ?? agent.startedAt),
	}
}

function phaseWords(run: WorkflowRunView): string | undefined {
	const words: string[] = []
	for (const phase of run.phases) {
		const members = run.agents.filter((a) => a.phaseIndex === phase.index)
		if (members.length === 0) continue
		words.push(
			`${phase.title} ${members.filter((a) => a.status === 'done').length}/${members.length}`,
		)
	}
	if (words.length === 0) return undefined
	return words.length > 3
		? `${words.slice(0, 3).join(' · ')} · +${words.length - 3}`
		: words.join(' · ')
}

/** Rows that have not been over for long, plus everything still going. */
function recent(state: State, endedAt: number | undefined, now: number): boolean {
	return !ENDED.has(state) || (endedAt !== undefined && now - endedAt < FEED_LINGER_MS)
}

export function buildAgentFeed(source: FeedSources, now: number): PeerAgentNode[] {
	const out: Node[] = []
	const teammateViews = new Set(source.members.map((m) => m.viewId))
	const asks = source.asks ?? []

	for (const run of source.runs) {
		const state = RUN_STATE[run.status]
		if (!recent(state, run.endedAt, now) || run.agents.length === 0) continue
		const runId = id(`w:${run.runId}`)
		const words = phaseWords(run)
		out.push({
			id: runId,
			kind: 'workflow',
			state,
			name: name(run.name),
			...(words ? { detail: words } : {}),
			since: epoch(run.startedAt),
		})
		for (const agent of source.agents) {
			if (agent.workflowRunId !== run.runId || agent.replayed === true) continue
			const node = agentNode(agent, runId, asks)
			if (recent(node.state, agent.completedAt, now)) out.push(node)
		}
	}

	// Agents the model launched under one workflow name (not a `workflow` tool run) hang under a row of that name.
	const labelled = new Map<string, SubagentActivity[]>()
	for (const agent of source.agents) {
		if (agent.workflowRunId !== undefined || agent.workflowId.startsWith('wf:')) continue
		if (agent.replayed === true || teammateViews.has(agent.viewId)) continue
		if (agent.workflow === DEFAULT_AGENT_WORKFLOW) {
			const node = agentNode(agent, undefined, asks)
			if (recent(node.state, agent.completedAt, now)) out.push(node)
			continue
		}
		const members = labelled.get(agent.workflowGroupId)
		if (members) members.push(agent)
		else labelled.set(agent.workflowGroupId, [agent])
	}
	for (const [groupId, members] of labelled) {
		const nodes = members.map((agent) => agentNode(agent, undefined, asks))
		const state: State = nodes.some((n) => !ENDED.has(n.state))
			? 'working'
			: nodes.some((n) => n.state === 'failed')
				? 'failed'
				: nodes.every((n) => n.state === 'stopped')
					? 'stopped'
					: 'finished'
		const endedAt = Math.max(...members.map((a) => a.completedAt ?? a.startedAt))
		if (!recent(state, endedAt, now)) continue
		const rowId = id(`g:${groupId}`)
		const done = members.filter((a) => a.status === 'completed').length
		out.push({
			id: rowId,
			kind: 'workflow',
			state,
			name: name(members[0]?.workflow ?? DEFAULT_AGENT_WORKFLOW),
			detail: `${done}/${members.length} done`,
			since: epoch(Math.min(...members.map((a) => a.startedAt))),
		})
		for (const node of nodes) out.push({ ...node, parent: rowId })
	}

	for (const member of source.members) {
		const row = source.agents.find((a) => a.viewId === member.viewId)
		const state: State =
			member.state === 'waiting'
				? 'needs-you'
				: member.state === 'working'
					? 'working'
					: member.state === 'idle'
						? 'idle'
						: 'stopped'
		const ask = member.ask
			? [member.ask.tool, member.ask.action].filter(Boolean).join(' ')
			: undefined
		const words =
			state === 'needs-you'
				? detail('needs approval', member.awaitingPlan ? 'plan' : ask)
				: state === 'idle'
					? 'available'
					: state === 'stopped'
						? 'stopped'
						: detail(row?.latestActivity ?? row?.summary ?? row?.description)
		out.push({
			id: id(`t:${member.name}`),
			kind: 'teammate',
			state,
			name: name(`@${member.name}`),
			...(words ? { detail: words } : {}),
			since: epoch(member.since > 0 ? member.since : row?.startedAt, now),
		})
	}

	for (const job of source.jobs) {
		if (job.kind === 'monitor') continue
		const state: State =
			job.status === 'running'
				? 'working'
				: job.status === 'killed'
					? 'stopped'
					: job.exitCode === 0 || (job.exitCode === undefined && job.error === undefined)
						? 'finished'
						: 'failed'
		if (!recent(state, job.exitedAt, now)) continue
		out.push({
			id: id(`j:${job.id}`),
			kind: 'task',
			state,
			name: name(jobLabel(job)),
			detail:
				state === 'working'
					? 'running'
					: state === 'finished'
						? 'done'
						: state === 'stopped'
							? 'stopped'
							: (detail(
									'failed',
									job.exitCode === undefined ? job.error : `exit ${job.exitCode}`,
								) as string),
			since: epoch(job.startedAt),
		})
	}
	return bound(out)
}

/** A start time the record can carry: a whole number of ms, never negative, never NaN. */
function epoch(value: number | undefined, fallback = 0): number {
	return typeof value === 'number' && Number.isFinite(value)
		? Math.max(0, Math.floor(value))
		: fallback
}

/** Over the cap, the oldest ended rows go first, then the oldest rows of all. */
function bound(nodes: Node[]): Node[] {
	if (nodes.length <= PEER_AGENTS_MAX) return nodes
	const drop = new Set<Node>()
	const order = [...nodes].sort(
		(a, b) => Number(ENDED.has(b.state)) - Number(ENDED.has(a.state)) || a.since - b.since,
	)
	for (const node of order) {
		if (nodes.length - drop.size <= PEER_AGENTS_MAX) break
		drop.add(node)
	}
	return nodes.filter((n) => !drop.has(n))
}

export interface AgentFeed {
	/** The latest list, as the record carries it. */
	nodes(): readonly PeerAgentNode[]
	/** The latest session line, as the record carries it. */
	detail(): string | undefined
	/** Takes the session's own line; asks for a publish when it changed. */
	setDetail(next: string | undefined): void
	/** Takes a new list; asks for a publish unless it says what the last one said. */
	set(next: readonly PeerAgentNode[]): void
	stop(): void
}

export interface AgentFeedOptions {
	/** Writes the session's record; the record reads {@link AgentFeed.nodes}. */
	readonly publish: () => void
	readonly now?: () => number
	readonly minGapMs?: number
}

export function createAgentFeed(options: AgentFeedOptions): AgentFeed {
	const now = options.now ?? Date.now
	const gap = options.minGapMs ?? FEED_MIN_GAP_MS
	let current: readonly PeerAgentNode[] = []
	let key = '[]'
	let line: string | undefined
	let last = Number.NEGATIVE_INFINITY
	let timer: ReturnType<typeof setTimeout> | undefined
	let stopped = false
	const fire = () => {
		timer = undefined
		if (stopped) return
		last = now()
		options.publish()
	}
	return {
		nodes: () => current,
		detail: () => line,
		setDetail(next) {
			if (stopped || next === line) return
			line = next
			schedule()
		},
		set(next) {
			const nextKey = JSON.stringify(next)
			if (stopped || nextKey === key) return
			current = next
			key = nextKey
			schedule()
		},
		stop() {
			stopped = true
			if (timer) clearTimeout(timer)
			timer = undefined
		},
	}
	function schedule(): void {
		if (timer) return
		const wait = last + gap - now()
		// Never inline: the write is an fsync and this is called from a render effect.
		timer = setTimeout(fire, Math.max(0, wait))
		timer.unref?.()
	}
}
