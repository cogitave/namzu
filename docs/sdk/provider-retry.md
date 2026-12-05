---
type: Reference
title: Provider retry
description: How the kernel retries a model call that failed for a reason that may pass, the options that shape the wait, and the policy the terminal chooses.
resource: packages/sdk/src/provider/retry.ts
tags: [sdk, provider, retry, backoff, cli]
status: stable
generated: { by: process:claude-code, at: 2026-10-19T00:00:00Z }
---

# Provider retry

`withProviderRetry` wraps a provider so that a transient failure is tried again
before it reaches the turn. `query()` applies it to every chain member unless
`retry: false`. Which failures count is decided by the classification in
`types/provider/errors.ts`: a 429, 408, 5xx (including 503 and 529), a socket
reset, a DNS failure and a timeout are retryable; 400, 401, 403, 404 and a
context overflow are not. A response body the peer cut mid-stream (undici's
`TypeError: terminated`) counts as a socket reset, also when a vendor wrapper
dropped the socket error it carried. A response stream that closes without the
provider's own end-of-response marker is reported by the driver as a network
failure of the same kind, so it is retried rather than accepted as a finished
answer. Every driver does this: a final finish reason on the OpenAI wire
(OpenAI, OpenRouter, DeepSeek, Zen on every wire, and servers reached through
`@namzu/http`), `message_stop` on the Anthropic wire, `done` for Ollama, a
terminal finish reason for Google, and a stop reason for LM Studio (a reply that
ends with none, or because the model failed or was unloaded, is cut). A certificate that fails verification (expired, self-signed, wrong host)
is a network failure that is not retried. An abort is never retried.

For the `openai` dialect, `@namzu/http` sends
`stream_options: { include_usage: true }` on streaming requests. It records
token usage from the finish frame or from a separate frame with
`choices: []` before the stream ends. A usage-only frame does not replace the
finish reason required to complete the stream.

The routing driver (`@namzu/openrouter`) also reads token usage from a choice
frame or a separate frame with empty or omitted `choices`, including on custom
endpoints configured through `baseUrl`. The stream still requires a finish reason.

Both dialects of the generic HTTP driver and the routing driver accept SSE
events with LF, CRLF, or CR line endings. A blank line ends an event. The
drivers ignore comments and metadata fields, accept a space immediately after
`data:` if present, and join multiple data lines with a newline before decoding
the payload.

The Google driver reports request timeouts and interrupted reads as network
failures. Invalid streaming JSON and a `MALFORMED_FUNCTION_CALL` finish reason
are retryable server failures. Both report a fixed description that excludes
the response contents.

A successful HTTP response to a streaming call must have media type
`text/event-stream`. The OpenAI, DeepSeek, Anthropic, HTTP and OpenRouter
drivers report a non-retryable `bad_request` with “the endpoint did not return
an event stream” when a gateway or base URL returns another media type.

OpenAI, DeepSeek and Anthropic preserve the caller's exact `signal.reason`,
including when the response is idle. An explicit rate-limit frame becomes
`throttle`, and other error frames and malformed JSON become `server`. These
errors omit the response payload.

For OpenAI and DeepSeek, `timeout` (ten minutes when unset) bounds the wait for
response headers on each request attempt and, once the stream is open, the
silence between two events: a stream that stays quiet that long is aborted and
fails as a retryable `network` error. Pass an abort signal to bound the full
request when calling the driver directly. The kernel's `streamIdleTimeoutMs`
bounds stream silence during a turn.

Two failures on the way to the provider are classified as `network` but are not
retried, because the same request meets the same obstacle again: a proxy that
answered the tunnel request with a refusal (a 407 asks for credentials) and a
certificate that does not chain to an authority the process trusts. They are
read off the failure's cause chain with `readTransportCause`, which returns
`'proxy_auth_required'`, `'proxy_refused'` or `'untrusted_certificate'`, and the
error catalog explains each in its own words (`provider.proxy_auth`,
`provider.proxy_refused`, `provider.untrusted_certificate`) instead of the
general `provider.network` advice. `ErrorFacts.transport` carries the same
value to a custom rule.

