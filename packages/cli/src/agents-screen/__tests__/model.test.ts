import type { PeerAgentNode } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import { ageWord, buildAgentsModel, focusOrder, worseState } from '../model.js'
import { NOW, sampleModel } from './support/sample.js'

const ws = [{ id: 'w', name: 'api', path: '~/api' }]
const node = (over: Partial<PeerAgentNode> & Pick<PeerAgentNode, 'id'>): PeerAgentNode => ({
	kind: 'agent',
	state: 'working',
	name: over.id,
	since: NOW,
	...over,
})

describe('the worst state bubbles up', () => {
	it('an error beats a question beats work beats a result beats idle beats stopped', () => {
		expect(worseState('needs-you', 'failed')).toBe('failed')
		expect(worseState('working', 'needs-you')).toBe('needs-you')
		expect(worseState('finished', 'working')).toBe('working')
		expect(worseState('idle', 'finished')).toBe('finished')
		expect(worseState('stopped', 'idle')).toBe('idle')
		expect(worseState('idle', 'stopped')).toBe('idle')
	})

	it('a node shows the worst of its children, a session the worst of everything under it', () => {
		const model = buildAgentsModel(ws, [
			{
				key: 's',
				workspaceId: 'w',
				name: 'one',
				state: 'idle',
				since: NOW,
				nodes: [
					node({ id: 'wf', kind: 'workflow' }),
					node({ id: 'a', parent: 'wf', state: 'finished' }),
					node({ id: 'b', parent: 'wf', state: 'failed' }),
				],
			},
		])
		const session = model.workspaces[0]?.sessions[0]
		expect(session?.shown).toBe('failed')
		expect(session?.state).toBe('idle')
		expect(session?.nodes[0]?.state).toBe('working')
		expect(session?.nodes[0]?.shown).toBe('failed')
		expect(session?.nodes[0]?.children.map((c) => c.shown)).toEqual(['finished', 'failed'])
	})
})

