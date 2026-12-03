import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { type TerminalEvent, TerminalManager } from '../../terminal/manager.js'
import { loadHostPty } from '../../terminal/pty.js'

/**
 * The interactive TUI in a real pseudo-terminal that is resized while it runs, the way
 * the desktop's split pane resizes it. What is asserted is what a person would see: the
 * message box is redrawn to the new width, no line is longer than the pane, and the
 * footer keeps the model. Nothing here waits on a clock; each step waits on the
 * program's own output.
 */
const here = dirname(fileURLToPath(import.meta.url))
const BIN = join(here, '..', '..', '..', 'dist', 'bin.js')
const MODEL = 'resize-model-1'
const REPLY = 'RESIZE-REPLY-OK'
/** The narrowest pane whose footer still has room for the model name (the row drops it by design below). */
const MODEL_FITS_FROM = 36
const GUESS = 'The window for this model is a guess'
let binding = true
try {
	await loadHostPty()
} catch {
	binding = false
}

const roots: string[] = []
const servers: Server[] = []
const managers: TerminalManager[] = []
afterEach(async () => {
	for (const manager of managers.splice(0)) await manager.closeAll()
	for (const server of servers.splice(0)) await new Promise((done) => server.close(done))
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

interface XtermBuffer {
	readonly length: number
	getLine(row: number): { translateToString(trim: boolean): string } | undefined
}

async function launch(
	cols: number,
	screen: 'scrollback' | 'fullscreen' = 'scrollback',
	answerQueries = true,
) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-resize-')))
	roots.push(root)
	const home = join(root, 'home')
	const project = join(root, 'Documents', 'Namzu', 'New project 3')
	mkdirSync(home)
	mkdirSync(project, { recursive: true })
	writeFileSync(join(home, 'trust.json'), JSON.stringify({ version: 1, trusted: [project] }))
	writeFileSync(
		join(home, 'preferences.json'),
		JSON.stringify({
			version: 3,
			providers: [{ id: 'openai', model: MODEL }],
			subagents: { active: [] },
		}),
	)
	const server = createServer((request, response) => {
		if (request.url?.endsWith('/chat/completions')) {
			// A reply from a model whose window the program has to guess: it says so once, in a line
			// longer than a narrow pane, so a shrink has something wide to leave behind.
			response.writeHead(200, { 'content-type': 'text/event-stream' })
			const chunk = (delta: object, finish: string | null, usage?: object) =>
				`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: MODEL, choices: usage ? [] : [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
			response.write(chunk({ role: 'assistant', content: REPLY }, null))
			response.write(chunk({}, 'stop'))
			response.write(chunk({}, null, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }))
			response.end('data: [DONE]\n\n')
			return
		}
		response.setHeader('content-type', 'application/json')
		response.end(
			request.url?.endsWith('/models')
				? JSON.stringify({ object: 'list', data: [{ id: MODEL, object: 'model' }] })
				: '{}',
		)
	})
	servers.push(server)
	await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	const entry = join(root, 'entry.mjs')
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
await import(${JSON.stringify(`file://${BIN}`)})
`,
	)
	const waiting: (() => void)[] = []
	const events: TerminalEvent[] = []
	const manager = new TerminalManager({
		loadPty: () => loadHostPty(),
		emit: (event) => {
			events.push(event)
			for (const wake of waiting.splice(0)) wake()
		},
		cwd: project,
	})
	managers.push(manager)
	const info = await manager.create({
		command: process.execPath,
		// Asking first, so the footer is the short one this suite measures: in auto
		// mode, the terminal's default, the mode's words take the room the model
		// would have on a narrow pane, and the row drops the model by design.
		args: [entry, '--permission-mode', 'prompt'],
		env: {
			// CI markers in the child's environment must not stop the screen drawing live.
			CI: 'true',
			GITHUB_ACTIONS: 'true',
			// Most of this suite is about the scrollback screen; fullscreen is the default and is opted out of.
			NAMZU_FULLSCREEN: screen === 'fullscreen' ? '1' : '0',
			NAMZU_HOME: home,
			HOME: root,
			OPENAI_API_KEY: 'not-a-secret',
			TEST_MODEL_URL: url,
			NAMZU_MODEL_CATALOGUE_REFRESH: '0',
			ANTHROPIC_API_KEY: null,
			GEMINI_API_KEY: null,
			OPENROUTER_API_KEY: null,
		},
		cols,
		rows: 24,
	})
	manager.attach({ terminalId: info.id, viewerId: 'test', writer: true, force: false })
	// A terminal answers the program's questions (where is the cursor); the manager's emulator does too, and
	// what it says goes back to the program as a real terminal would send it.
	if (answerQueries) {
		;(
			manager as unknown as {
				get(id: string): { screen: { onResponse(listener: (data: string) => void): unknown } }
			}
		)
			.get(info.id)
			.screen.onResponse((data) => manager.write({ terminalId: info.id, viewerId: 'test', data }))
	}
	const screenHas = async (done: (lines: string[]) => boolean): Promise<string[]> => {
		for (;;) {
			await manager.screenSettled(info.id)
			const lines = manager.screenLines(info.id).map((line) => line.trimEnd())
			if (done(lines)) return lines
			await new Promise<void>((resume) => waiting.push(resume))
		}
	}
	const resize = (width: number) =>
		manager.resize({ terminalId: info.id, viewerId: 'test', cols: width, rows: 24 })
	const type = (text: string) =>
		manager.write({ terminalId: info.id, viewerId: 'test', data: text })
	// Every row the terminal holds, scrollback included: what a person can scroll to.
	const history = (): string[] => {
		const buffer = (
			manager as unknown as {
				get(id: string): { screen: { term: { buffer: { active: XtermBuffer } } } }
			}
		).get(info.id).screen.term.buffer.active
		const rows: string[] = []
		for (let row = 0; row < buffer.length; row++)
			rows.push(buffer.getLine(row)?.translateToString(true) ?? '')
		return rows
	}
	return { screenHas, resize, type, history }
}

/** The composer's two rules: the first and the last row made only of `─`. */
function composerRules(lines: string[]): { top?: string; bottom?: string } {
	const rules = lines.filter((line) => /^\s*─{3,}\s*$/u.test(line))
	return rules.length >= 2 ? { top: rules[0], bottom: rules.at(-1) } : {}
}

/**
 * The composer's frame has been drawn whole for exactly this pane width: the upper and
 * lower rules both span it, nothing on screen is wider than the pane, and the footer is
 * under it. The redraw arrives in several chunks, so a screen can show the new lower rule
 * and footer while the upper rule is still the old width's; that frame is not yet the
 * answer, and the wait goes on to the next output.
 */
function drawnFor(cols: number) {
	return (lines: string[]): boolean => {
		const { top, bottom } = composerRules(lines)
		const footer = lines.find((line) => line.includes('shift+tab'))
		return (
			top !== undefined &&
			bottom !== undefined &&
			[...top].length >= cols - 4 &&
			[...top].length === [...bottom].length &&
			lines.every((line) => [...line].length <= cols) &&
			footer !== undefined &&
			// The footer is cut to the pane: below this width the model name does not fit and is left out.
			(cols < MODEL_FITS_FROM || footer.includes(MODEL))
		)
	}
}

describe.skipIf(!binding || process.platform === 'win32')(
	'namzu redraws when its terminal is resized',
	() => {
		it('fits the message box and footer to each new width, wide to narrow and back, repeatedly', async () => {
			const { screenHas, resize } = await launch(100)
			await screenHas(drawnFor(100))
			for (const cols of [46, 40, 60, 80, 50, 120, 40, 120, 60, 80]) {
				resize(cols)
				const lines = await screenHas(drawnFor(cols))
				const longest = Math.max(...lines.map((line) => [...line].length))
				expect(longest, `${cols} columns`).toBeLessThanOrEqual(cols)
				const { top, bottom } = composerRules(lines)
				expect(top, `${cols} columns: the upper rule`).toBeDefined()
				expect([...(top ?? '')].length).toBe([...(bottom ?? '')].length)
			}
		}, 90_000)
		// The default screen. A reply and the one-time model-window notice are in the live region; making the
		// terminal narrower reflows that region taller, which pushes its top rows into the scrollback. What a person
		// then sees is the frame once: no second, cut-off copy of the notice above it.
		it.each([
			{ name: '62 to 46 columns', start: 62, steps: [46] },
			{ name: '120 to 86 to 62 to 46 columns', start: 120, steps: [86, 62, 46] },
		])(
			'leaves one notice, one reply and two rules when the scrollback screen shrinks: $name',
			async ({ start, steps }) => {
				const { screenHas, resize, type, history } = await launch(start, 'scrollback')
				await screenHas(drawnFor(start))
				type('hello')
				await screenHas((lines) => lines.some((line) => line.includes('hello')))
				type('\r')
				await screenHas(
					(lines) =>
						lines.some((line) => line.includes(REPLY)) &&
						lines.some((line) => line.includes(GUESS)) &&
						drawnFor(start)(lines),
				)
				for (const cols of steps) {
					resize(cols)
					const lines = await screenHas(drawnFor(cols))
					const longest = Math.max(...lines.map((line) => [...line].length))
					expect(longest, `${cols} columns`).toBeLessThanOrEqual(cols)
					// The notice may wrap over several rows at a narrow width, so it is counted by its first words.
					const whole = history()
					expect(
						whole.filter((row) => row.includes(GUESS.slice(0, 24))).length,
						`${cols} columns: the notice, scrollback included`,
					).toBe(1)
					expect(
						whole.filter((row) => row.includes(REPLY)).length,
						`${cols} columns: the reply, scrollback included`,
					).toBe(1)
					expect(
						whole.filter((row) => /^\s*─{3,}\s*$/u.test(row)).length,
						`${cols} columns: two rules around the message box, scrollback included`,
					).toBe(2)
				}
			},
			90_000,
		)
		// Narrow panes: the footer legitimately loses the model name, and the frame is still redrawn whole.
		it.each([
			{ name: '100 to 30 columns', start: 100, steps: [30] },
			{ name: '120 to 20 columns', start: 120, steps: [20] },
			{ name: '80 to 50 to 120 to 33 columns', start: 80, steps: [50, 120, 33] },
		])(
			'redraws the frame at narrow widths: $name',
			async ({ start, steps }) => {
				const { screenHas, resize } = await launch(start, 'scrollback')
				await screenHas(drawnFor(start))
				for (const cols of steps) {
					resize(cols)
					const lines = await screenHas(drawnFor(cols))
					expect(
						Math.max(...lines.map((line) => [...line].length)),
						`${cols} columns`,
					).toBeLessThanOrEqual(cols)
					expect(
						lines.filter((line) => /^\s*─{3,}\s*$/u.test(line)).length,
						`${cols} columns: two rules around the message box`,
					).toBe(2)
				}
			},
			90_000,
		)
		// Shrink, grow, shrink. Rows the terminal already holds in scrollback are not unwrapped by it when the pane
		// widens again, so a wide rule pushed up at 40 columns stays there as the pieces it was wrapped into: the
		// buffer holds more rule-shaped rows than the two around the message box. That is the same on the code before
		// the cursor question existed; what is pinned is the screen the person looks at.
		it('shows one pair of rules, the notice and the reply once after shrink, grow, shrink', async () => {
			const { screenHas, resize, type, history } = await launch(100, 'scrollback')
			await screenHas(drawnFor(100))
			type('hello')
			await screenHas((lines) => lines.some((line) => line.includes('hello')))
			type('\r')
			await screenHas(
				(lines) =>
					lines.some((line) => line.includes(REPLY)) &&
					lines.some((line) => line.includes(GUESS)) &&
					drawnFor(100)(lines),
			)
			for (const cols of [40, 100, 44]) {
				resize(cols)
				const lines = await screenHas(drawnFor(cols))
				expect(
					Math.max(...lines.map((line) => [...line].length)),
					`${cols} columns`,
				).toBeLessThanOrEqual(cols)
				// The screen: the message box has one rule above and one below it.
				const rows = lines.map((line) => /^\s*─{3,}\s*$/u.test(line))
				const box = lines.findIndex((line) => line.startsWith('❯'))
				expect(rows.filter(Boolean).length, `${cols} columns: rules on screen`).toBe(2)
				expect(rows[box - 1], `${cols} columns: a rule above the box`).toBe(true)
				expect(rows[box + 1], `${cols} columns: a rule below the box`).toBe(true)
				const whole = history()
				expect(
					whole.filter((row) => row.includes(GUESS.slice(0, 24))).length,
					`${cols} columns: the notice`,
				).toBe(1)
				expect(
					whole.filter((row) => row.includes(REPLY)).length,
					`${cols} columns: the reply`,
				).toBe(1)
			}
		}, 90_000)
		// A terminal that never says where its cursor is: the redraw does not wait on it past its bound, and what is
		// typed meanwhile reaches the message box (and the unanswered question is never typed into it).
		it('redraws after a shrink and keeps taking input when the terminal never answers the cursor question', async () => {
			const { screenHas, resize, type } = await launch(100, 'scrollback', false)
			await screenHas(drawnFor(100))
			resize(46)
			type('abc')
			const lines = await screenHas(
				(rows) => drawnFor(46)(rows) && rows.some((row) => row.includes('abc')),
			)
			expect(lines.some((row) => row.includes('[') && row.includes('R'))).toBe(false)
		}, 90_000)
		// The default screen of a desktop terminal tab. After each shrink the program draws the new size,
		// then, once the size has stopped changing, clears the screen and draws it whole; that second
		// drawing is what this waits for.
		it('leaves no wide line and no second copy of the model-window notice when the fullscreen screen shrinks after a reply', async () => {
			{
				const { screenHas, resize, type, history } = await launch(120, 'fullscreen')
				await screenHas(drawnFor(120))
				type('hello')
				await screenHas((lines) => lines.some((line) => line.includes('hello')))
				type('\r')
				// The reply and the one-time notice are both on screen at 120 columns.
				await screenHas(
					(lines) =>
						lines.some((line) => line.includes(REPLY)) &&
						lines.some((line) => line.includes(GUESS)) &&
						drawnFor(120)(lines),
				)
				for (const cols of [86, 62, 46]) {
					resize(cols)
					// Answered once the frame for this width is whole: nothing wider than the pane, one notice, one reply.
					const lines = await screenHas(
						(rows) =>
							drawnFor(cols)(rows) &&
							history().filter((row) => row.includes(GUESS)).length === 1 &&
							history().filter((row) => row.includes(REPLY)).length === 1,
					)
					const longest = Math.max(...lines.map((line) => [...line].length))
					expect(longest, `${cols} columns`).toBeLessThanOrEqual(cols)
					const { top, bottom } = composerRules(lines)
					expect([...(top ?? '')].length).toBe([...(bottom ?? '')].length)
					expect(
						lines.filter((line) => /^\s*─{3,}\s*$/u.test(line)).length,
						`${cols} columns: two rules around the message box`,
					).toBe(2)
				}
			}
		}, 90_000)
	},
)