## The options

`ProviderRetryConfig` (all optional through `query({ retry })` or a driver's
`retryDefaults`; the last one named wins):

| Option | Default | Meaning |
|---|---|---|
| `maxRetries` | `3` | Retries after the first try. `0` turns retrying off. |
| `initialDelayMs`, `maxDelayMs` | `500`, `16000` | The backoff doubles from the first to the cap. |
| `maxRetryAfterMs` | `60000` | A wait the provider names that is longer than this is not slept: the error is surfaced at once and the turn settles (it pauses, when the failure is recoverable). |
| `jitter` | `'full'` | `'full'` sleeps a random amount between zero and the step. `'proportional'` sleeps the step plus up to a quarter of it, never less. |
| `retryAfter` | `'exact'` | `'exact'` sleeps what `Retry-After` said. `'floor'` sleeps the longer of that and this attempt's backoff. |
| `retryMidStream` | `false` | Also retry a stream that failed after it produced text. Off, such a failure ends the call, because the consumer has already seen the text. A stream that produced only reasoning, or only the start of a tool call, is retried whatever this says. |
| `overloadedFallOverAfter` | off (`0`); the terminal sets `3` | Leave this member after this many overloaded answers in a row and let the provider chain ask the next one. An answer counts when it classifies as `overloaded`, by code and not by status: a 529, a 503, or a provider message that says it is overloaded. Rate limits are not counted, they carry their own wait; a different failure between two overloaded answers restarts the count; any success ends it. `0` or absent keeps the whole retry budget. `query()` passes it to every chain member that has a successor and forces `0` on the last member and on a chain of one, whatever was asked. A bare `withProviderRetry` leaves a member early only when the option is set. |

A provider that sends `x-should-retry: false` is believed: the failure is not
retried whatever its status. `true` is not acted on, because a retryable status
is already retried. Drivers read the header into `ProviderRequestError.shouldRetry`
through `providerHttpError({ shouldRetry })` or `providerVendorError`.

## Leaving a saturated member early

With a chain declared (`fallbackProviders`) and `overloadedFallOverAfter` set, a
member that keeps saying it is overloaded is not argued with for the whole
budget: after that many answers in a row (the terminal sets three) the error escapes as it would when the budget is
spent, and the chain moves to the next member. The terminal's budget is eleven
tries, so before this a saturated head cost eleven tries and their waits before
the second member was asked; with the terminal's setting it costs three. The SDK
leaves the option off, so an embedding host that declares a chain keeps the whole
budget until it opts in. The `fallback` notice (and
`provider_fallback` event) names the member and model left, carries
`code: 'overloaded'`, and its `reason` begins "Left after 3 overloaded answers
in a row". Only a chain the host declared is affected: a lone provider, and the
last member of a chain, keep the whole budget even when the option is set. The swap loses the prompt cache,
as every fall-over does, which is why one overloaded answer followed by a success
does not trigger it.

In the terminal this composes with auto model routing without double-switching:
routing reads only how a turn ended. A turn the chain recovered ends well, so the
next turn is routed as usual; a turn the whole chain failed ends in a provider
error, and only then does the next routed turn climb one tier. Auto-routed turns
carry no fallback chain today, so the two never see the same failure. Leaving a
member is shown by the `fallback` notice only; it is not written to the routing
history.

A finite token budget changes this path: a 5xx that came back without usage is
counted as unresolved spend and the budget then refuses further requests, so no
retry and no fall-over follows it. A turn with no limit (`tokenBudget: 0`) takes
the path described here. The terminal's default `tokenBudget` is `0`, so a turn
there takes this path unless the operator set a finite `limits.tokenBudget`.

## Telling the consumer

Before each sleep the decorator yields a chunk with `retry: { attempt,
maxRetries, delayMs, code, status?, serverDirected, restart? }`, which the
turn turns into a `provider_retry` session event (and `provider.retry` on the SSE
wire). `attempt` is the try that just failed, counted from 1.

