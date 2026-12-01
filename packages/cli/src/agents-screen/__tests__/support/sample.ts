import type { PeerAgentNode } from '@namzu/sdk'
import { buildAgentsModel } from '../../model.js'
import type { ScreenInput } from '../../render.js'

/** The data of the design mock: three workspaces, five sessions, a workflow with agents, a teammate, a task. */
export const NOW = 1_800_000_000_000
const ago = (ms: number): number => NOW - ms
const MIN = 60_000

const migrateNodes: PeerAgentNode[] = [
	{
		id: 'wf1',
		kind: 'workflow',
		state: 'working',
		name: 'workflow audit',
		detail: 'survey 2/3 · review 0/2',
		since: ago(3 * MIN),
	},
	{
		id: 'a1',
		parent: 'wf1',
		kind: 'agent',
		state: 'working',
		name: 'scout-api',
		detail: 'general-purpose · reading routes/billing.ts',
		since: ago(3 * MIN),
	},
	{
		id: 'a2',
		parent: 'wf1',
		kind: 'agent',
		state: 'finished',
		name: 'scout-web',
		detail: 'done · 4 findings',
		since: ago(2 * MIN),
	},
	{
		id: 'a3',
		parent: 'wf1',
		kind: 'agent',
		state: 'needs-you',
		name: 'writer',
		detail: 'needs approval · edit db/schema.sql',
		since: ago(1 * MIN),
	},
	{
		id: 't1',
		kind: 'teammate',
		state: 'working',
		name: '@tester',
		detail: 'running the billing tests',
		since: ago(2 * MIN),
	},
	{
		id: 'j1',
		kind: 'task',
		state: 'working',
		name: 'npm run test:watch',
		detail: 'watching · 3 reruns',
		since: ago(12 * MIN),
	},
]

const flakyNodes: PeerAgentNode[] = [
	{
		id: 'f1',
		kind: 'agent',
		state: 'working',
		name: 'log-reader',
		detail: 'reading logs',
		since: ago(40_000),
	},
	{
		id: 'f2',
		kind: 'agent',
		state: 'working',
		name: 'retry-fixer',
		detail: 'editing retry.ts',
		since: ago(30_000),
	},
]

export function sampleModel(detailAtNarrow = false) {
	return buildAgentsModel(
		[
			{ id: 'w-web', name: 'web', path: '~/dev/web', branch: 'feat/nav', ahead: 1, behind: 3 },
			{ id: 'w-api', name: 'api', path: '~/dev/api', branch: 'main', ahead: 2 },
			{ id: 'w-site', name: 'site', path: '~/dev/site', branch: 'main' },
		],
		[
			{
				key: 'billing',
				workspaceId: 'w-api',
				name: 'migrate billing',
				state: 'needs-you',
				detail: detailAtNarrow ? 'Run migration 0042?' : 'Run migration 0042 on staging?',
				since: ago(4 * MIN),
				nodes: migrateNodes,
			},
			{
				key: 'flaky',
				workspaceId: 'w-api',
				name: 'fix flaky retry test',
				state: 'working',
				detail: 'reading logs',
				since: ago(40_000),
				nodes: flakyNodes,
			},
			{
				key: 'nav',
				workspaceId: 'w-web',
				name: 'nav redesign',
				state: 'finished',
				detail: 'PR #812 ready for review',
				since: ago(18 * MIN),
			},
			{
				key: 'icons',
				workspaceId: 'w-web',
				name: 'icon audit',
				state: 'idle',
				detail: 'send it a prompt',
				since: ago(120 * MIN),
			},
			{
				key: 'deploy',
				workspaceId: 'w-site',
				name: 'deploy preview',
				state: 'failed',
				detail: 'build exited with 1',
				since: ago(6 * MIN),
			},
		],
		// The mock folds the second session although it is working.
		{ folds: new Map([['flaky', true]]) },
	)
}

export function sampleInput(columns: number, rows: number): ScreenInput {
	return {
		model: sampleModel(columns < 100),
		width: columns,
		height: rows,
		version: '61.0.0',
		now: NOW,
		newSessions: { workspace: 'api', model: 'deepseek-v4', folder: '~/dev/api' },
		banner: true,
		focus: 'n:billing:a3',
	}
}
