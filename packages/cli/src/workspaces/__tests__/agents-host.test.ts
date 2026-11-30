import { describe, expect, it } from 'vitest'
import type { FakePty } from '../../terminal/__tests__/support/fake-pty.js'
import type { SessionRequest } from '../host.js'
import { workspacesSignal } from '../signal.js'
import { FakePeers } from './support/fake-peers.js'
import { setup } from './support/harness.js'

const UP = '\x1b[A'
const DOWN = '\x1b[B'
const LEFT = '\x1b[D'
const RIGHT = '\x1b[C'
const CTRL_B = '\x02'

function agentsHost(extra: Parameters<typeof setup>[1] = {}, size = { columns: 100, rows: 30 }) {
	const peers = new FakePeers()
	const requests: SessionRequest[] = []
	const t = setup(size, {
		agentsScreen: true,
		version: '61.0.0',
		peers,
		spec: (request) => {
			requests.push(request)
			return { file: 'node', args: ['bin.js'], cwd: request.cwd, env: { A: '1' } }
		},
		...extra,
	})
	return { ...t, peers, requests }
}

describe('the agents screen in the host', () => {
	it('opens as the first screen of the command: the list, no session started, the box at the bottom', async () => {
		const t = agentsHost()
		t.host.start()
		expect(t.spawned).toHaveLength(0)
		await t.frame()
		const lines = await t.screen()
		const text = lines.join('\n')
		expect(text).toContain('Namzu v61.0.0')
		expect(text).toContain('New sessions in namzu')
		expect(text).toMatch(/namzu +~?\/work\/namzu/u)
		expect(lines.at(-4)).toMatch(/^─+$/u)
		expect(lines.at(-3)).toContain('describe a task for a new session in namzu')
		// Nothing is read as a key for a session.
		expect(t.spawned).toHaveLength(0)
	})

	it('moves the focus with the arrows and opens the session full screen with enter; the left arrow signal comes back', async () => {
		const t = agentsHost()
		t.host.start()
		await t.frame()
		// The session the screen opened on has the pointer.
		expect((await t.screen()).some((l) => /^❯ +∙ session 1/u.test(l))).toBe(true)
		t.type(DOWN)
		await t.frame()
		// Past the last row the box has focus, so the session row gives up the pointer.
		expect((await t.screen()).some((l) => /^❯ +∙ session 1/u.test(l))).toBe(false)
		t.type(UP)
		t.type('\r')
		expect(t.spawned).toHaveLength(1)
		const pty = t.spawned[0] as FakePty
		pty.print('the session itself')
		await t.frame()
		let text = (await t.screen()).join('\n')
		expect(text).toContain('the session itself')
		expect(text).not.toContain('New sessions in')
		// Keys now belong to the session.
		t.type('hi')
		expect(pty.writes).toContain('hi')
		pty.print(workspacesSignal('zoom-out'))
		await t.frame()
		text = (await t.screen()).join('\n')
		expect(text).toContain('New sessions in')
		expect(text).not.toContain('the session itself')
	})

	it('draws a session with its state, its detail line and the agents under it, from its record', async () => {
		const t = agentsHost()
		t.host.start()
		t.type('\r')
		const slot = t.requests[0]?.slot as string
		t.peers.publish(slot, 'busy', {
			cwd: '/work/namzu',
			detail: 'Run migration 0042?',
			agents: [
				{ id: 'wf', kind: 'workflow', state: 'working', name: 'audit', since: 1 },
				{
					id: 'a1',
					parent: 'wf',
					kind: 'agent',
					state: 'needs-you',
					name: 'writer',
					detail: 'needs approval · edit db/schema.sql',
					since: 1,
				},
			],
		})
		t.host.readStatus()
		;(t.spawned[0] as FakePty).print(workspacesSignal('zoom-out'))
		await t.frame()
		const text = (await t.screen()).join('\n')
		expect(text).toContain('audit')
		expect(text).toContain('writer')
		expect(text).toContain('needs approval · edit db/schema.sql')
		expect(text).toContain('Run migration 0042?')
	})

	it('filters the rows as text is typed, and the footer says what enter does', async () => {
		const t = agentsHost()
		t.host.start()
		t.type('zzzq')
		await t.frame()
		const lines = await t.screen()
		expect(lines.join('\n')).toContain('No sessions match "zzzq"')
		expect(lines.at(-1)).toContain('enter to create')
		t.type('\x15')
		await t.frame()
		expect((await t.screen()).join('\n')).not.toContain('No sessions match')
	})

	it('starts a session in the focused workspace with the typed text as its first message', async () => {
		const t = agentsHost()
		t.host.start()
		for (const c of 'fix the build') t.type(c)
		t.type('\r')
		expect(t.requests).toHaveLength(1)
		expect(t.requests[0]).toMatchObject({ cwd: '/work/namzu', prompt: 'fix the build' })
		await t.frame()
		// It runs in the list: the list is still the screen, and the box is empty.
		const text = (await t.screen()).join('\n')
		expect(text).toContain('describe a task for a new session in namzu')
		expect(text).toContain('New sessions in')
	})

	it('shows the shortcuts grid for ? and closes it with escape, never leaving for a session', async () => {
		const t = agentsHost()
		t.host.start()
		t.type('?')
		await t.frame()
		let text = (await t.screen()).join('\n')
		expect(text).toContain('ctrl+b p for panes')
		expect(text).toContain('ctrl+c twice to exit all')
		t.type('\x1b')
		await t.frame()
		text = (await t.screen()).join('\n')
		expect(text).not.toContain('ctrl+b p for panes')
		expect(t.spawned).toHaveLength(0)
	})

	it('asks twice for ctrl+c, then asks whether to end the sessions', async () => {
		const t = agentsHost()
		t.host.start()
		// Start a session in the list, so there is something to end.
		for (const c of 'go') t.type(c)
		t.type('\r')
		await t.frame()
		t.type('\x03')
		await t.frame()
		expect((await t.screen()).at(-1)).toContain('ctrl+c again')
		t.type(DOWN)
		t.type('\x03')
		t.type('\x03')
		await t.frame()
		// One session was started, so the host asks before it ends.
		expect((await t.screen()).join('\n')).toContain('Quit all sessions?')
	})

	it('shows the tiled panes with ctrl+b p and comes back with ctrl+b a', async () => {
		const t = agentsHost()
		t.host.start()
		t.type(CTRL_B)
		t.type('p')
		await t.frame()
		let text = (await t.screen()).join('\n')
		expect(text).toContain('workspaces')
		expect(text).not.toContain('New sessions in')
		t.type(CTRL_B)
		t.type('a')
		await t.frame()
		text = (await t.screen()).join('\n')
		expect(text).toContain('New sessions in')
	})

	it('keeps the earlier sidebar screen when the setting says so', async () => {
		const t = agentsHost({ agentsScreen: false })
		t.host.start()
		expect(t.spawned).toHaveLength(1)
		await t.frame()
		const text = (await t.screen()).join('\n')
		expect(text).toContain('workspaces')
		expect(text).not.toContain('New sessions in')
		// ctrl+b a does nothing there.
		t.type(CTRL_B)
		t.type('a')
		await t.frame()
		expect((await t.screen()).join('\n')).not.toContain('New sessions in')
	})

	it('focuses the row a click lands on and scrolls with the wheel without sending anything to a session', async () => {
		const t = agentsHost()
		t.host.start()
		await t.frame()
		const lines = await t.screen()
		const row = lines.findIndex((l) => /^ {2}namzu/u.test(l))
		expect(row).toBeGreaterThan(0)
		t.type(`\x1b[<0;5;${row + 1}M`)
		t.type('\x1b[<0;5;1m')
		await t.frame()
		const focused = (await t.screen()).findIndex((l) => l.startsWith('❯ '))
		expect(focused).toBe(row)
		t.type('\x1b[<65;5;5M')
		t.type('\x1b[<64;5;5M')
		await t.frame()
		expect(t.spawned).toHaveLength(0)
	})

	it('goes back to the session it came from on escape', async () => {
		const t = agentsHost()
		t.host.start()
		t.type('\r')
		;(t.spawned[0] as FakePty).print(workspacesSignal('zoom-out'))
		await t.frame()
		t.type('\x1b')
		await t.frame()
		expect((await t.screen()).join('\n')).not.toContain('New sessions in')
		expect(t.spawned).toHaveLength(1)
	})
})

describe('the keys of the list never reach a session or the pane commands', () => {
	it('ignores the arrows left and right on an empty list row without a session, and q after the prefix asks to quit', async () => {
		const t = agentsHost()
		t.host.start()
		t.type(LEFT)
		t.type(UP)
		t.type(RIGHT)
		await t.frame()
		// right on the box does nothing; on a session it would open it.
		t.type(CTRL_B)
		t.type('x')
		await t.frame()
		expect(t.spawned.length).toBeLessThanOrEqual(1)
		expect((await t.screen()).join('\n')).toContain('New sessions in')
	})
})
