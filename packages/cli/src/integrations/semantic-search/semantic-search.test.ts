import { EventEmitter, once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '@namzu/sdk'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { removeTempDir } from '../../__fixtures__/temp-dir.js'
import { runCli } from '../../cli.js'
import { loadConfig } from '../../config/load.js'
import type { SemanticSearchConfig } from '../../config/schema.js'
import { HOSTS, toolOptionsFromConfig } from '../../config/session-options.js'
import { chunkCode } from './chunk.js'
import { checkEmbeddingConsent } from './consent.js'
import { embeddingTarget } from './embedding.js'
import { SemanticIndex, indexStatus } from './index.js'
import { createSemanticSearchTool } from './tool.js'

const code = 'export function retryConnectionAfterTimeout() { return connection.retry(); }\n'
const unrelated = 'export function formatDatesForCalendar() { return calendar.render(); }\n'
const model = 'test-embedding'
let temporary: string
let root: string
let projectDir: string
const indexes: SemanticIndex[] = []
const servers: ReturnType<typeof createServer>[] = []

beforeEach(() => {
	temporary = realpathSync(mkdtempSync(join(tmpdir(), 'namzu-semantic-')))
	root = join(temporary, 'project')
	projectDir = join(temporary, 'state')
	mkdirSync(root)
	mkdirSync(join(root, '.git'))
	mkdirSync(projectDir)
})

afterEach(async () => {
	for (const index of indexes.splice(0)) await index.close()
	for (const server of servers.splice(0)) {
		server.closeAllConnections()
		await new Promise<void>((resolve, reject) =>
			server.close((error) => (error ? reject(error) : resolve())),
		)
	}
	vi.unstubAllEnvs()
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
	removeTempDir(temporary)
})

function embeddingResponse(texts: string[]) {
	return {
		data: texts
			.map((text, index) => ({
				index,
				embedding: /retry|reconnect/u.test(text) ? [1, 0] : [0, 1],
			}))
			.reverse(),
	}
}

function fakeEmbedding(onBatch?: (batch: string[]) => void) {
	const calls: string[][] = []
	const config = {
		provider: 'openai-compatible',
		model,
		mode: 'on',
		baseUrl: 'https://embeddings.example.test/v1',
	} as const
	const target = embeddingTarget(config)
	if (!target) throw new Error('Expected an embedding target')
	vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
		expect(url).toBe(`${target.baseUrl}/embeddings`)
		expect(init.redirect).toBe('error')
		const input = JSON.parse(String(init.body)) as {
			model: string
			input: string[]
			dimensions?: number
		}
		expect(input.model).toBe(model)
		expect(input.dimensions).toBeUndefined()
		calls.push(input.input)
		onBatch?.(input.input)
		return Response.json(embeddingResponse(input.input))
	})
	return { calls, target }
}

function openIndex(target: NonNullable<ReturnType<typeof embeddingTarget>>) {
	const index = new SemanticIndex(root, projectDir, target)
	indexes.push(index)
	return index
}

describe('code chunking', () => {
	it('uses syntax boundaries before overflowing a block', async () => {
		const declaration = `export const greeting = '${'é🙂'.repeat(185)}';`
		const next = `export const farewell = '${'b'.repeat(580)}';\n`
		const blocks = await chunkCode('greetings.ts', `${declaration}\n${next}`)
		expect(blocks).toEqual([
			{ code: `${declaration}\n`, startLine: 1, endLine: 1 },
			{ code: next, startLine: 2, endLine: 2 },
		])
	})

	it('falls back to lines and bounds short tails, long lines and oversized files', async () => {
		const line = `${'x'.repeat(599)}\n`
		expect(await chunkCode('module.py', line.repeat(2))).toEqual([
			{ code: line, startLine: 1, endLine: 1 },
			{ code: line, startLine: 2, endLine: 2 },
		])
		expect(await chunkCode('broken.ts', line.repeat(2).replace('x', '}'))).toHaveLength(2)
		const long = await chunkCode('module.py', 'a'.repeat(2_020))
		expect(long.map((block) => block.code.length)).toEqual([1_000, 1_020])
		expect(long.every((block) => block.startLine === 1 && block.endLine === 1)).toBe(true)
		expect(await chunkCode('tiny.ts', 'let x = 1')).toEqual([])
		expect(await chunkCode('huge.ts', 'é'.repeat(500_001))).toEqual([])
	})
})

