/**
 * Every way the screen can end leaves the terminal as it was found.
 *
 * The built command runs on a real pseudo-terminal. What it writes is replayed into a record of the
 * terminal's modes (pointer tracking, bracketed paste, the alternate screen, focus reports, the
 * kitty keyboard flags, the cursor, the keypad, synchronized output, `modifyOtherKeys`), and the
 * record after each way out is compared with the record before the launch. A mode left on makes the
 * person's shell misbehave after Namzu is gone: keys arrive as escape codes, a click prints
 * coordinates, a paste is wrapped in markers, the cursor is missing.
 *
 * The terminal on the other side answers the keyboard-protocol question as a modern one does, so the
 * protocol is really switched on while the screen is up (a terminal that never answers would leave
 * nothing to restore). The runs end three ways: typed (`/exit`, Ctrl+C twice, Ctrl+D), signalled
 * (SIGTERM, SIGHUP) and by a fault (an uncaught error and an unhandled rejection, raised by a preload
 * on SIGUSR2). Each is run in the fullscreen screen and in the scrollback screen.
 *
 * Nothing is raced against the clock: every step waits for the emulator to show what the step
 * produces, and for the process's own exit event.
 *
 * It runs `dist/bin.js`, so the package is built before this file runs (CI builds first).
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, type ServerResponse, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { type IPty, spawn } from '@lydell/node-pty'
import { Terminal } from '@xterm/headless'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { DEFAULT_MODES, type TerminalModes, modesAfter } from './support/terminal-modes.js'

const BIN = fileURLToPath(new URL('../../../dist/bin.js', import.meta.url))
const ESC = '\u001b'
const COLS = 100
const ROWS = 30
// A real subprocess starting the whole command is slow on a loaded machine; every step waits for
// the terminal's own output or the process's exit, so this is only a hang guard.
const SLOW_MS = 120_000

describe('the record of terminal modes', () => {
	it('starts from a terminal nothing has touched', () => {
		expect(modesAfter('plain text\r\n')).toEqual(DEFAULT_MODES)
	})

	it('follows every mode a screen sets and resets', () => {
		const on = modesAfter(
			`${ESC}[?1049h${ESC}[?1000h${ESC}[?1002h${ESC}[?1003h${ESC}[?1006h${ESC}[?2004h` +
				`${ESC}[?1004h${ESC}[?25l${ESC}=${ESC}[?1h${ESC}[?2026h${ESC}[>1u${ESC}[>4;2m`,
		)
		expect(on).toEqual({
			mouse: [1000, 1002, 1003, 1006],
			bracketedPaste: true,
			alternateScreen: true,
			focusReporting: true,
			kittyFlags: 1,
			cursorVisible: false,
			applicationKeypad: true,
			applicationCursorKeys: true,
			synchronizedOutput: true,
			modifyOtherKeys: 2,
		})
		const off = modesAfter(
			`${ESC}[?1000l${ESC}[?1002l${ESC}[?1003l${ESC}[?1006l${ESC}[?2004l${ESC}[?1004l` +
				`${ESC}[?25h${ESC}>${ESC}[?1l${ESC}[?2026l${ESC}[<u${ESC}[>4;0m${ESC}[?1049l`,
			on,
		)
		expect(off).toEqual(DEFAULT_MODES)
	})

	it('counts the keyboard flag stack, not only its last push', () => {
		expect(modesAfter(`${ESC}[>1u${ESC}[>5u${ESC}[<u`).kittyFlags).toBe(1)
		expect(modesAfter(`${ESC}[>1u${ESC}[>5u${ESC}[<2u`).kittyFlags).toBe(0)
		expect(modesAfter(`${ESC}[=3;1u`).kittyFlags).toBe(3)
	})
})

const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-exit-modes-')))
const home = join(root, 'home')
const project = join(root, 'project')
const entry = join(root, 'entry.mjs')
mkdirSync(home)
mkdirSync(project)
writeFileSync(join(home, 'trust.json'), JSON.stringify({ version: 1, trusted: [project] }))

let models: Server
let modelUrl = ''
// Requests the model endpoint holds open: a turn that is running and has no answer yet. Each
// waiter is resolved by the request itself, not by a timer.
const held: { count: number; waiters: (() => void)[]; open: ServerResponse[] } = {
	count: 0,
	waiters: [],
	open: [],
}
beforeAll(async () => {
	// The provider's endpoint is a local list; any other host is refused, so nothing leaves the machine.
	models = createServer((request, response) => {
		response.setHeader('content-type', 'application/json')
		if (request.url?.endsWith('/models')) {
			response.end(
				JSON.stringify({ object: 'list', data: [{ id: 'gpt-modes-1', object: 'model' }] }),
			)
			return
		}
		// Anything else is a turn: it is held open, never answered, so the turn is running when the
		// process is told to leave.
		held.open.push(response)
		held.count++
		for (const wake of held.waiters.splice(0)) wake()
	})
	await new Promise<void>((ready) => models.listen(0, '127.0.0.1', ready))
	modelUrl = `http://127.0.0.1:${(models.address() as AddressInfo).port}`
	writeFileSync(
		entry,
		`const real = globalThis.fetch
globalThis.fetch = (input, init) => {
	const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
	if (url.hostname === 'api.openai.com') {
		const next = new URL(process.env.TEST_MODEL_URL)
		next.pathname = url.pathname
		return real(next, init)
	}
	if (url.hostname === '127.0.0.1') return real(input, init)
	return Promise.reject(new Error('blocked: ' + url.host))
}
// The fault the exit routes use: SIGUSR2 raises an error nothing catches, or a rejection nothing handles.
process.on('SIGUSR2', () => {
	if (process.env.TEST_FAULT === 'rejection') Promise.reject(new Error('test fault: unhandled rejection'))
	else throw new Error('test fault: uncaught error')
})
await import(${JSON.stringify(`file://${BIN}`)})
`,
	)
})
afterAll(async () => {
	for (const response of held.open) response.destroy()
	await new Promise((done) => models.close(done))
	rmSync(root, { recursive: true, force: true })
})

interface Outcome {
	/** The modes in force while the screen was up, before the exit route ran. */
	readonly during: TerminalModes
	/** The modes after the process was gone. */
	readonly after: TerminalModes
	readonly exit: { exitCode: number; signal?: number | undefined }
	readonly emulator: {
		mouse: string
		paste: boolean
		keypad: boolean
		focus: boolean
		screen: string
	}
}

