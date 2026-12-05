import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'

import { expect, it, vi } from 'vitest'

import { StdioCodeNavigationProvider } from '../stdio.js'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

interface Message {
	id?: number
	method: string
	params: { textDocument?: { uri: string; text?: string } }
}

function fakeServer(symbolProvider: string, definitionUri?: string): Message[] {
	const messages: Message[] = []
	const opened = new Map<string, string | undefined>()
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		exitCode: null,
		signalCode: null,
		kill: vi.fn(),
	})
	vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
	child.stdin.on('data', (frame: Buffer) => {
		const bodyStart = frame.indexOf('\r\n\r\n') + 4
		const message: Message = JSON.parse(frame.subarray(bodyStart).toString('utf8'))
		messages.push(message)
		const { id, method, params } = message
		const document = params.textDocument
		if (document && method === 'textDocument/didOpen') opened.set(document.uri, document.text)
		if (document && method === 'textDocument/didClose') opened.delete(document.uri)
		if (id === undefined) return
		const send = (payload: object) => {
			const body = JSON.stringify({ jsonrpc: '2.0', id, ...payload })
			child.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
		}
		if (method === 'textDocument/definition' && definitionUri) {
			send({ method: 'workspace/configuration' })
			send({ result: { uri: definitionUri, range: { start: { line: 0, character: 0 } } } })
			return
		}
		const reply =
			document && !opened.has(document.uri)
				? { error: { code: -32602, message: 'Document is not open' } }
				: {
						result:
							method === 'initialize'
								? { capabilities: { [symbolProvider]: true } }
								: method === 'textDocument/hover' && document
									? { contents: opened.get(document.uri) }
									: [],
					}
		send(reply)
	})
	void once(child.stdin, 'end').then(() => child.emit('exit', 0, null))
	return messages
}

it.each(['documentSymbolProvider', 'workspaceSymbolProvider'])(
	'synchronizes files before navigation and %s requests',
	async (capability) => {
		const rootDir = await mkdtemp(join(tmpdir(), 'namzu-lsp-sync-'))
		const messages = fakeServer(capability)
		const provider = new StdioCodeNavigationProvider({
			command: process.execPath,
			rootDir,
		})
		try {
			const ts = join(rootDir, 'çağrı.ts')
			const c = join(rootDir, 'main.c')
			const original = 'const çağrı = 1\n'
			const edited = 'const çağrı = 42\n'
			const cText = 'int main(void) { return 0; }\n'
			await writeFile(ts, original)
			await writeFile(c, cText)

			const results = await Promise.all([
				provider.definition(ts, 0, 6),
				provider.references(ts, 0, 6),
			])
			expect(results).toEqual([
				{ kind: 'locations', locations: [] },
				{ kind: 'locations', locations: [] },
			])
			expect(await provider.hover(ts, 0, 6)).toEqual({ kind: 'hover', contents: original.trim() })
			expect(await provider.symbols('main', c)).toEqual({ kind: 'symbols', symbols: [] })

			await writeFile(ts, edited)
			expect(await provider.hover(ts, 0, 6)).toEqual({ kind: 'hover', contents: edited.trim() })

			const missing = join(rootDir, 'missing.ts')
			expect(await provider.definition(missing, 0, 0)).toMatchObject({
				kind: 'failed',
				error: expect.stringContaining('missing.ts'),
			})
			await writeFile(missing, '')
			await truncate(missing, 16 * 1024 * 1024)
			expect(await provider.definition(missing, 0, 0)).toMatchObject({
				kind: 'failed',
				error: expect.stringContaining('byte limit'),
			})

			await provider.dispose()
			const opened = (file: string, languageId: string, version: number, text: string) => ({
				jsonrpc: '2.0',
				method: 'textDocument/didOpen',
				params: { textDocument: { uri: pathToFileURL(file).href, languageId, version, text } },
			})
			const closed = (file: string) => ({
				jsonrpc: '2.0',
				method: 'textDocument/didClose',
				params: { textDocument: { uri: pathToFileURL(file).href } },
			})
			const methods = messages.map(({ method }) => method)
			expect(methods.slice(0, 3)).toEqual(['initialize', 'initialized', 'textDocument/didOpen'])
			expect(methods.slice(3, 5).sort()).toEqual([
				'textDocument/definition',
				'textDocument/references',
			])
			expect(methods.slice(5)).toEqual([
				'textDocument/hover',
				'textDocument/didOpen',
				capability === 'documentSymbolProvider'
					? 'textDocument/documentSymbol'
					: 'workspace/symbol',
				'textDocument/didClose',
				'textDocument/didOpen',
				'textDocument/hover',
				'textDocument/didClose',
				'textDocument/didClose',
				'shutdown',
				'exit',
			])
			expect(messages.filter(({ method }) => method === 'textDocument/didOpen')).toEqual([
				opened(ts, 'typescript', 1, original),
				opened(c, 'c', 1, cText),
				opened(ts, 'typescript', 2, edited),
			])
			expect(messages[8]).toEqual(closed(ts))
			expect(new Set(messages.slice(-4, -2))).toEqual(new Set([closed(ts), closed(c)]))
		} finally {
			await provider.dispose()
			await rm(rootDir, { recursive: true, force: true })
		}
	},
)

it('keeps waiting for a definition when a server request reuses its id', async () => {
	const rootDir = await mkdtemp(join(tmpdir(), 'namzu-lsp-collision-'))
	const source = join(rootDir, 'source.ts')
	const target = join(rootDir, 'place.ts')
	fakeServer('definitionProvider', pathToFileURL(target).href)
	const provider = new StdioCodeNavigationProvider({ command: process.execPath, rootDir })
	try {
		await writeFile(source, 'const value = 1')
		expect(await provider.definition(source, 0, 6)).toEqual({
			kind: 'locations',
			locations: [{ path: expect.stringMatching(/\/place\.ts$/), line: 0, character: 0 }],
		})
	} finally {
		await provider.dispose()
		await rm(rootDir, { recursive: true, force: true })
	}
})
