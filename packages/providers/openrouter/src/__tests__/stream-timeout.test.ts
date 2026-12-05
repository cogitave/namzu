import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OpenRouterProvider } from '../client.js'

beforeEach(() => {
	vi.useFakeTimers()
	// Native AbortSignal.timeout uses a timer outside Vitest's fake clock.
	vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
		const controller = new AbortController()
		setTimeout(() => controller.abort(new DOMException('Request timed out', 'TimeoutError')), ms)
		return controller.signal
	})
})

afterEach(() => {
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

const encoder = new TextEncoder()

function frame(last: boolean) {
	const data = {
		id: 'id',
		choices: [{ index: 0, delta: { content: 'x' }, finish_reason: last ? 'stop' : null }],
	}
	return encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
}

function start(
	options: { headersMs?: number; chunks?: number; stall?: boolean; signal?: AbortSignal } = {},
) {
	const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
		const signal = init?.signal
		if (!signal) throw new Error('Expected a fetch signal')
		if (options.headersMs) {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(resolve, options.headersMs)
				signal.addEventListener(
					'abort',
					() => {
						clearTimeout(timer)
						reject(signal.reason)
					},
					{ once: true },
				)
			})
		}

		let sent = 0
		let timer: ReturnType<typeof setTimeout>
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				signal.addEventListener(
					'abort',
					() => {
						clearTimeout(timer)
						controller.error(signal.reason)
					},
					{ once: true },
				)
			},
			pull(controller) {
				if (options.chunks === undefined || (options.stall && sent === options.chunks)) return
				return new Promise<void>((resolve) => {
					timer = setTimeout(() => {
						const last = ++sent === options.chunks
						const bytes =
							sent === 1 || last ? frame(last && !options.stall) : encoder.encode(': keepalive\n\n')
						controller.enqueue(bytes)
						if (last && !options.stall) controller.close()
						resolve()
					}, 250)
				})
			},
			cancel() {
				clearTimeout(timer)
			},
		})
		return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
	})
	vi.stubGlobal('fetch', fetcher)
	const provider = new OpenRouterProvider({
		apiKey: 'k',
		baseUrl: 'https://example.test',
		timeout: 1_000,
	})
	return (async () => {
		const chunks = []
		for await (const chunk of provider.chatStream({
			model: 'm',
			messages: [{ role: 'user', content: 'hi' }],
			signal: options.signal,
		}))
			chunks.push(chunk)
		return chunks
	})()
}

it('completes a stream with bytes arriving beyond the original deadline', async () => {
	const pending = start({ headersMs: 500, chunks: 6 })
	// Attach a handler before advancing time so a regression reports as an assertion failure.
	void pending.catch(() => {})
	await vi.advanceTimersByTimeAsync(2_000)
	await expect(pending).resolves.toEqual(
		expect.arrayContaining([expect.objectContaining({ finishReason: 'stop' })]),
	)
	expect(vi.getTimerCount()).toBe(0)
})

it('times out while waiting for response headers', async () => {
	const result = expect(start({ headersMs: 1_001 })).rejects.toThrow(/timeout/i)
	await vi.advanceTimersByTimeAsync(1_000)
	await result
	expect(vi.getTimerCount()).toBe(0)
})

it('gives each body read a fresh timeout after headers and after data', async () => {
	const pending = start({ headersMs: 500, chunks: 1, stall: true })
	const settled = vi.fn()
	void pending.then(settled, settled)
	await vi.advanceTimersByTimeAsync(1_749)
	expect(settled).not.toHaveBeenCalled()
	const result = expect(pending).rejects.toThrow(/timeout/i)
	await vi.advanceTimersByTimeAsync(1)
	await result
	expect(vi.getTimerCount()).toBe(0)
})

it('preserves caller cancellation while waiting for body bytes', async () => {
	const caller = new AbortController()
	const pending = start({ signal: caller.signal })
	await vi.advanceTimersByTimeAsync(0)
	const reason = new DOMException('Stopped', 'AbortError')
	const result = expect(pending).rejects.toBe(reason)
	caller.abort(reason)
	await result
	expect(vi.getTimerCount()).toBe(0)
})