class Screen {
	term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 500, allowProposedApi: true })
	raw = ''
	private waiters: (() => void)[] = []
	private pty: IPty | undefined
	private exited: Promise<{ exitCode: number; signal?: number | undefined }> | undefined

	visible(): string[] {
		const buffer = this.term.buffer.active
		const rows: string[] = []
		for (let i = buffer.baseY; i < buffer.baseY + ROWS; i++)
			rows.push(buffer.getLine(i)?.translateToString(true) ?? '')
		return rows
	}

	start(env: Record<string, string>): void {
		const pty = spawn(process.execPath, [entry], {
			name: 'xterm-256color',
			cols: COLS,
			rows: ROWS,
			cwd: project,
			env: {
				PATH: process.env.PATH ?? '',
				HOME: root,
				NAMZU_HOME: home,
				NAMZU_NETWORK: 'off',
				TERM: 'xterm-256color',
				// CI markers in the child's environment must not stop the screen drawing live.
				CI: 'true',
				GITHUB_ACTIONS: 'true',
				OPENAI_API_KEY: 'not-a-secret',
				TEST_MODEL_URL: modelUrl,
				NAMZU_MODEL_CATALOGUE_REFRESH: '0',
				...env,
			},
		})
		this.pty = pty
		this.exited = new Promise((resolve) => pty.onExit(resolve))
		pty.onData((data) => {
			// Output of a process this screen has since dropped (see `restart`) is not this screen's.
			if (this.pty !== pty) return
			this.raw += data
			// A terminal that speaks the kitty keyboard protocol answers its query (flags in force: none),
			// and the primary device attributes that follow it, so the protocol is really switched on.
			if (data.includes(`${ESC}[?u`)) pty.write(`${ESC}[?0u`)
			if (data.includes(`${ESC}[c`)) pty.write(`${ESC}[?62;c`)
			this.term.write(data, () => {
				for (const wake of this.waiters.splice(0)) wake()
			})
		})
	}

	/** Drop the process and everything it drew, and start a fresh one on a fresh emulator. */
	async restart(env: Record<string, string>): Promise<void> {
		const gone = this.exited
		this.kill()
		await gone
		this.term.dispose()
		this.term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 500, allowProposedApi: true })
		this.raw = ''
		this.waiters = []
		this.start(env)
	}

	async until(ready: (rows: string[]) => boolean): Promise<void> {
		for (;;) {
			if (ready(this.visible())) return
			await new Promise<void>((resolve) => this.waiters.push(resolve))
		}
	}

	type(text: string): void {
		this.pty?.write(text)
	}

	signal(name: 'SIGTERM' | 'SIGHUP' | 'SIGINT' | 'SIGUSR2'): void {
		this.pty?.kill(name)
	}

	/** The process's own exit, then the emulator drained of everything it wrote. */
	async finish(): Promise<{ exitCode: number; signal?: number | undefined }> {
		const exit = await (this.exited as NonNullable<typeof this.exited>)
		await new Promise<void>((resolve) => this.term.write('', resolve))
		return exit
	}

	kill(): void {
		try {
			this.pty?.kill()
		} catch {
			// already gone
		}
	}
}

