---
type: Reference
title: Native structured output provider admission
description: Explicit driver support and route checks for native JSON Schema responses.
resource: packages/sdk/src/provider/capabilities.ts
tags: [sdk, providers, structured-output]
---

# Native structured output provider admission

`ProviderCapabilities.supportsNativeStructuredOutput` declares that a driver maps
`ChatCompletionParams.responseFormat` with `type: 'json_schema'` onto its native
request wire. Only an explicit `true` admits this request. Missing capabilities,
an omitted flag, and `false` all reject it before calling the provider.
The older capability resolver keeps its permissive defaults for existing flags;
ordinary requests and `json_object` requests retain their existing admission behavior.

The query streaming boundary checks the selected provider. `withProviderFallback`
also checks each actual member immediately before dispatch, preserving the schema
and the member's model. A supported primary failing over to an unsupported member
stops with `ProviderRequestError`, kind `bad_request`, code
`native_structured_output_unsupported`. An unsupported member is not silently
skipped. No network request is sent through that member.

The OpenAI API driver declares support because it sends `response_format`.
The Anthropic driver declares support because it maps JSON Schema onto
`output_config.format`; it rejects explicit `strict: false`.
The OpenAI subscription (Codex) driver maps schemas to Responses `text.format`.
OpenRouter, DeepSeek and the HTTP OpenAI dialect forward `response_format`.
The HTTP Anthropic dialect uses `output_config.format` and refuses schema-free
JSON mode or `strict: false`. These declarations describe wire mapping, not
model eligibility: a service/model that only accepts `json_object` can still
reject a JSON Schema request.
Zen exposes native schema mapping across chat, Responses, messages and Google.
Messages explicitly selects native output format instead of adapter tool fallback;
Google uses `generationConfig.responseJsonSchema` to preserve JSON Schema constraints
that the pinned adapter's OpenAPI conversion would drop. This driver-level declaration does not
guarantee that every model or compatible third-party endpoint accepts the schema;
provider model/schema errors still propagate normally.

Google maps JSON Schema to native `generationConfig.responseJsonSchema` on both
the API-key and Code Assist transports. The schema is not converted to a tool
call or simplified into an OpenAPI subset. Model and schema admission remain
Google's responsibility.

Custom providers and wrappers must preserve the capability declaration and map
the actual schema onto their request wire before opting in. Direct calls to a
custom provider's own `chatStream` implementation remain its responsibility;
the SDK admission guards apply at query and fallback dispatch boundaries.

## Anthropic retry ownership

`AnthropicConfig.maxRetries` defaults to `0`. The first throttle/network failure
reaches the host without vendor retries hiding its status or Retry-After metadata.
Set `maxRetries: 2` to restore the previous vendor default. Explicit counts must
be nonnegative integers. This is separate from schema correction attempts and
host retry policies; a transport quota response is not a schema validation failure.

The rate-limit diagnostic reports provider delay without assuming retries occurred.

## OpenAI, Codex and DeepSeek retry ownership

These three drivers sit on the OpenAI vendor SDK, which retries twice by itself
and out of sight. `OpenAIConfig.maxRetries`, `CodexConfig.maxRetries` and
`DeepSeekConfig.maxRetries` pass a count through; left unset the vendor default
(two) still applies. The terminal sets `0`, so the kernel's retry (counted,
announced, cancellable) is the only one. See [Provider retry](provider-retry.md).

## Hosted web search admission

`supportsHostedWebSearch: true` declares a native search wire implementation.
`LLMProvider.supportsHostedWebSearchFor(model, mode)` optionally refines the flag;
when present, it must accept the exact model and `live`/`cached` mode before
query dispatch. Absence preserves the driver-wide declaration. Retry and idle
watchdog wrappers bind the original receiver. Fallback wrappers evaluate each
member's actual configured model; they cannot advertise a head-only guarantee.
`QueryAgentConfig.webSearch` forwards the same setting into the query's turn.
See [Web search](../cli/web-search.md) for driver restrictions and replay behavior.

## Request rich-content budget

`turnConfig.maxRequestRichContentBytes` bounds the base64 of inline images and
documents on one model request. When it is not set, the budget is the one the
provider declares in `ProviderCapabilities.maxRequestRichContentBytes`, and when
the provider declares none, the 24 MiB kernel default. A set value always wins,
in either direction. A fallback chain is limited by its smallest member (a
member that declares nothing counts as 24 MiB), so a request built for a wide
head is never sent to a narrower fallback. `@namzu/anthropic` declares 100 MiB
for the vendor's own endpoint (the first-party limit is 128 MB) and nothing
behind another base URL; the other drivers declare nothing. The turn record keeps only the value a caller set; the provider's declaration is read where the budget is applied, so it follows the provider serving the turn and a resumed turn or nested agent never inherits it as an override.


## Google thinking levels

The driver publishes the following values through
`reasoningEffortLevelsFor(model)` and validates an explicit `effort` against
the selected model before sending the request.

| Model | Thinking levels |
|---|---|
| `gemini-3.1-pro-preview` | `low`, `medium`, `high` |
| `gemini-3.5-flash` | `minimal`, `low`, `medium`, `high` |
| `gemini-3.5-flash-lite` | `minimal`, `low`, `medium`, `high` |
| `gemini-3.6-flash` | `minimal`, `low`, `medium`, `high` |
| `gemini-3.7-flash` | `low`, `medium`, `high` |
| `gemini-3.8-flash` | `low`, `medium`, `high` |

[Thinking levels by model](https://ai.google.dev/gemini-api/docs/thinking?hl=es)
