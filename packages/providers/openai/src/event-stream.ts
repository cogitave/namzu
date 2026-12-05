import { ProviderRequestError } from '@namzu/sdk'
import { _iterSSEMessages } from 'openai/core/streaming'

/** Cancel a successful response whose media type cannot carry server-sent events. */
function assertEventStream(response: Response, providerId: string): void {
	const mediaType = response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase()
	if (mediaType === 'text/event-stream') return
	void response.body?.cancel().catch(() => undefined)
	throw new ProviderRequestError({
		kind: 'bad_request',
		providerId,
		shouldRetry: false,
		detail: 'the endpoint did not return an event stream. Check the base URL or gateway',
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

export async function openAIEventStream<T>(
	pending: Promise<AsyncIterable<T>> & {
		withResponse?: () => Promise<{ data: { controller: AbortController }; response: Response }>
	},
	providerId: string,
): Promise<AsyncIterable<T>> {
	if (typeof pending.withResponse !== 'function') return pending
	const { data, response } = await pending.withResponse()
	assertEventStream(response, providerId)
	// Use the vendor's SSE framing without its JSON parser, which can log raw frames.
	return decodeJsonEventStream(_iterSSEMessages(response, data.controller), providerId)
}
