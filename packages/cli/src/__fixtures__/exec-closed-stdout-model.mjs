import { existsSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'

// A model that can send a delta after the parent has closed the real stdout pipe.
const args = process.argv.slice(process.argv.indexOf('exec') + 1)
const streaming = args.includes('--json') && args.at(-1) === 'truncate'
const answer = 'FIXTURE-ANSWER'
const textChunk = answer.repeat(1024)

function frame(type, fields) {
	return 'event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n'
}

const fetch = globalThis.fetch
globalThis.fetch = async (url, options) => {
	if (!String(url).includes('/v1/messages')) return fetch(url, options)
	if (streaming) {
		const gate = process.env.EXEC_FIXTURE_GATE
		await new Promise((resolve) => {
			const watcher = watch(dirname(gate), (_event, name) => {
				if (name === basename(gate)) {
					watcher.close()
					resolve()
				}
			})
			if (existsSync(gate)) {
				watcher.close()
				resolve()
			}
		})
	}
	const stream = new ReadableStream({
		start(controller) {
			const send = (type, fields) =>
				controller.enqueue(Buffer.from(frame(type, fields)))
			send('message_start', {
				message: {
					id: 'm',
					type: 'message',
					role: 'assistant',
					model: 'claude-haiku-5-5',
					content: [],
					usage: { input_tokens: 5, output_tokens: 1 },
				},
			})
			send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
			const longReply = !streaming && args.at(-1) === 'truncate'
			for (let i = 0; i < (longReply ? 32 : 1); i += 1) {
				send('content_block_delta', {
					index: 0,
					delta: { type: 'text_delta', text: longReply ? textChunk : answer },
				})
			}
			if (streaming) {
				// Keep the reply open until the CLI cancels its request.
				options.signal.addEventListener('abort', () => controller.error(options.signal.reason), {
					once: true,
				})
				return
			}
			send('content_block_stop', { index: 0 })
			send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } })
			send('message_stop', {})
			controller.close()
		},
	})
	return new Response(stream, { headers: { 'content-type': 'text/event-stream' } })
}
