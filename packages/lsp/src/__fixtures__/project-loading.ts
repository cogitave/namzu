import { EventEmitter, once } from 'node:events'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'

interface Message {
	id?: number | string
	method?: string
	result?: unknown
	params?: {
		capabilities?: { window?: { workDoneProgress?: boolean } }
		textDocument?: { uri: string }
	}
}

export function projectLoadingServer(rootDir: string, mode: 'reports' | 'silent' | 'stalled') {
	const messages: Message[] = []
	const child = Object.assign(new EventEmitter(), {
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		exitCode: null,
		signalCode: null,
	})
	const didOpen = once(child, 'didOpen')
	const send = (message: Record<string, unknown>) => {
		const body = JSON.stringify({ jsonrpc: '2.0', ...message })
		child.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
	}
	const progress = (kind: string) =>
		send({ method: '$/progress', params: { token: 1, value: { kind, title: 'Loading project' } } })
	let supportsProgress = false
	let loaded = false
	child.stdin.on('data', (frame: Buffer) => {
		const message: Message = JSON.parse(frame.subarray(frame.indexOf('\r\n\r\n') + 4).toString())
		messages.push(message)
		const { id, method, params } = message
		switch (method) {
			case 'initialize':
				supportsProgress = params?.capabilities?.window?.workDoneProgress === true
				send({ id, result: { capabilities: { definitionProvider: true, hoverProvider: true } } })
				break
			case 'textDocument/didOpen':
				setTimeout(() => {
					if (supportsProgress && mode !== 'silent') {
						send({ id: 2, method: 'window/workDoneProgress/create', params: { token: 1 } })
					}
				}, 25)
				child.emit('didOpen')
				break
			case undefined:
				if (id === 2 && message.result === null) progress('begin')
				break
			case 'textDocument/definition':
				send({
					id,
					result: {
						uri: loaded ? pathToFileURL(join(rootDir, 'a.ts')).href : params?.textDocument?.uri,
						range: { start: { line: 0, character: loaded ? 16 : 9 } },
					},
				})
				break
			case 'textDocument/hover':
				send({
					id,
					result: { contents: loaded ? 'function computeTotal()' : 'import computeTotal' },
				})
				break
		}
	})
	void once(child.stdin, 'end').then(() => child.emit('exit', 0, null))
	return {
		child,
		didOpen,
		messages,
		finish() {
			loaded = true
			if (supportsProgress && mode === 'reports') progress('end')
		},
	}
}
