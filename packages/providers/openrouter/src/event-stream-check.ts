import { ProviderRequestError } from '@namzu/sdk'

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
 *
 * `guard` wraps each read of the body so a caller can bound it (a timeout, an abort).
 */
export async function eventStreamResponse(
	response: Response,
	providerId: string,
	guard: <T>(read: () => Promise<T>) => Promise<T> = (read) => read(),
): Promise<Response> {
	const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
	if (mediaType === 'text/event-stream' || !response.body) return response
	const reader = response.body.getReader()
	const buffered: Uint8Array[] = []
	let first: number | undefined
	try {
		while (first === undefined) {
			const { done, value } = await guard(() => reader.read())
			if (done) break
			buffered.push(value)
			first = firstSignificantByte(value)
		}
	} catch (err) {
		void reader.cancel().catch(() => undefined)
		throw err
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