describe('embedding consent', () => {
	it('defaults to configured loopback only and checks the actual destination', () => {
		expect(embeddingTarget()).toBeUndefined()
		expect(embeddingTarget({ provider: 'ollama', model })?.local).toBe(true)
		expect(embeddingTarget({ provider: 'lmstudio', model })?.local).toBe(true)
		const remote = {
			provider: 'ollama',
			baseUrl: 'https://embeddings.example.test/v1',
			model,
		} as const
		expect(embeddingTarget(remote)).toBeUndefined()
		expect(embeddingTarget({ provider: 'openai-compatible', model })).toBeUndefined()
		expect(embeddingTarget({ ...remote, mode: 'on' })?.local).toBe(false)
		expect(embeddingTarget({ provider: 'ollama', model, mode: 'off' })).toBeUndefined()
	})

	it('takes the destination and consent from user settings and passes them to interactive hosts', () => {
		vi.stubEnv('NAMZU_HOME', projectDir)
		const user = { provider: 'ollama', model, mode: 'auto' } satisfies SemanticSearchConfig
		writeFileSync(join(projectDir, 'config.yaml'), `semanticSearch: ${JSON.stringify(user)}\n`)
		writeFileSync(
			join(root, 'namzu.config.json'),
			JSON.stringify({
				semanticSearch: { ...user, mode: 'on', baseUrl: 'https://embeddings.example.test/v1' },
			}),
		)
		const config = loadConfig({ cwd: root })
		expect(config.semanticSearch).toEqual(user)
		expect(toolOptionsFromConfig(config, HOSTS.terminal).semanticSearch).toEqual(user)
		expect(toolOptionsFromConfig(config, HOSTS.acpDesktop).semanticSearch).toEqual(user)
		expect(toolOptionsFromConfig(config, HOSTS.pal).semanticSearch).toBeUndefined()
	})
})

describe('semantic index', () => {
	it('batches, obeys ignore rules, reuses hashes across sessions and returns complete hits', async () => {
		const { calls, target } = fakeEmbedding()
		mkdirSync(join(root, 'src'))
		mkdirSync(join(root, '.namzu'))
		writeFileSync(join(root, '.gitignore'), '*.secret.ts\n')
		writeFileSync(join(root, 'src', '.ignore'), 'ignored.ts\n')
		writeFileSync(join(root, 'src', 'network.ts'), code)
		writeFileSync(join(root, 'calendar.ts'), unrelated)
		writeFileSync(join(root, 'hidden.secret.ts'), code)
		writeFileSync(join(root, 'src', 'ignored.ts'), code)
		writeFileSync(join(root, '.namzu', 'private.ts'), code)
		writeFileSync(join(root, 'oversized.ts'), 'x'.repeat(1_000_001))

		const first = openIndex(target)
		await first.refresh()
		expect(await indexStatus(projectDir, root, target)).toBe(true)
		expect(calls).toHaveLength(1)
		expect(calls[0]).toEqual(expect.arrayContaining([code, unrelated]))
		expect(calls[0]).toHaveLength(2)
		await first.close()
		indexes.pop()

		const second = openIndex(target)
		const tool = createSemanticSearchTool(second)
		const context = { workingDirectory: root } as ToolContext
		const result = await tool.execute(
			{ query: 'how does a connection reconnect?', path: 'src' },
			context,
		)
		expect(result.data).toEqual({
			hits: [{ path: 'src/network.ts', score: 1, startLine: 1, endLine: 1, code }],
		})
		expect(result.output).toContain(code)
		expect(calls.slice(1)).toEqual([['how does a connection reconnect?']])

		const modified = code.replace('retry();', 'retryWithBackoff();')
		writeFileSync(join(root, 'src', 'network.ts'), modified)
		await second.refresh()
		expect(calls.at(-1)).toEqual([modified])
		renameSync(join(root, 'src', 'network.ts'), join(root, 'src', 'network.secret.ts'))
		const afterRename = await tool.execute({ query: 'reconnect', path: 'src' }, context)
		expect(afterRename.data).toEqual({ hits: [] })
		expect(await tool.execute({ query: 'reconnect', path: '../state' }, context)).toMatchObject({
			success: false,
			error: expect.stringContaining('project-relative'),
		})
		expect(tool.discoveryHint).toMatch(/grep/)
	})

	it('returns the default 50, honors custom scores and limits, and caps requests at 200', async () => {
		const { calls, target } = fakeEmbedding()
		for (let i = 0; i < 201; i++) writeFileSync(join(root, `network-${i}.ts`), code)
		const tool = createSemanticSearchTool(openIndex(target))
		const context = { workingDirectory: root } as ToolContext
		const reply = await tool.execute({ query: 'reconnect' }, context)
		expect(reply.data).toMatchObject({ hits: expect.any(Array) })
		expect((reply.data as { hits: unknown[] }).hits).toHaveLength(50)
		expect(calls.slice(0, -1).map((batch) => batch.length)).toEqual([64, 64, 64, 9])
		const largest = await tool.execute({ query: 'reconnect', limit: 200 }, context)
		expect((largest.data as { hits: unknown[] }).hits).toHaveLength(200)
		const belowDefault = await tool.execute({ query: 'format', min_score: 0, limit: 2 }, context)
		expect((belowDefault.data as { hits: unknown[] }).hits).toHaveLength(2)
		expect((await tool.execute({ query: 'reconnect', limit: 201 }, context)).success).toBe(false)
	})

	it('refuses the next request in an open index after settings turn it off', async () => {
		const { calls, target } = fakeEmbedding()
		vi.stubEnv('NAMZU_HOME', projectDir)
		const config = { provider: 'openai-compatible', mode: 'on', model, baseUrl: target.baseUrl }
		const configPath = join(projectDir, 'config.yaml')
		writeFileSync(
			configPath,
			`semanticSearch: ${JSON.stringify(config)}
`,
		)
		writeFileSync(join(root, 'network.ts'), code)
		const index = new SemanticIndex(root, projectDir, target, checkEmbeddingConsent(root, target))
		indexes.push(index)
		await index.refresh()
		writeFileSync(
			configPath,
			`semanticSearch: ${JSON.stringify({ ...config, mode: 'off' })}
`,
		)
		await expect(index.search('reconnect', undefined, 50, 0.4)).rejects.toThrow('is off')
		expect(calls).toEqual([[code]])
	})

	it('updates a watched index after a file changes', async () => {
		const updated = code.replace('retry();', 'retryAfterDelay();')
		const events = new EventEmitter()
		const uploaded = once(events, 'uploaded')
		const { target } = fakeEmbedding((batch) => {
			if (batch.includes(updated)) events.emit('uploaded')
		})
		const path = join(root, 'network.ts')
		writeFileSync(path, code)
		const index = openIndex(target)
		index.startWatching((error) => events.emit('error', error))
		await index.refresh()
		writeFileSync(path, updated)
		await uploaded
	})
})