describe('the join', () => {
	it('hangs a node whose parent is missing under the session, and survives a cycle', () => {
		const model = buildAgentsModel(ws, [
			{
				key: 's',
				workspaceId: 'w',
				name: 'one',
				state: 'idle',
				since: NOW,
				nodes: [
					node({ id: 'orphan', parent: 'gone' }),
					node({ id: 'x', parent: 'y' }),
					node({ id: 'y', parent: 'x' }),
				],
			},
		])
		const nodes = model.workspaces[0]?.sessions[0]?.nodes ?? []
		// The cycle is cut at its first member, which then hangs under the session with the other under it.
		expect(nodes.map((n) => n.id)).toEqual(['orphan', 'x'])
		expect(nodes[1]?.children.map((n) => n.id)).toEqual(['y'])
	})

	it('keeps every node of a cycle or a self-parent in the tree and in the count', () => {
		const model = buildAgentsModel(ws, [
			{
				key: 's',
				workspaceId: 'w',
				name: 'one',
				state: 'working',
				since: NOW,
				nodes: [
					node({ id: 'a', parent: 'b' }),
					node({ id: 'b', parent: 'a' }),
					node({ id: 'd', parent: 'd' }),
					node({ id: 'ok' }),
				],
			},
		])
		const session = model.workspaces[0]?.sessions[0]
		const ids: string[] = []
		const walk = (list: readonly { id: string; children: readonly never[] }[]) => {
			for (const n of list) {
				ids.push(n.id)
				walk(n.children as never)
			}
		}
		walk((session?.nodes ?? []) as never)
		expect(ids.sort()).toEqual(['a', 'b', 'd', 'ok'])
		expect(session?.agents).toBe(4)
		expect(model.agents).toBe(4)
	})

	it('reads a session that has ended as stopped, whatever its last list said', () => {
		const model = buildAgentsModel(ws, [
			{
				key: 's',
				workspaceId: 'w',
				name: 'gone',
				state: 'stopped',
				since: NOW,
				nodes: [node({ id: 'a', state: 'working' })],
			},
		])
		const session = model.workspaces[0]?.sessions[0]
		expect(session?.shown).toBe('stopped')
		expect(session?.agents).toBe(0)
		expect(session?.nodes).toEqual([])
		expect(model.counts.working).toBe(0)
	})

	it('puts sessions in list order and workspaces by their most urgent session', () => {
		const model = sampleModel()
		expect(model.workspaces.map((w) => w.name)).toEqual(['api', 'web', 'site'])
		expect(model.workspaces[0]?.sessions.map((s) => s.key)).toEqual(['billing', 'flaky'])
		expect(model.workspaces[1]?.sessions.map((s) => s.key)).toEqual(['nav', 'icons'])
	})

	it('counts sessions by their shown state and live agents only', () => {
		const model = sampleModel()
		expect(model.counts).toEqual({ needsYou: 1, working: 1, finished: 1, failed: 1 })
		expect(model.sessions).toBe(5)
		// scout-api, writer, @tester, and the two under the folded session; scout-web is finished.
		expect(model.agents).toBe(5)
		expect(model.workspaces[0]?.agents).toBe(5)
	})

	it('folds a session without live work by default, and honours the person', () => {
		const sessions = [
			{
				key: 'a',
				workspaceId: 'w',
				name: 'a',
				state: 'finished' as const,
				since: NOW,
				nodes: [node({ id: 'n', state: 'finished' })],
			},
			{
				key: 'b',
				workspaceId: 'w',
				name: 'b',
				state: 'working' as const,
				since: NOW,
				nodes: [node({ id: 'n' })],
			},
			{ key: 'c', workspaceId: 'w', name: 'c', state: 'idle' as const, since: NOW },
		]
		const byKey = (folds?: ReadonlyMap<string, boolean>) =>
			Object.fromEntries(
				buildAgentsModel(ws, sessions, { folds }).workspaces[0]?.sessions.map((s) => [
					s.key,
					s.folded,
				]) ?? [],
			)
		expect(byKey()).toEqual({ a: true, b: false, c: false })
		expect(
			byKey(
				new Map([
					['a', false],
					['b', true],
					['c', true],
				]),
			),
		).toEqual({ a: false, b: true, c: false })
	})

	it('lists a workspace with no sessions last, keeps input order on ties', () => {
		const model = buildAgentsModel(
			[
				{ id: 'e', name: 'empty', path: '/e' },
				{ id: 'p', name: 'p', path: '/p' },
				{ id: 'q', name: 'q', path: '/q' },
			],
			[
				{ key: '1', workspaceId: 'q', name: 'one', state: 'idle', since: NOW },
				{ key: '2', workspaceId: 'p', name: 'two', state: 'idle', since: NOW },
			],
		)
		expect(model.workspaces.map((w) => w.name)).toEqual(['p', 'q', 'empty'])
	})

	it('reads an empty feed as a session with no nodes', () => {
		const model = buildAgentsModel(ws, [
			{ key: 's', workspaceId: 'w', name: 's', state: 'idle', since: NOW },
		])
		expect(model.workspaces[0]?.sessions[0]).toMatchObject({ nodes: [], agents: 0, folded: false })
	})
})

describe('focus order', () => {
	it('walks workspaces, sessions and the nodes of open sessions, skipping folded ones', () => {
		const rows = focusOrder(sampleModel()).map((t) =>
			t.kind === 'workspace'
				? `w:${t.workspace.name}`
				: t.kind === 'session'
					? `s:${t.session.key}`
					: `n:${t.node.id}`,
		)
		expect(rows).toEqual([
			'w:api',
			's:billing',
			'n:wf1',
			'n:a1',
			'n:a2',
			'n:a3',
			'n:t1',
			'n:j1',
			's:flaky',
			'w:web',
			's:nav',
			's:icons',
			'w:site',
			's:deploy',
		])
	})
})

describe('age', () => {
	it('uses one unit, the largest that fits', () => {
		expect(
			[0, 44_000, 60_000, 4 * 60_000, 3_599_000, 2 * 3_600_000, 90_000_000].map(ageWord),
		).toEqual(['0s', '44s', '1m', '4m', '59m', '2h', '1d'])
		expect(ageWord(-5)).toBe('0s')
	})
})
