import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { type TerminalEvent, TerminalManager } from '../../terminal/manager.js'
import { loadHostPty } from '../../terminal/pty.js'

/**
 * Keys typed ahead reach the program together. When the program is busy, the keys a terminal
 * sends one by one are read in one piece (`hello there` and the Enter after it as one chunk),
 * and the Enter must still send the message, not be typed into it. The built command runs on a
 * real pseudo-terminal with a scripted model; the keys are written in a single write once the
 * session is up, and what is asserted is what a person sees. Nothing waits on a clock: each
 * step waits on the program's own output.
 */
const here = dirname(fileURLToPath(import.meta.url))
const BIN = join(here, '..', '..', '..', 'dist', 'bin.js')
const MODEL = 'typed-ahead-model-1'
const REPLY = 'TYPED-AHEAD-REPLY-OK'
// A real subprocess starting the whole command is slow on a loaded machine; every step waits on
// the terminal's own output, so this only guards a hang.
const SLOW_MS = 90_000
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

async function launch(cols: number) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-typed-ahead-')))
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
			NAMZU_FULLSCREEN: '0',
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
	// A flow that fails says what the screen last showed, so a failure on another machine can be read.
	let lastScreen: string[] = []
	onTestFailed(() => {
		console.error(`last screen of the failed flow:\n${lastScreen.join('\n')}`)
	})
	const screenHas = async (done: (lines: string[]) => boolean): Promise<string[]> => {
		for (;;) {
			await manager.screenSettled(info.id)
			const lines = manager.screenLines(info.id).map((line) => line.trimEnd())
			lastScreen = lines
			if (done(lines)) return lines
			await new Promise<void>((resume) => waiting.push(resume))
		}
	}
	const type = (text: string) =>
		manager.write({ terminalId: info.id, viewerId: 'test', data: text })
	return { screenHas, type }
}

/** The session is up: the message box and a footer that names the model are on screen. */
function sessionUp(lines: string[]): boolean {
	return (
		lines.some((line) => line.includes('❯')) &&
		lines.some((line) => line.includes('shift+tab') && line.includes(MODEL))
	)
}

const composerRows = (lines: string[]): string[] => lines.filter((line) => line.includes('❯'))

describe.skipIf(!binding || process.platform === 'win32')(
	'keys typed ahead and read in one piece',
	() => {
		it(
			'sends a message whose Enter arrives in the same read as its text',
			async () => {
				const { screenHas, type } = await launch(100)
				await screenHas(sessionUp)
				type('hello there\r')
				const lines = await screenHas((rows) => rows.some((row) => row.includes(REPLY)))
				const box = composerRows(lines).join('\n')
				expect(box).not.toContain('hello there')
				expect(lines.join('\n')).not.toContain('\\u{')
			},
			SLOW_MS,
		)

		it(
			'sends the first message and keeps the text after its Enter as the next draft',
			async () => {
				const { screenHas, type } = await launch(100)
				await screenHas(sessionUp)
				type('one\rtwo')
				const lines = await screenHas(
					(rows) =>
						rows.some((row) => row.includes(REPLY)) &&
						composerRows(rows).some((row) => row.includes('two')),
				)
				const box = composerRows(lines).join('\n')
				expect(box).not.toContain('one')
				expect(lines.join('\n')).not.toContain('\\u{')
			},
			SLOW_MS,
		)

		it(
			'sends once for several Enters read together and leaves the box empty',
			async () => {
				const { screenHas, type } = await launch(100)
				await screenHas(sessionUp)
				type('hello there\r\r\r')
				const lines = await screenHas((rows) => rows.some((row) => row.includes(REPLY)))
				expect(composerRows(lines).join('\n')).not.toContain('hello there')
				expect(lines.join('\n')).not.toContain('\\u{')
			},
			SLOW_MS,
		)

		it(
			'sends a message whose Enter is followed by an escape sequence in the same read',
			async () => {
				const { screenHas, type } = await launch(100)
				await screenHas(sessionUp)
				// A key with no meaning in the message box after the Enter (F5), so only the split is under test:
				// an arrow would also be the agents gesture on the empty box the Enter leaves.
				type('hello there\r\u001b[15~')
				const lines = await screenHas((rows) => rows.some((row) => row.includes(REPLY)))
				expect(composerRows(lines).join('\n')).not.toContain('hello there')
				expect(lines.join('\n')).not.toContain('\\u{')
			},
			SLOW_MS,
		)
	},
)
