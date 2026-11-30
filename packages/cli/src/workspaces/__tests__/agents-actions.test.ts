import type { PeerAgentNode } from '@namzu/sdk'
import { describe, expect, it } from 'vitest'
import type { FakePty } from '../../terminal/__tests__/support/fake-pty.js'
import type { SessionRequest } from '../host.js'
import { workspacesSignal } from '../signal.js'
import type { SavedLayout } from '../store.js'
import { FakePeers } from './support/fake-peers.js'
import { setup } from './support/harness.js'

const DOWN = '\x1b[B'
const UP = '\x1b[A'
const CTRL_X = '\x18'
const CTRL_T = '\x14'
const CTRL_S = '\x13'
const CTRL_F = '\x06'
const ESC = '\x1b'
const SEND_ENTER_MS = 120

const agents: PeerAgentNode[] = [
	{ id: 'w:run1', kind: 'workflow', state: 'working', name: 'audit', since: 1 },
	{ id: 'a:v1', parent: 'w:run1', kind: 'agent', state: 'working', name: 'scout', since: 1 },
	{ id: 't:tess', kind: 'teammate', state: 'working', name: '@tess', since: 1 },
	{ id: 'j:7', kind: 'task', state: 'working', name: 'npm test', detail: 'running', since: 1 },
]

/** The host with one session started and back on the list, its record published. */
async function listWith(
	state: 'busy' | 'idle' | 'awaiting-permission' = 'busy',
	extra: Parameters<typeof setup>[1] = {},
) {
	const peers = new FakePeers()
	const requests: SessionRequest[] = []
	const t = setup(
		{ columns: 120, rows: 36 },
		{
			agentsScreen: true,
			version: '61.0.0',
			peers,
			spec: (request) => {
				requests.push(request)
				return { file: 'node', args: ['bin.js'], cwd: request.cwd, env: { A: '1' } }
			},
			...extra,
		},
	)
	t.host.start()
	t.type('\r')
	const slot = requests[0]?.slot as string
	const publish = (next: typeof state, more: object = {}) => {
		peers.publish(slot, next, {
			cwd: '/work/namzu',
			title: 'billing work',
			detail: 'Run migration 0042?',
			agents,
			...more,
		} as never)
		t.host.readStatus()
	}
	publish(state)
	const pty = t.spawned[0] as FakePty
	pty.print(workspacesSignal('zoom-out'))
	await t.frame()
	const text = async () => (await t.screen()).join('\n')
	return { ...t, peers, requests, slot, pty, publish, text }
}

