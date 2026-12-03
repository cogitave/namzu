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
 * The left arrow pressed right after a message was sent, in the default scrollback screen, with a
 * model whose answer is held until the test lets it go. What is asserted is what a person sees: the
 * message and the reply are on the screen afterwards. Nothing waits on a clock; every step waits on
 * the program's own output, and the model's answer is released by an event the test controls.
 */
const here = dirname(fileURLToPath(import.meta.url))
const BIN = join(here, '..', '..', '..', 'dist', 'bin.js')
const MODEL = 'left-model-1'
const REPLY = 'LEFT-REPLY-OK'
const SENT = 'hello there'
const LEFT = '\u001b[D'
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
	for (const server of servers.splice(0)) {
		server.closeAllConnections()
		await new Promise((done) => server.close(done))
	}
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function launch() {
	const root = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-left-')))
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
	// The model's answer waits here until `release()`; the request itself is noted as it arrives.
	let release: () => void = () => {}
	const released = new Promise<void>((done) => {
		release = done
	})
	let arrived: () => void = () => {}
	const requested = new Promise<void>((done) => {
		arrived = done
	})
	const server = createServer((request, response) => {
		if (request.url?.endsWith('/chat/completions')) {
			arrived()
			void released.then(() => {
				response.writeHead(200, { 'content-type': 'text/event-stream' })
				const chunk = (delta: object, finish: string | null, usage?: object) =>
					`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: MODEL, choices: usage ? [] : [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`
				response.write(chunk({ role: 'assistant', content: REPLY }, null))
				response.write(chunk({}, 'stop'))
				response.write(
					chunk({}, null, { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16 }),
				)
				response.end('data: [DONE]\n\n')
			})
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
		args: [entry, '--permission-mode', 'prompt'],
		env: {
			CI: 'true',
			GITHUB_ACTIONS: 'true',
			NAMZU_FULLSCREEN: '0',
			NAMZU_HOME: home,
			HOME: root,
			OPENAI_API_KEY: 'not-a-secret',
			TEST_MODEL_URL: url,
			NAMZU_MODEL_CATALOGUE_REFRESH: '0',
			NAMZU_NETWORK: 'off',
			ANTHROPIC_API_KEY: null,
			GEMINI_API_KEY: null,
			OPENROUTER_API_KEY: null,
		},
		cols: 100,
		rows: 24,
	})
	manager.attach({ terminalId: info.id, viewerId: 'test', writer: true, force: false })
	;(
		manager as unknown as {
			get(id: string): { screen: { onResponse(listener: (data: string) => void): unknown } }
		}
	)
		.get(info.id)
		.screen.onResponse((data) => manager.write({ terminalId: info.id, viewerId: 'test', data }))
	const screenHas = async (done: (lines: string[]) => boolean): Promise<string[]> => {
		for (;;) {
			await manager.screenSettled(info.id)
			const lines = manager.screenLines(info.id).map((line) => line.trimEnd())
			if (done(lines)) return lines
			await new Promise<void>((resume) => waiting.push(resume))
		}
	}
	const type = (text: string) =>
		manager.write({ terminalId: info.id, viewerId: 'test', data: text })
	return { screenHas, type, release, requested }
}

const boxDrawn = (lines: string[]) =>
	lines.some((line) => line.includes('shift+tab')) && lines.some((line) => line.startsWith('❯'))
const hasText = (text: string) => (lines: string[]) => lines.some((line) => line.includes(text))

const HINT = 'Press ← again to open agents'

describe.skipIf(!binding || process.platform === 'win32')(
	'a left arrow right after a message was sent',
	() => {
		it.each([
			{ name: 'sent, then the arrow once the model was asked', together: false },
			{ name: 'Enter and the arrow in one write', together: true },
		])(
			'asks for a second press and keeps the conversation on the screen: $name',
			async ({ together }) => {
				const { screenHas, type, release, requested } = await launch()
				await screenHas(boxDrawn)
				type(SENT)
				await screenHas(hasText(SENT))
				if (together) type(`\r${LEFT}`)
				else {
					type('\r')
					await requested
					type(LEFT)
				}
				// The arrow's answer, whichever it is: the hint (the first press only says what the second does)
				// or the agents screen. The screen is read at every redraw, so the hint is seen when it is drawn.
				const answered = await screenHas(
					(lines) => hasText(HINT)(lines) || lines.some((line) => line.includes('New sessions in')),
				)
				expect(answered.some((line) => line.includes('New sessions in'))).toBe(false)
				expect(hasText(HINT)(answered)).toBe(true)
				await requested
				release()
				const lines = await screenHas(hasText(REPLY))
				expect(lines.some((line) => line.includes('New sessions in'))).toBe(false)
				expect(lines.some((line) => line.includes(SENT))).toBe(true)
			},
			90_000,
		)
	},
)