it('runs status, rebuild and off through the CLI command registry', async () => {
	const { calls, target } = fakeEmbedding()
	vi.stubEnv('NAMZU_HOME', projectDir)
	vi.spyOn(process, 'cwd').mockReturnValue(root)
	const output: string[] = []
	vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
		output.push(String(chunk))
		return true
	})
	const config = { provider: 'openai-compatible', mode: 'on', model, baseUrl: target.baseUrl }
	writeFileSync(
		join(projectDir, 'config.yaml'),
		`semanticSearch: ${JSON.stringify(config)}
`,
	)
	writeFileSync(join(root, 'network.ts'), code)
	const command = (...args: string[]) => runCli({ argv: ['node', 'namzu', 'index', ...args] })
	expect(await command('rebuild', '--help')).toBe(0)
	expect(output.join('')).toContain('Re-embed this folder')
	expect(calls).toEqual([])
	expect(await command('status')).toBe(0)
	expect(output.join('')).toContain('has no index')
	expect(await command('rebuild')).toBe(0)
	expect(calls).toEqual([[code]])
	expect(await command('status')).toBe(0)
	expect(output.join('')).toContain('An index exists')
	expect(await command('off')).toBe(0)
	expect(loadConfig({ cwd: root }).semanticSearch?.mode).toBe('off')
})

it('indexes and searches through a local HTTP embedding server', async (test) => {
	const server = createServer(async (request, response) => {
		let body = ''
		for await (const chunk of request) body += chunk.toString()
		const input = JSON.parse(body) as { model: string; input: string[] }
		if (request.url !== '/v1/embeddings' || input.model !== model) {
			response.writeHead(400).end()
			return
		}
		response.setHeader('content-type', 'application/json')
		response.end(JSON.stringify(embeddingResponse(input.input)))
	})
	server.listen(0, '127.0.0.1')
	try {
		await once(server, 'listening')
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EPERM') {
			test.skip('This environment blocks loopback sockets')
			return
		}
		throw error
	}
	servers.push(server)
	const address = server.address()
	if (!address || typeof address === 'string') throw new Error('Missing test server address')
	const target = embeddingTarget({
		provider: 'ollama',
		model,
		baseUrl: `http://localhost:${address.port}/v1`,
	})
	if (!target) throw new Error('Expected a local embedding target')
	writeFileSync(join(root, 'network.ts'), code)
	const tool = createSemanticSearchTool(openIndex(target))
	const result = await tool.execute({ query: 'how does a connection reconnect?' }, {
		workingDirectory: root,
	} as ToolContext)
	expect(result.data).toEqual({
		hits: [{ path: 'network.ts', score: 1, startLine: 1, endLine: 1, code }],
	})
})
