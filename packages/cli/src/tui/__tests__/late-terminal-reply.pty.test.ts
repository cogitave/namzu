/**
 * The built command on a real pseudo-terminal, with the terminal's answer to the keyboard check
 * arriving after Ink has stopped waiting for it (its wait is 200 ms; a busy start outlasts that).
 * The answer must not be typed into the message box.
 *
 * Nothing is raced against the clock. A preload makes Ink's wait end at once and writes a marker
 * to the terminal the moment it has ended, so the test sends the answer only after that marker is
 * on screen: the late order is made by the events, not by sleeping.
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
const ROWS = 30
const WINDOW_CLOSED = 'kitty-window-closed'
// A real subprocess starting the whole command is slow on a loaded machine; every step waits for
// the terminal's own output, so this is only a hang guard.
const SLOW_MS = 90_000

const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-late-reply-')))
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
// Ink waits 200 ms for the answer to its keyboard check. Here that wait ends at once,
// and a marker is written when it has ended: a start busy for longer than 200 ms, made exact.
const write = process.stdout.write.bind(process.stdout)
const realSetTimeout = globalThis.setTimeout
// Ink's wait is the only 200 ms timer set while a 'data' listener is on the input.
globalThis.setTimeout = (callback, delay, ...args) => {
	if (delay === 200 && process.stdin.listenerCount('data') > 0) {
		return realSetTimeout(() => {
			callback(...args)
			write('\\u001b]2;${WINDOW_CLOSED}\\u0007')
		}, 0)
	}
	return realSetTimeout(callback, delay, ...args)
}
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
	private readonly waiters: (() => void)[] = []
	pty: IPty | undefined

	constructor() {
		this.term.onTitleChange((title) => {
			this.title = title
		})
	}

	visible(): string[] {
		const buffer = this.term.buffer.active
		const rows: string[] = []
		for (let i = buffer.baseY; i < buffer.baseY + ROWS; i++)
			rows.push(buffer.getLine(i)?.translateToString(true) ?? '')
		return rows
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

describe('a terminal answer that comes after Ink stopped waiting for it', () => {
	let t: Screen | undefined
	afterEach(async () => {
		await t?.kill()
	})

	it(
		'is not typed into the message box, and typing after it is not disturbed',
		async () => {
			t = new Screen()
			t.start()
			// Ink has asked, and has stopped waiting.
			await t.until(() => t?.title === WINDOW_CLOSED)
			expect(t.raw).toContain(`${ESC}[?u`)
			await t.until(() => t?.visible().some((row) => row.includes('❯')) === true)
			// The terminal answers now, as one piece, and then as the two halves of another.
			t.pty?.write(`${ESC}[?0u`)
			t.pty?.write(`${ESC}[?`)
			t.pty?.write('0u')
			t.pty?.write('z')
			await t.until(() => t?.visible().some((row) => row.includes('❯ z')) === true)
			const composer = t.visible().filter((row) => row.includes('❯'))
			expect(composer.join('\n')).not.toMatch(/\[\?|0u/)
			// Ink never switched the protocol on from an answer it was no longer waiting for.
			expect(t.raw).not.toContain(`${ESC}[>1u`)
		},
		SLOW_MS,
	)
})