describe('the reply panel', () => {
	it('opens on space with the question and its numbered answers, and a digit answers it', async () => {
		const t = await listWith('awaiting-permission')
		t.pty.print('Run migration 0042?\r\n  1. Yes, once\r\n  2. Yes, always\r\n  3. No\r\n')
		await t.frame()
		t.type(' ')
		await t.frame()
		const text = await t.text()
		expect(text).toContain('╭─ billing work')
		expect(text).toContain('Run migration 0042?')
		expect(text).toMatch(/1 +Yes, once/u)
		expect(text).toMatch(/3 +No/u)
		expect(text).toContain('enter send · space close · ctrl+x stop')
		const before = t.pty.writes.length
		t.type('2')
		await t.frame()
		expect(t.pty.writes.slice(before)).toEqual(['2'])
		expect(await t.text()).not.toContain('╭─')
		expect(await t.text()).toContain('Answered 2')
	})

	it('sends a typed reply to the session as a paste and then Enter, and closes', async () => {
		const t = await listWith('idle')
		t.pty.print('\x1b[?2004h')
		t.type(' ')
		for (const c of 'use the staging db') t.type(c)
		await t.frame()
		expect(await t.text()).toContain('❯ use the staging db')
		const before = t.pty.writes.length
		t.type('\r')
		expect(t.pty.writes.slice(before)).toEqual(['\x1b[200~use the staging db\x1b[201~'])
		t.tick(SEND_ENTER_MS)
		expect(t.pty.writes.at(-1)).toBe('\r')
		await t.frame()
		const text = await t.text()
		expect(text).not.toContain('╭─')
		expect(text).toContain('Sent to billing work')
	})

	it('keeps a multi-line paste in the open panel as one line, and sends nothing until Enter', async () => {
		const t = await listWith('idle')
		t.pty.print('\x1b[?2004h')
		t.type(' ')
		const before = t.pty.writes.length
		t.type('\x1b[200~line one\nline two \x1b three\x1b[201~')
		await t.frame()
		expect(t.pty.writes.length).toBe(before)
		const text = await t.text()
		expect(text).toContain('╭─ billing work')
		expect(text).toContain('❯ line one line two')
		expect(text).not.toContain('No sessions match')
		t.type('\r')
		expect(t.pty.writes.slice(before)).toEqual(['\x1b[200~line one line two  three\x1b[201~'])
	})

	it('sends to an agent by its id, and to the session with the name for a workflow', async () => {
		const t = await listWith('idle')
		// session, then its tree rows: workflow, agent, teammate, task
		t.type(DOWN)
		t.type(DOWN)
		t.type(' ')
		for (const c of 'status?') t.type(c)
		const before = t.pty.writes.length
		t.type('\r')
		expect(t.pty.writes.slice(before)).toEqual(['/tell a:v1 status?'])
		t.tick(SEND_ENTER_MS)
		t.type(UP)
		t.type(' ')
		for (const c of 'wrap up') t.type(c)
		const mark = t.pty.writes.length
		t.type('\r')
		expect(t.pty.writes.slice(mark)).toEqual(['About workflow "audit": wrap up'])
	})

	it('refuses to type into a session that waits on an answer, so a word cannot answer an approval', async () => {
		const t = await listWith('awaiting-permission')
		t.type(' ')
		for (const c of 'yes please') t.type(c)
		const before = t.pty.writes.length
		t.type('\r')
		await t.frame()
		expect(t.pty.writes.length).toBe(before)
		expect(await t.text()).toContain('waiting on an answer')
	})

	it('opens the session with the right arrow on an empty line, and closes on escape', async () => {
		const t = await listWith('idle')
		t.type(' ')
		t.type(ESC)
		await t.frame()
		expect(await t.text()).not.toContain('╭─')
		t.type(' ')
		t.type('\x1b[C')
		await t.frame()
		expect(await t.text()).not.toContain('New sessions in')
	})

	it('gives the session the whole terminal to draw its card in before the panel reads it', async () => {
		const t = await listWith('awaiting-permission')
		t.type(' ')
		await t.frame()
		expect(t.pty.resizes.at(-1)).toEqual({ cols: 120, rows: 36 })
	})

	it('takes no reply on a background task', async () => {
		const t = await listWith('idle')
		for (let i = 0; i < 4; i++) t.type(DOWN)
		t.type(' ')
		await t.frame()
		expect(await t.text()).not.toContain('╭─')
	})
})

describe('stopping', () => {
	it('asks before stopping a session turn, then sends the session its own interrupt key and shows it stopped', async () => {
		const t = await listWith('busy')
		t.publish('busy', { agents: [] })
		const before = t.pty.writes.length
		t.type(CTRL_X)
		await t.frame()
		expect(await t.text()).toContain('Stop what billing work is doing now?')
		expect(t.pty.writes.length).toBe(before)
		t.type(CTRL_X)
		await t.frame()
		expect(t.pty.writes.slice(before)).toEqual([ESC])
		const text = await t.text()
		expect(text).toMatch(/⏹ +billing work/u)
		expect(text).toContain('Stopped billing work')
	})

	it('keeps the turn running when escape answers the question', async () => {
		const t = await listWith('busy')
		const before = t.pty.writes.length
		t.type(CTRL_X)
		t.type(ESC)
		t.type(CTRL_X)
		await t.frame()
		// The escape cancelled the question, so this is a first press again.
		expect(t.pty.writes.length).toBe(before)
		expect(await t.text()).toContain('Stop what billing work')
	})

	it('says so when the session has nothing running', async () => {
		const t = await listWith('idle')
		t.type(CTRL_X)
		t.type(CTRL_X)
		await t.frame()
		expect(await t.text()).toContain('has no turn running')
	})

	it('stops an agent, a workflow, a teammate or a task at once through a command the session runs itself', async () => {
		const t = await listWith('busy')
		t.type(DOWN)
		const before = t.pty.writes.length
		t.type(CTRL_X)
		expect(t.pty.writes.slice(before)).toEqual(['/stop w:run1'])
		t.tick(SEND_ENTER_MS)
		expect(t.pty.writes.at(-1)).toBe('\r')
		t.type(DOWN)
		t.type(CTRL_X)
		expect(t.pty.writes.at(-1)).toBe('/stop a:v1')
		await t.frame()
		expect(await t.text()).toContain('Asked scout to stop')
	})
})

