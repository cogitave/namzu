import { ProviderRequestError } from '@namzu/sdk'
import { _iterSSEMessages } from 'openai/core/streaming'

/** Bytes an event-stream body may open with before its first field: whitespace and a UTF-8 BOM. */
const SKIPPED = new Set([0x20, 0x09, 0x0a, 0x0d, 0xef, 0xbb, 0xbf])
/** First letters of the event-stream fields (data, event, id, retry) and of a comment line. */
const STREAM_START = new Set([0x64, 0x65, 0x69, 0x72, 0x3a])

function firstSignificantByte(chunk: Uint8Array): number | undefined {
	for (const byte of chunk) if (!SKIPPED.has(byte)) return byte
	return undefined
}

function notAStream(providerId: string, mediaType: string | undefined): ProviderRequestError {
	const named = mediaType?.replace(/[^a-z0-9.+/-]/g, '').slice(0, 60)
	return new ProviderRequestError({
		kind: 'bad_request',
		providerId,
		shouldRetry: false,
		detail: `the endpoint did not return an event stream${named ? ` (it sent ${named})` : ''}. Check the base URL or gateway`,
	})
}

/**
 * Return a response whose body can be read as server-sent events, or throw.
 *
 * A `text/event-stream` media type is taken at its word. Any other media type, or none,
 * is judged by the body: a gateway's sign-in page or a JSON error starts with something an
 * event stream never does, while some backends send a working stream under another media
 * type (or none at all), and refusing those on the header alone broke them.
 */
async function eventStreamResponse(response: Response, providerId: string): Promise<Response> {
	const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
	if (mediaType === 'text/event-stream' || !response.body) return response
	const reader = response.body.getReader()
	const buffered: Uint8Array[] = []
	let first: number | undefined
	while (first === undefined) {
		const { done, value } = await reader.read()
		if (done) break
		buffered.push(value)
		first = firstSignificantByte(value)
	}
	if (first !== undefined && !STREAM_START.has(first)) {
		void reader.cancel().catch(() => undefined)
		throw notAStream(providerId, mediaType)
	}
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of buffered) controller.enqueue(chunk)
		},
		async pull(controller) {
			const { done, value } = await reader.read()
			if (done) controller.close()
			else controller.enqueue(value)
		},
		cancel(reason) {
			return reader.cancel(reason)
		},
	})
	return new Response(body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	})
}

/** Classify an SSE error using structured fields without attaching its payload. */
export function providerStreamError(
	providerId: string,
	payload: unknown,
	detail?: string,
): ProviderRequestError {
	const fields = payload as { code?: unknown; status?: unknown; type?: unknown } | null
	const throttled = [fields?.code, fields?.status, fields?.type].some(
		(value) =>
			value === 429 ||
			value === '429' ||
			value === 'rate_limit_error' ||
			value === 'rate_limit_exceeded',
	)
	return new ProviderRequestError({ kind: throttled ? 'throttle' : 'server', providerId, detail })
}

/** Decode JSON SSE frames without logging parser errors or keeping the raw payload. */
async function* decodeJsonEventStream<T>(
	events: AsyncIterable<{ event: string | null; data: string }>,
	providerId: string,
): AsyncGenerator<T> {
	for await (const { event, data } of events) {
		if (data === '[DONE]') return
		let parsed: unknown
		try {
			parsed = JSON.parse(data)
		} catch {
			throw new ProviderRequestError({
				kind: 'server',
				providerId,
				detail: 'the provider stream returned malformed JSON',
			})
		}
		const payload = parsed as { error?: unknown } | null
		if (payload?.error || event === 'error') {
			throw providerStreamError(providerId, payload?.error ?? payload)
		}
		yield parsed as T
	}
}

/** The vendor client's own default request timeout, applied when the driver sets none. */
const DEFAULT_IDLE_MS = 600_000

/**
 * Bound the silence between events. The vendor timeout clears once headers arrive, so a body
 * that stalls after the first delta would otherwise wait on the turn watchdog alone. On expiry
 * the request is aborted and a `network` error names the idle time.
 */
export async function* withStreamIdleTimeout<T>(
	source: AsyncIterable<T>,
	idleMs: number,
	abort: () => void,
	providerId: string,
): AsyncGenerator<T> {
	if (!Number.isFinite(idleMs) || idleMs <= 0) {
		yield* source
		return
	}
	const iter = source[Symbol.asyncIterator]()
	try {
		for (;;) {
			let timer: ReturnType<typeof setTimeout> | undefined
			const idle = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					abort()
					reject(
						new ProviderRequestError({
							kind: 'network',
							providerId,
							detail: `the stream was idle for ${Math.round(idleMs / 1000)}s, so the request was aborted`,
						}),
					)
				}, idleMs)
			})
			let result: IteratorResult<T>
			try {
				result = await Promise.race([iter.next(), idle])
			} finally {
				clearTimeout(timer)
			}
			if (result.done) return
			yield result.value
		}
	} finally {
		void iter.return?.()?.catch?.(() => undefined)
	}
}

export async function openAIEventStream<T>(
	pending: Promise<AsyncIterable<T>> & {
		withResponse?: () => Promise<{ data: { controller: AbortController }; response: Response }>
	},
	providerId: string,
	idleMs: number = DEFAULT_IDLE_MS,
): Promise<AsyncIterable<T>> {
	if (typeof pending.withResponse !== 'function') return pending
	const { data, response } = await pending.withResponse()
	const stream = await eventStreamResponse(response, providerId)
	// Use the vendor's SSE framing without its JSON parser, which can log raw frames.
	return withStreamIdleTimeout(
		decodeJsonEventStream<T>(_iterSSEMessages(stream, data.controller), providerId),
		idleMs,
		() => data.controller.abort(),
		providerId,
	)
}
