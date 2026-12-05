import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { type Server, createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach } from 'vitest'

import { removeTempDir } from './temp-dir.js'

/**
 * One headless run of the built `namzu exec` against a local server that
 * speaks the vendor's wire format. The run ends when its process ends; nothing
 * waits on a clock.
 */

export const BIN = fileURLToPath(new URL('../../dist/bin.js', import.meta.url))
export const ANSWER = 'FIXTURE-ANSWER'

const roots: string[] = []
const servers: Server[] = []
afterEach(async () => {
	for (const server of servers.splice(0)) await new Promise((done) => server.close(done))
	for (const root of roots.splice(0)) removeTempDir(root)
})

const frame = (type: string, body: Record<string, unknown>): string =>
	`event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`

async function model(): Promise<number> {
	const server = createServer((req, res) => {
		req.resume()
		req.on('end', () => {
			res.writeHead(200, { 'content-type': 'text/event-stream' })
			res.write(
				frame('message_start', {
					message: {
						id: 'm',
						type: 'message',
						role: 'assistant',
						model: 'claude-haiku-5-5',
						content: [],
						usage: { input_tokens: 5, output_tokens: 1 },
					},
				}),
			)
			res.write(
				frame('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
			)
			res.write(
				frame('content_block_delta', { index: 0, delta: { type: 'text_delta', text: ANSWER } }),
			)
			res.write(frame('content_block_stop', { index: 0 }))
			res.write(
				frame('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
			)
			res.write(frame('message_stop', {}))
			res.end()
		})
	})
	servers.push(server)
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const address = server.address()
	return typeof address === 'object' && address ? address.port : 0
}

export interface Ran {
	readonly stdout: string
	readonly stderr: string
	readonly code: number | null
}

/** Starts runs in the same scratch home. A preload can supply a model without a socket. */
export async function createExecFixture(preload?: string) {
	const root = mkdtempSync(join(tmpdir(), 'namzu-exec-output-e2e-'))
	roots.push(root)
	const home = join(root, 'home')
	const namzuHome = join(home, '.namzu')
	const work = join(root, 'work')
	const runtime = join(root, 'xdg')
	mkdirSync(namzuHome, { recursive: true })
	mkdirSync(work)
	mkdirSync(runtime, { mode: 0o700 })
	writeFileSync(join(namzuHome, 'config.yaml'), 'sandbox:\n  enabled: false\n')
	const port = preload ? 0 : await model()
	return async (
		before: readonly string[],
		after: readonly string[],
		cutOutput?: 'line' | 'byte',
	): Promise<Ran> => {
		const command = [
			process.execPath,
			...(preload ? ['--import', preload] : []),
			BIN,
			...before,
			'exec',
			'--trust',
			'--provider',
			'anthropic',
			'--model',
			'claude-haiku-5-5',
			...after,
			'--',
			cutOutput ? 'truncate' : 'go',
		]
		const gate = join(root, 'reader-closed')
		const exitStatus = join(root, 'exit-status')
		const child = spawn(
			preload ? 'sh' : command[0],
			preload
				? [
						'-c',
						// Save the producer's exit code independently of the reader's.
						cutOutput
							? '("$@"; printf "%s" "$?" > "$EXEC_FIXTURE_STATUS") | ' +
								'{ head "$EXEC_FIXTURE_HEAD" 1; exec 0<&-; ' +
								'if [ "$EXEC_FIXTURE_HEAD" = -n ]; then printf x > "$EXEC_FIXTURE_GATE"; fi; }'
							: 'exec "$@" > "$EXEC_FIXTURE_OUTPUT"',
						'sh',
						...command,
					]
				: command.slice(1),
			{
				cwd: work,
				env: {
					PATH: process.env.PATH,
					ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE,
					HOME: home,
					NAMZU_HOME: namzuHome,
					NAMZU_NETWORK: 'off',
					XDG_RUNTIME_DIR: runtime,
					GIT_CONFIG_NOSYSTEM: '1',
					NO_COLOR: '1',
					CI: '1',
					LANG: 'C.UTF-8',
					ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
					ANTHROPIC_AUTH_TOKEN: 'fixture',
					ANTHROPIC_API_KEY: 'fixture',
					EXEC_FIXTURE_GATE: gate,
					EXEC_FIXTURE_OUTPUT: join(root, 'output'),
					EXEC_FIXTURE_STATUS: exitStatus,
					EXEC_FIXTURE_HEAD: cutOutput === 'line' ? '-n' : '-c',
				},
				stdio: ['ignore', 'pipe', 'pipe'],
			},
		)
		let stdout = ''
		let stderr = ''
		child.stdout.on('data', (chunk) => {
			stdout += String(chunk)
		})
		child.stderr.on('data', (chunk) => {
			stderr += String(chunk)
		})
		const code = await new Promise<number | null>((resolve, reject) => {
			child.on('error', reject)
			child.on('close', resolve)
		})
		return {
			stdout: preload && !cutOutput ? readFileSync(join(root, 'output'), 'utf8') : stdout,
			stderr,
			code: cutOutput ? Number(readFileSync(exitStatus, 'utf8')) : code,
		}
	}
}

/** One headless run in a fresh scratch home. */
export async function run(before: readonly string[], after: readonly string[]): Promise<Ran> {
	const exec = await createExecFixture()
	return exec(before, after)
}

export const lines = (text: string): string[] =>
	text.split('\n').filter((line) => line.trim() !== '')

/** An info record on stderr, in any of the shapes the three formats write one in. */
export const infoLines = (stderr: string): string[] =>
	lines(stderr).filter((line) => {
		try {
			const record = JSON.parse(line) as { level?: string; severityText?: string }
			return record.level === 'info' || record.severityText?.toLowerCase() === 'info'
		} catch {
			return /namzu · |Tokens:/.test(line)
		}
	})
