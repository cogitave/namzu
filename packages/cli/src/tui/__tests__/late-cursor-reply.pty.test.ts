/**
 * The built command on a real pseudo-terminal that never answers the cursor question the redraw after
 * a resize asks (`ESC [ 6 n`). The question is given up on after its wait; a late answer inside the short
 * grace that follows is dropped rather than typed, and once the grace has passed the same bytes
 * (`ESC [ 1 ; 5 R` is also Ctrl+F3) are an ordinary key again.
 *
 * Nothing is raced against the clock. The grace is counted on the monotonic clock (`performance.now()`),
 * which a preload freezes and moves forward only on a signal, answered with a title marker, so
 * "inside the grace" and "after it" are made by the events, not by sleeping.
 *
 * It runs `dist/bin.js`, so the package is built before this file runs (CI builds first).
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { type IPty, spawn } from '@lydell/node-pty'
import { Terminal } from '@xterm/headless'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

const BIN = fileURLToPath(new URL('../../../dist/bin.js', import.meta.url))
const ESC = '\u001b'
const COLS = 100
const NARROW = 60
const ROWS = 30
const CLOCK_MOVED = 'monotonic-clock-moved'
// A real subprocess starting the whole command is slow on a loaded machine; every step waits for
// the terminal's own output, so this is only a hang guard.
const SLOW_MS = 90_000

const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-late-cursor-')))
const home = join(root, 'home')
const project = join(root, 'project')
const entry = join(root, 'entry.mjs')
mkdirSync(home)
mkdirSync(project)
writeFileSync(join(home, 'trust.json'), JSON.stringify({ version: 1, trusted: [project] }))

let models: Server
let modelUrl = ''
beforeAll(async () => {
	models = createServer((request, response) => {
		response.setHeader('content-type', 'application/json')
		response.end(
			request.url?.endsWith('/models')
				? JSON.stringify({ object: 'list', data: [{ id: 'gpt-late-1', object: 'model' }] })
				: '{}',
		)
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
// The grace for a late cursor answer is counted on performance.now(): frozen here, moved on a signal.
const frozen = performance.now()
let skew = 0
performance.now = () => frozen + skew
process.on('SIGUSR2', () => {
	skew += 60000
	process.stdout.write('\\u001b]2;${CLOCK_MOVED}\\u0007')
})
await import(${JSON.stringify(`file://${BIN}`)})
`,
	)
})
afterAll(async () => {
	await new Promise((done) => models.close(done))
	rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

class Screen {
	readonly term = new Terminal({ cols: COLS, rows: ROWS, scrollback: 200, allowProposedApi: true })
	raw = ''
	title = ''
	readonly titles: string[] = []
	private readonly waiters: (() => void)[] = []
	pty: IPty | undefined

	constructor() {
		this.term.onTitleChange((title) => {
			this.title = title
			this.titles.push(title)
		})
	}

	visible(): string[] {
		const buffer = this.term.buffer.active
		const rows: string[] = []
		for (let i = buffer.baseY; i < buffer.baseY + ROWS; i++)
			rows.push(buffer.getLine(i)?.translateToString(true) ?? '')
		return rows
	}

	resize(cols: number): void {
		this.term.resize(cols, ROWS)
		this.pty?.resize(cols, ROWS)
	}

	/** Resolves once the terminal's process has exited, so its files are no longer being written. */
	exited: Promise<void> = Promise.resolve()

	start(): void {
		const pty = spawn(process.execPath, [entry], {
			name: 'xterm-256color',
			cols: COLS,
			rows: ROWS,
			cwd: project,
			env: {
				PATH: process.env.PATH ?? '',
				HOME: root,
				NAMZU_HOME: home,
				TERM: 'xterm-256color',
				CI: 'true',
				GITHUB_ACTIONS: 'true',
				OPENAI_API_KEY: 'not-a-secret',
				TEST_MODEL_URL: modelUrl,
				NAMZU_MODEL_CATALOGUE_REFRESH: '0',
				NAMZU_NETWORK: 'off',
				NAMZU_FULLSCREEN: '0',
			},
		})
		this.pty = pty
		this.exited = new Promise<void>((resolve) => pty.onExit(() => resolve()))
		pty.onData((data) => {
			this.raw += data
			this.term.write(data, () => {
				for (const wake of this.waiters.splice(0)) wake()
			})
		})
	}

	async until(ready: () => boolean): Promise<void> {
		for (;;) {
			if (ready()) return
			await new Promise<void>((resolve) => this.waiters.push(resolve))
		}
	}

	/** Stop the terminal and wait for its process to exit before anything removes its home. */
	async kill(): Promise<void> {
		try {
			this.pty?.kill()
		} catch {
			// already gone
		}
		await this.exited
	}
}

const RULE = /^─{3,}$/u

describe('a cursor answer that comes after the redraw gave up on it', () => {
	let t: Screen | undefined
	afterEach(async () => {
		await t?.kill()
	})

	/** Start, shrink, and wait until the redraw for the new width is on screen: the question was asked and given up on. */
	async function shrunk(): Promise<Screen> {
		const screen = new Screen()
		t = screen
		screen.start()
		await screen.until(() => screen.visible().some((row) => row.includes('❯')))
		screen.resize(NARROW)
		await screen.until(
			() =>
				screen.raw.includes(`${ESC}[6n`) &&
				screen
					.visible()
					.filter(
						(row) => RULE.test(row) && [...row].length >= NARROW - 4 && [...row].length <= NARROW,
					).length >= 2,
		)
		return screen
	}
	const composer = (screen: Screen): string =>
		screen
			.visible()
			.filter((row) => row.includes('❯'))
			.join('\n')

	it(
		'inside the grace: is not typed into the message box',
		async () => {
			const screen = await shrunk()
			screen.pty?.write(`${ESC}[12;1R`)
			screen.pty?.write('Q')
			await screen.until(() => screen.visible().some((row) => row.includes('❯ Q')))
			expect(composer(screen)).not.toMatch(/\[|;|R/)
		},
		SLOW_MS,
	)

	it(
		'after the grace: nothing is expected any more, so the same bytes reach the message box',
		async () => {
			const screen = await shrunk()
			screen.pty?.kill('SIGUSR2')
			await screen.until(() => screen.title === CLOCK_MOVED)
			// The answer's own shape: with nothing expected, the message box takes it as the text it is made of
			// (the same line, `ESC [ 1 ; 5 R`, is Ctrl+F3, which the box takes as a key and shows nothing for).
			screen.pty?.write(`${ESC}[12;1R`)
			screen.pty?.write('Q')
			await screen.until(() => composer(screen).includes('Q'))
			expect(composer(screen)).toContain('[12;1R')
		},
		SLOW_MS,
	)
})