A stream that fails after yielding only reasoning (no text, tool call, hosted
tool or citation yet) is retried like one that failed before its first chunk:
same backoff, same notice, and the notice carries `restart: true` so a host that
showed the thinking drops it. This needs no option. The turn keeps reasoning
blocks by index and clears them on a restart, so the answer carries the second
attempt's reasoning once, never both. The terminal shows reasoning only as a
live indicator, so nothing it printed needs taking back, including under
`namzu exec` and `--json`.

With `retryMidStream`, a stream that produced output and then failed is
restarted from the beginning and the notice carries `restart: true`. Whatever
that attempt produced is void: the turn drops its own copy and a host that
showed it must drop it too.

A provider chain treats such pieces (reasoning, or a call still being written) as nothing produced: when a member spends its retries with only those, the chain moves on to the next member and the `fallback` notice carries `restart: true`, which the turn handles like a restarting retry. The `provider_fallback` session event carries the same `restart: true`, so a host that draws the reply as it streams drops what the failed member showed. Its `fromModel` is the model the request asked for when the head of the chain was declared without one, so a host can say which model failed.

A tool call that is still being written when the connection drops is restarted
too, whatever `retryMidStream` says, as long as no text has been shown: nothing
runs before the response is settled, so the half-written call is dropped on the
`restart` notice and the same request is sent again. The model never sees the
fragment. A stream in which a call finished (`toolCallEnd`), a hosted tool ran
or a finish reason arrived is never restarted, because that work is real; the
turn keeps what finished. When the tries are spent and no call came through
whole, the failure pauses the turn (see below), and a call cut off by the
connection reaches the model only as "the connection dropped, send the same call
again", with no size named. The output-limit advice is unchanged.

## The terminal's policy

The terminal chooses its own numbers (`packages/cli/src/provider-retry.ts`),
for the same failures:

- ten retries (eleven tries in all);
- a wait that starts at half a second and doubles to thirty-two, with up to a
  quarter added on top (`jitter: 'proportional'`);
- a named `Retry-After` is a minimum, not the whole answer (`retryAfter: 'floor'`);
- a provider that asks for more than a minute is not waited for;
- from the interactive screen, a stream that dies after some text starts over
  (`retryMidStream`); `namzu exec`, `--json` and scheduled runs write to a pipe
  that cannot take text back, so they keep the old rule.

The OpenAI, Codex and DeepSeek drivers sit on a vendor SDK that retries twice by
itself and out of sight. The terminal builds them with `maxRetries: 0`, so a
failed request is counted and shown once.

The SDK's own defaults are unchanged; a host that wants the terminal's numbers
passes them in `query({ retry })`.

## What the person sees

The Working row carries one line while a retry is waited out: a red bullet, what
failed, and a dim `Retrying in 5s · attempt 2/10` that counts down. The first
two tries of a plain server fault say only "The request failed."; from the third
(or at once for no connection or a rate limit) the line names the provider and
the cause in plain words. Esc during the wait interrupts the turn as it does at
any other time. When the tries run out, or the provider asks for a wait longer
than a minute, the reply pauses ("Paused. … Press Enter to continue, or Esc to
stop."), and a new message closes the pause.

A pause that came from a connection that would not hold (no connection, a reset,
a server fault) does not wait for you: "Paused. Namzu could not reach OpenAI.
Namzu tries again on its own. Press Enter to try now, or Esc to stop." A server
fault reads the same ("Paused. OpenAI is having problems on its side. Namzu tries
again on its own. …"). The reply
continues from its checkpoint after 15 seconds, then 30 seconds, 1, 2 and 5
minutes, and every 5 minutes after that, until it goes through; the hint line
counts down, Enter tries at once and Esc stops it. A try that cannot start
(the paused turn is gone, or no provider is ready yet) is followed by the next
step of the same schedule, so the pause never sits without a timer. Sending a
message or starting another conversation ends the run of tries. A rejected key, a rate limit
and a tool waiting for a person do not mend themselves and wait for you. A
certificate that fails verification is named as that and is not retried.