describe('pinning and grouping', () => {
	it('pins a session into a Pinned group with ctrl+t and unpins it again', async () => {
		const t = await listWith('idle')
		t.type(CTRL_T)
		await t.frame()
		let text = await t.text()
		expect(text).toMatch(/Pinned/u)
		expect(text).toContain('Pinned billing work')
		t.type(CTRL_T)
		await t.frame()
		text = await t.text()
		expect(text).not.toMatch(/^ {2}Pinned/mu)
	})

	it('switches between workspaces and the state bands with ctrl+s, and remembers the choice in the layout', async () => {
		const saved: SavedLayout[] = []
		const t = await listWith('awaiting-permission', {
			store: { load: () => undefined, save: (layout) => void saved.push(layout) },
		})
		t.type(CTRL_S)
		await t.frame()
		let text = await t.text()
		expect(text).toContain('Needs input')
		expect(text).toContain('Grouped by state')
		// The workspace is a column of its own under the bands.
		expect(text).toMatch(/billing work.*namzu/u)
		t.tick(250)
		expect(saved.at(-1)?.agents).toEqual({ grouping: 'state' })
		t.type(CTRL_S)
		await t.frame()
		text = await t.text()
		expect(text).not.toContain('Needs input')
		t.tick(250)
		expect(saved.at(-1)?.agents).toBeUndefined()
	})

	it('saves a pinned session and brings the grouping back from the layout', async () => {
		const saved: SavedLayout[] = []
		const t = await listWith('idle', {
			store: { load: () => undefined, save: (layout) => void saved.push(layout) },
		})
		t.type(CTRL_T)
		t.tick(250)
		const first = saved.at(-1)?.workspaces[0]?.tabs[0]?.tree
		expect(first && 'session' in first ? first.session.pinned : undefined).toBe(true)
		const again = setup(
			{ columns: 120, rows: 36 },
			{
				agentsScreen: true,
				restored: {
					version: 3,
					workspaces: [
						{
							name: 'namzu',
							cwd: '/work/namzu',
							tabs: [{ tree: { session: { label: 'kept', pinned: true } } }],
						},
					],
					agents: { grouping: 'state' },
				},
			},
		)
		again.host.start()
		await again.frame()
		const text = (await again.screen()).join('\n')
		expect(text).toContain('Pinned')
	})
})

describe('finding', () => {
	it('moves focus through the rows that hold the text', async () => {
		const t = await listWith('idle')
		for (const c of 'a') t.type(c)
		t.type(CTRL_F)
		await t.frame()
		const focused = async () => (await t.screen()).find((l) => l.startsWith('❯ ')) ?? ''
		const first = await focused()
		expect(first).not.toBe('')
		t.type(CTRL_F)
		await t.frame()
		expect(await focused()).not.toBe(first)
	})
})

describe('the commands of a session open the agents screen on the matching row', () => {
	const open = async (signal: string) => {
		const t = await listWith('busy')
		// Into the session, then the session asks.
		t.type('\r')
		t.pty.print(workspacesSignal(signal as never))
		await t.frame()
		return t
	}
	const focusedLine = async (t: Awaited<ReturnType<typeof open>>) =>
		(await t.screen()).find((l) => l.startsWith('❯ ')) ?? ''

	it.each([
		['agents-tasks', /npm test/u],
		['agents-workflows', /audit/u],
		['agents-team', /@tess/u],
	] as [string, RegExp][])('%s lands on its row, even from the panes', async (signal, row) => {
		const t = await open(signal)
		expect(await focusedLine(t)).toMatch(row)
		expect(await t.text()).toContain('New sessions in')
	})

	it('opens the list on the session when it has no row of that kind', async () => {
		const t = await listWith('busy', {})
		t.publish('busy', { agents: [] })
		t.type('\r')
		t.pty.print(workspacesSignal('agents-team'))
		await t.frame()
		expect(await focusedLine(t)).toMatch(/billing work/u)
	})
})