const composerShown = (row: string): boolean =>
	row.includes('shift+tab to cycle') || row.includes('❯')
const ready = (rows: string[]): boolean =>
	rows.some((row) => row.includes('Namzu v')) && rows.some(composerShown)

type Leave = (screen: Screen) => Promise<void>

/** Send a message and wait until the model endpoint holds its request: a turn is running. */
async function startTurn(screen: Screen): Promise<void> {
	const before = held.count
	screen.type('hello\r')
	while (held.count === before) await new Promise<void>((wake) => held.waiters.push(wake))
}

const typed =
	(keys: string, waitsFor?: string): Leave =>
	async (screen) => {
		screen.type(keys)
		if (waitsFor !== undefined)
			await screen.until((rows) => rows.some((row) => row.includes(waitsFor)))
	}

// Holds the start-up wait on the session checkout open (read by the TUI only for this variable).
const HOLD = { NAMZU_TEST_HOLD_CHECKOUT: '1' }

const routes: { name: string; env?: Record<string, string>; leave: Leave }[] = [
	{ name: '/exit', leave: typed('/exit\r') },
	{
		name: 'Ctrl+C twice',
		leave: async (screen) => {
			screen.type('\u0003')
			await screen.until((rows) => rows.some((row) => row.includes('again to exit')))
			screen.type('\u0003')
		},
	},
	{
		name: 'Ctrl+D on an empty box',
		leave: async (screen) => {
			// The first Ctrl+D arms the exit and says so; the second leaves.
			screen.type('\u0004')
			await screen.until((rows) => rows.some((row) => row.includes('Ctrl-D again to exit')))
			screen.type('\u0004')
		},
	},
	{
		name: 'SIGTERM while a turn is running',
		leave: async (screen) => {
			await startTurn(screen)
			screen.signal('SIGTERM')
		},
	},
	{
		name: 'Ctrl+C twice while a turn is running',
		leave: async (screen) => {
			await startTurn(screen)
			// The first Ctrl+C stops the turn and puts the message back in the box; with the box emptied
			// again, the next two leave.
			screen.type('\u0003')
			await screen.until((rows) => rows.some((row) => row.startsWith('❯ hello')))
			screen.type('\u007f'.repeat('hello'.length))
			await screen.until((rows) => rows.some((row) => row.startsWith('❯ Type a message')))
			screen.type('\u0003')
			await screen.until((rows) => rows.some((row) => row.includes('again to exit')))
			screen.type('\u0003')
		},
	},
	{
		// The checkout hold never answers (a test-only hold point), so the signal lands every time at the
		// moment the modes are on and start-up has not finished: only the signal's own cleanup can give
		// the terminal back.
		name: 'SIGTERM during start-up',
		env: HOLD,
		leave: async (screen) => screen.signal('SIGTERM'),
	},
	{ name: 'SIGHUP during start-up', env: HOLD, leave: async (screen) => screen.signal('SIGHUP') },
	{ name: 'SIGINT during start-up', env: HOLD, leave: async (screen) => screen.signal('SIGINT') },
	{ name: 'SIGTERM', leave: async (screen) => screen.signal('SIGTERM') },
	{ name: 'SIGHUP', leave: async (screen) => screen.signal('SIGHUP') },
	{ name: 'SIGINT sent to the process', leave: async (screen) => screen.signal('SIGINT') },
	{
		// The second signal ends the process at once, whatever the first one's cleanup had reached;
		// the terminal is given back either way, so the order the two land in does not matter.
		name: 'SIGTERM twice',
		leave: async (screen) => {
			screen.signal('SIGTERM')
			screen.signal('SIGTERM')
		},
	},
	{
		name: 'SIGTERM twice while a turn is running',
		leave: async (screen) => {
			await startTurn(screen)
			screen.signal('SIGTERM')
			screen.signal('SIGTERM')
		},
	},
	{ name: 'an uncaught error', leave: async (screen) => screen.signal('SIGUSR2') },
	{
		name: 'an unhandled rejection',
		env: { TEST_FAULT: 'rejection' },
		leave: async (screen) => screen.signal('SIGUSR2'),
	},
]

