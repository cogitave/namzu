import { describe, expect, it } from 'vitest'
import { Roster } from '../../workspaces/roster.js'
import { buildAgentsModel } from '../model.js'
import { agentsInput, sessionState } from '../sessions.js'

function roster() {
	const r = new Roster()
	const ws = r.addWorkspace('/home/u/dev/api', 'api')
	const a = r.addSession(ws, 's1')
	r.addTab(ws, a)
	const b = r.addSession(ws, 's2')
	r.addTab(ws, b)
	const other = r.addWorkspace('/srv/x', 'x')
	const c = r.addSession(other, 's3')
	r.addTab(other, c)
	return { r, a, b, c }
}

describe('the agents screen input from the host roster', () => {
	it('maps what a terminal reports to a session state', () => {
		const { r, a } = roster()
		expect(sessionState(a)).toBe('idle')
		a.reported = 'busy'
		a.child = { status: 'running' } as never
		expect(sessionState(a)).toBe('working')
		a.reported = 'awaiting-permission'
		expect(sessionState(a)).toBe('needs-you')
		a.reported = 'idle'
		a.unseen = true
		expect(sessionState(a)).toBe('finished')
		a.child = { status: 'exited' } as never
		expect(sessionState(a)).toBe('stopped')
		void r
	})

	it('carries workspaces with a shortened path and git state, and sessions with their name and listed agents', () => {
		const { r, a, b } = roster()
		a.peerName = 'login fix'
		a.agents = [{ id: 'x', kind: 'agent', state: 'working', name: 'scout', since: 9 }]
		b.limited = true
		const input = agentsInput(
			r,
			(id) => (id === 'workspace-1' ? { branch: 'main', ahead: 2 } : undefined),
			'/home/u',
		)
		expect(input.workspaces).toEqual([
			{ id: 'workspace-1', name: 'api', path: '~/dev/api', branch: 'main', ahead: 2 },
			{ id: 'workspace-2', name: 'x', path: '/srv/x' },
		])
		expect(input.sessions.map((s) => [s.key, s.name, s.workspaceId])).toEqual([
			['s1', 'login fix', 'workspace-1'],
			['s2', 'session 2', 'workspace-1'],
			['s3', 'session 1', 'workspace-2'],
		])
		expect(input.sessions[1]?.detail).toBe('may be limited')
		const model = buildAgentsModel(input.workspaces, input.sessions)
		expect(model.workspaces[0]?.sessions.find((s) => s.key === 's1')?.nodes[0]?.name).toBe('scout')
	})
})
