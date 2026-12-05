import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { removeTempDir } from '../__fixtures__/temp-dir.js'

const BIN = fileURLToPath(new URL('../../dist/bin.js', import.meta.url))

const frame = (type: string, body: Record<string, unknown>): string =>
	`event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`

/**
 * `namzu -p --output-format json` through a whole turn against a local server
 * that speaks the vendor's wire format: the result carries the conversation id,
 * how it ended and how long it took, and `--add-dir` reaches the session's
 * roots in print mode.
 */
describe('print mode final result', () => {
	let server: Server
	let port = 0
	let home: string
	let extra: string
	const bodies: string[] = []

	beforeAll(async () => {
		expect(existsSync(BIN), `${BIN} is missing: run \`pnpm --filter @namzu/cli build\` first`).toBe(
			true,
		)
		server = createServer((req, res) => {
			let body = ''
			req.on('data', (chunk) => {
				body += chunk
			})
			req.on('end', () => {
				bodies.push(body)
				res.writeHead(200, { 'content-type': 'text/event-stream' })
				res.write(
					frame('message_start', {
						message: {
							id: 'msg_1',
							type: 'message',
							role: 'assistant',
							model: 'claude-haiku-5-5',
							content: [],
							usage: { input_tokens: 4, output_tokens: 1 },
						},
					}),
				)
				res.write(
					frame('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
				)
				res.write(
					frame('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'hello' } }),
				)
				res.write(frame('content_block_stop', { index: 0 }))
				res.write(
					frame('message_delta', {
						delta: { stop_reason: 'end_turn' },
						usage: { output_tokens: 5 },
					}),
				)
				res.write(frame('message_stop', {}))
				res.end()
			})
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		const address = server.address()
		port = typeof address === 'object' && address ? address.port : 0
		home = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-print-result-')))
		extra = join(home, 'elsewhere')
		mkdirSync(extra)
		mkdirSync(join(home, 'work'))
	})
	afterAll(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()))
		removeTempDir(home)
	})

	const run = (args: string[]) =>
		new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
			const child = spawn(process.execPath, [BIN, ...args], {
				cwd: join(home, 'work'),
				env: {
					PATH: process.env.PATH ?? '',
					HOME: home,
					CI: '1',
					LANG: 'C.UTF-8',
					NAMZU_NETWORK: 'off',
					ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
					ANTHROPIC_AUTH_TOKEN: 'fixture',
					ANTHROPIC_API_KEY: 'fixture',
				},
			})
			let out = ''
			let err = ''
			child.stdout.on('data', (chunk) => {
				out += chunk
			})
			child.stderr.on('data', (chunk) => {
				err += chunk
			})
			child.on('error', reject)
			child.on('close', (exit) => resolve({ stdout: out, stderr: err, code: exit }))
		})

	const model = ['--provider', 'anthropic', '--model', 'claude-haiku-5-5', '--trust']

	it('names the conversation, how it ended, the model calls and the time', async () => {
		const { stdout, stderr, code } = await run([
			'-p',
			'--output-format',
			'json',
			...model,
			'--',
			'hi',
		])
		expect(code, stderr.slice(-800)).toBe(0)
		const result = JSON.parse(stdout) as Record<string, unknown>
		expect(result).toMatchObject({ text: 'hello', subtype: 'success', numTurns: 1 })
		expect(typeof result.sessionId).toBe('string')
		expect((result.sessionId as string).length).toBeGreaterThan(0)
		expect(typeof result.durationMs).toBe('number')
		expect(result.durationMs as number).toBeGreaterThanOrEqual(0)
	}, 60_000)

	it.each(['exec', '-p'])(
		'returns final JSON from %s with the global format',
		async (command) => {
			const { stdout, stderr, code } = await run([
				'--format',
				'json',
				command,
				...model,
				'--',
				'hi',
			])
			expect(code, stderr.slice(-800)).toBe(0)
			expect(JSON.parse(stdout)).toMatchObject({ text: 'hello', subtype: 'success' })
		},
		60_000,
	)

	it('prints an eval report with the global JSON format', async () => {
		const suites = join(home, 'suites')
		mkdirSync(suites)
		writeFileSync(
			join(suites, 'check.eval.js'),
			'export default () => ({ name: "check", cases: [], mean: 1, passed: 1, failed: 0, inconclusive: 0, byScorer: {}, durationMs: 1 })',
		)
		const { stdout, stderr, code } = await run(['--format', 'json', 'eval', '--dir', suites])
		expect(code, stderr.slice(-800)).toBe(0)
		const reports = stdout
			.trim()
			.split(/\n(?=\{)/)
			.map((report) => JSON.parse(report))
		expect(reports).toMatchObject([
			{ schemaVersion: 2, run: {}, suites: [{ suite: 'check', report: { passed: 1 } }] },
		])
	}, 60_000)

	it('refuses a structured watch before starting and still answers help', async () => {
		const refused = await run(['--format', 'json', 'watch'])
		expect(refused.code).toBe(64)
		expect(refused.stdout).toBe('')
		expect(refused.stderr.replace(/\s+/g, ' ')).toContain(
			'Namzu watch does not support --format json',
		)

		const help = await run(['--format', 'json', 'watch', '--help'])
		expect(help.code).toBe(0)
		expect(help.stdout).toContain('namzu watch')
	}, 60_000)

	it('puts a folder named by --add-dir among the session roots in print mode', async () => {
		bodies.length = 0
		const { stderr, code } = await run(['-p', '--add-dir', extra, ...model, '--', 'hi'])
		expect(code, stderr.slice(-800)).toBe(0)
		expect(bodies.join('\n')).toContain(extra)
		bodies.length = 0
		const without = await run(['-p', ...model, '--', 'hi'])
		expect(without.code, without.stderr.slice(-800)).toBe(0)
		expect(bodies.join('\n')).not.toContain(extra)
	}, 60_000)

	it('refuses a folder that is not there, before any request is made', async () => {
		bodies.length = 0
		const missing = join(home, 'missing')
		const { stderr, code } = await run(['-p', '--add-dir', missing, ...model, '--', 'hi'])
		expect(code).toBe(64)
		expect(stderr).toContain(`--add-dir does not exist: ${missing}`)
		expect(bodies).toEqual([])
	}, 60_000)

	it('refuses it in the event stream too, as an error event', async () => {
		const missing = join(home, 'missing')
		const { stdout } = await run(['exec', '--json', '--add-dir', missing, ...model, '--', 'hi'])
		const events = stdout
			.split('\n')
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Record<string, unknown>)
		expect(events[0]).toMatchObject({ kind: 'error' })
		expect(String(events[0]?.message)).toContain('--add-dir does not exist')
	}, 60_000)
})