/**
 * The keyboard protocol is only switched on when the terminal's answer reaches the screen within
 * the 200 ms its start-up query waits for. The answer here is written by this test process, which on
 * a loaded host can be slower than that (measured: about half the launches on one starved core), and then the protocol is never switched on for that
 * process, however long the test waits. So the wait is not for the flags to appear: a key typed
 * while the query is still pending is held back and delivered only once the query is settled, one
 * way or the other, so seeing that key in the box means the outcome is final. A process that
 * settled without the protocol is dropped and started again, so every route leaves a terminal it
 * really changed.
 */
const LAUNCH_ATTEMPTS = 10

async function settle(screen: Screen, fullscreen: boolean): Promise<boolean> {
	await screen.until(() => {
		const modes = modesAfter(screen.raw)
		return modes.bracketedPaste && (!fullscreen || modes.mouse.length > 0)
	})
	screen.type('x')
	await screen.until((rows) => rows.some((row) => row.startsWith('❯ x')))
	screen.type('\u007f')
	await screen.until((rows) => !rows.some((row) => row.startsWith('❯ x')))
	return modesAfter(screen.raw).kittyFlags > 0
}

async function run(screen: Screen, env: Record<string, string>, leave: Leave): Promise<Outcome> {
	screen.start(env)
	await screen.until(ready)
	// A start-up held at the checkout is left as it is.
	if (env.NAMZU_TEST_HOLD_CHECKOUT === undefined) {
		const fullscreen = env.NAMZU_FULLSCREEN === '1'
		for (let attempt = 1; !(await settle(screen, fullscreen)); attempt++) {
			expect(attempt, 'the terminal never got the keyboard protocol switched on').toBeLessThan(
				LAUNCH_ATTEMPTS,
			)
			await screen.restart(env)
			await screen.until(ready)
		}
	}
	const during = modesAfter(screen.raw)
	await leave(screen)
	const exit = await screen.finish()
	const modes = screen.term.modes
	return {
		during,
		after: modesAfter(screen.raw),
		exit,
		emulator: {
			mouse: modes.mouseTrackingMode,
			paste: modes.bracketedPasteMode,
			keypad: modes.applicationKeypadMode,
			focus: modes.sendFocusMode,
			screen: screen.term.buffer.active.type,
		},
	}
}

describe('leaving the built command on a pseudo-terminal', () => {
	let screen: Screen | undefined
	afterEach(() => screen?.kill())

	for (const fullscreen of [true, false]) {
		describe(fullscreen ? 'fullscreen screen' : 'scrollback screen', () => {
			it(
				'sets the modes it later gives back (the record is not blind)',
				async () => {
					screen = new Screen()
					const outcome = await run(
						screen,
						{ NAMZU_FULLSCREEN: fullscreen ? '1' : '0' },
						typed('/exit\r'),
					)
					expect(outcome.during.bracketedPaste).toBe(true)
					expect(outcome.during.kittyFlags).toBeGreaterThan(0)
					expect(outcome.during.alternateScreen).toBe(fullscreen)
					expect(outcome.during.mouse.length > 0).toBe(fullscreen)
				},
				SLOW_MS,
			)

			for (const route of routes) {
				it(
					`${route.name} leaves the terminal as it was found`,
					async () => {
						screen = new Screen()
						const outcome = await run(
							screen,
							{ NAMZU_FULLSCREEN: fullscreen ? '1' : '0', ...route.env },
							route.leave,
						)
						expect(outcome.after).toEqual(DEFAULT_MODES)
						// The emulator's own state agrees with the replay for what it keeps.
						expect(outcome.emulator).toEqual({
							mouse: 'none',
							paste: false,
							keypad: false,
							focus: false,
							screen: 'normal',
						})
					},
					SLOW_MS,
				)
			}
		})
	}
})
