import { describe, expect, it } from 'vitest'
import type { FakePty } from '../../terminal/__tests__/support/fake-pty.js'
import { WorkspacesHost } from '../host.js'
import { DEFAULT_PREFIX } from '../prefix.js'
import { setup } from './support/harness.js'

describe('WorkspacesHost', () => {
	it('starts one child with the host environment, sized to the main area, and shows the sidebar', async () => {
		const t = setup()
		t.host.start()
		expect(t.spawned).toHaveLength(1)
		const pty = t.spawned[0] as FakePty
		expect(pty.file).toBe('node')
		expect(pty.options.env).toEqual({ A: '1' })
		expect(pty.options).toMatchObject({
			cols: 74,
			rows: 28,
			cwd: '/work/namzu',
		})
		expect(t.state.raw).toBe(true)
		pty.print('hello from the child')
		await t.frame()
		const lines = await t.screen()
		expect(lines[0]).toContain('workspaces')
		expect(lines.join('\n')).toMatch(/^ [●○◆✓·] namzu/mu)
		// The chips are the first row of the main area and a rule the second; the session starts under them.
		expect(lines[0]).toContain('1')
		expect(lines[1]).toContain('━')
		expect(lines[2]).toContain('hello from the child')
	})

	it('sends keys to the child and keeps the prefix for itself', () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		t.type('ls\r')
		t.type('\x02')
		t.type('j')
		expect(pty.writes).toEqual(['ls\r'])
	})

	it('sends one literal ctrl+b to the child when it is pressed twice', () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		t.type('\x02\x02')
		expect(pty.writes).toEqual(['\x02'])
	})

	it('shows the mode bar while a mode is active and only then', async () => {
		const t = setup()
		t.host.start()
		await t.frame()
		expect((await t.screen()).join('\n')).not.toContain('PREFIX')
		t.type('\x02')
		await t.frame()
		const bar = (await t.screen())[1] as string
		expect(bar).toContain('PREFIX')
		expect(bar).toContain('esc cancel')
		expect(bar).toContain('ctrl+b send prefix')
		t.type('\x1b')
		await t.frame()
		expect((await t.screen()).join('\n')).not.toContain('PREFIX')
		t.type('\x02')
		t.type('w')
		await t.frame()
		expect((await t.screen())[1] as string).toContain('NAVIGATE')
		t.type('\x1b')
		t.type('\x02')
		t.type('r')
		await t.frame()
		expect((await t.screen())[1] as string).toContain('RESIZE')
	})

	it('draws the mode bar and a notice on the tab bar rule, never over the session', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		const last = t.output.rows - 1
		pty.print(`\x1b[${last - 1};1Hthe last session row`)
		await t.frame()
		const before = await t.screen()
		expect(before[last]).toContain('the last session row')
		for (const keys of [['\x02'], ['\x02', 'w'], ['\x02', 'r']]) {
			for (const key of keys) t.type(key)
			await t.frame()
			const lines = await t.screen()
			expect(lines[1]).toMatch(/PREFIX|NAVIGATE|RESIZE/u)
			// Every row from the second up to the last one is what it was without the bar.
			expect(lines.slice(2)).toEqual(before.slice(2))
			t.type('\x1b')
		}
	})

	it('resizes the child to the main area when the terminal changes, and when the sidebar collapses to its rail', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		t.output.columns = 80
		t.output.rows = 20
		for (const l of t.resizeListeners) l()
		expect(pty.resizes.at(-1)).toEqual({ cols: 54, rows: 18 })
		t.type('\x02')
		t.type('b')
		expect(pty.resizes.at(-1)).toEqual({ cols: 76, rows: 18 })
		await t.frame()
		const rail = (await t.screen()).join('\n')
		expect(rail).not.toContain('workspaces')
		expect(rail).toContain('»')
		t.type('\x02')
		t.type('q')
		await t.frame()
		expect((await t.screen()).join('\n')).toContain('Quit all sessions?')
	})

	it('answers the child terminal queries through its own emulator', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		pty.print('\x1b[6n')
		await t.frame()
		expect(pty.writes).toEqual(['\x1b[1;1R'])
	})

	it('asks the real terminal for bracketed paste only while the child wants it', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		pty.print('\x1b[?2004h')
		await t.frame()
		expect(t.written.join('')).toContain('\x1b[?2004h')
		pty.print('\x1b[?2004l')
		await t.frame()
		expect(t.written.join('')).toContain('\x1b[?2004l')
	})

	it('greys the row and says so when the child stops, without stopping the host', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		pty.print('working')
		pty.end(1)
		await t.frame()
		const text = (await t.screen()).join('\n')
		expect(text).toContain('This session stopped. Its conversation is saved.')
		expect(text).toContain('Leave with ctrl+b q')
		// Typing, resizing and waiting for it no longer reach the dead pseudo-terminal.
		t.type('abc')
		t.output.columns = 90
		for (const l of t.resizeListeners) l()
		expect(pty.writes).toEqual([])
		expect(pty.resizes).toEqual([])
	})

	it('survives a pseudo-terminal that throws when written or resized after it is gone', () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		pty.write = () => {
			throw new Error('EBADF')
		}
		pty.resize = () => {
			throw new Error('EBADF')
		}
		expect(() => t.type('x')).not.toThrow()
		t.output.columns = 90
		expect(() => {
			for (const l of t.resizeListeners) l()
		}).not.toThrow()
	})

	it('shows a plain message when the child could not start', async () => {
		const t = setup()
		const host = new WorkspacesHost({
			input: { on: () => undefined, off: () => undefined },
			output: t.output,
			binding: {
				spawn: () => {
					throw new Error('spawn failed')
				},
			},
			spec: () => ({ file: 'node', args: [], cwd: '/x', env: {} }),
			folder: { cwd: '/x', name: 'x' },
			prefix: DEFAULT_PREFIX,
			agentsScreen: false,
			schedule: () => () => undefined,
		})
		host.start()
		await host.render()
		expect(t.written.join('')).toContain('could not start')
	})

	it('asks before quitting a live session, then hangs it up and leaves the terminal', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		t.type('\x02')
		t.type('q')
		await t.frame()
		expect((await t.screen()).join('\n')).toContain('Quit all sessions?')
		t.type('n')
		expect(pty.kills).toEqual([])
		t.type('\x02')
		t.type('q')
		t.type('y')
		expect(pty.kills).toEqual(['SIGHUP'])
		pty.end(0, 1)
		await expect(t.host.done).resolves.toBe(0)
		expect(t.state.raw).toBe(false)
		expect(t.written.join('')).toContain('\x1b[?1049l')
		expect(t.dataListeners.size).toBe(0)
	})

	it('quits at once when the session has already ended', async () => {
		const t = setup()
		t.host.start()
		;(t.spawned[0] as FakePty).end(0)
		t.type('\x02')
		t.type('q')
		await expect(t.host.done).resolves.toBe(0)
	})

	it('ends a session that ignores the hang-up when the grace period passes', async () => {
		const t = setup()
		t.host.start()
		const pty = t.spawned[0] as FakePty
		t.host.quit()
		const grace = t.timers.find((x) => x.ms >= 1000)
		expect(grace).toBeDefined()
		;(grace as { run: () => void }).run()
		await expect(t.host.done).resolves.toBe(0)
		expect(pty.kills).toEqual(['SIGHUP', 'SIGKILL'])
	})
	it('survives a drawing error, keeps drawing afterwards, and closes if it keeps failing', async () => {
		const t = setup()
		t.host.start()
		const write = t.output.write
		;(t.spawned[0] as FakePty).print('first\r\n')
		t.output.write = () => {
			throw new Error('closed pipe')
		}
		await expect(t.host.render()).resolves.toBeUndefined()
		t.output.write = write
		await t.frame()
		expect((await t.screen()).join('\n')).toContain('Could not redraw')
		t.output.write = () => {
			throw new Error('closed pipe')
		}
		for (let i = 0; i < 3; i++) {
			;(t.spawned[0] as FakePty).print(`line ${i}\r\n`)
			await t.host.render()
		}
		t.output.write = write
		expect((t.spawned[0] as FakePty).kills).toEqual(['SIGHUP'])
	})

	it('hands the terminal back when the process exits without a clean close', () => {
		const t = setup()
		t.host.start()
		process.emit('exit', 0)
		expect(t.state.raw).toBe(false)
		expect(t.written.join('')).toContain('\x1b[?1049l')
		expect((t.spawned[0] as FakePty).kills).toEqual(['SIGHUP'])
	})
})
