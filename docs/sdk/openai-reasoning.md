---
type: Reference
title: OpenAI reasoning effort
description: Model-catalogue reasoning menus and defaults for ChatGPT subscription sessions and API transport differences.
resource: packages/providers/openai/src/codex.ts
tags: [sdk, providers, openai, reasoning]
status: stable
---

# OpenAI reasoning effort

## Empty assistant history on the API wire

The API-key Chat Completions driver omits assistant entries that have neither
content nor tool calls after wire conversion. Interrupted replies or
reasoning-only turns from another provider can otherwise become invalid empty
assistant messages. This is outbound normalization, not a rewrite of the stored
conversation: original reasoning remains in history, tool-only assistant turns
and their results are preserved, and no placeholder answer or foreign private
reasoning is inserted into the request. It applies to both streaming and
non-streaming Chat Completions requests; the subscription Responses driver
retains its separate native replay rules below.

`CodexProvider.listModels(signal?)` reads the account's actual subscription model
catalogue and publishes each model's `reasoningEffortLevels` and
`reasoningEffortDefault` in its `ModelInfo`. There is no subscription model-name
allowlist. New identifiers receive menus when their catalogue rows contain valid
metadata; they do not need a driver release merely because their names are new.

The driver validates `supported_reasoning_levels[].effort` against the SDK's
reasoning vocabulary. Missing, malformed, duplicated or unknown levels leave the
exact menu undefined; filtering unknown values would misrepresent the published
menu. An explicit empty array remains a known empty menu. A
`default_reasoning_level` is exposed only when it belongs to the validated menu.
Hidden catalogue entries are not offered.

Each successful catalogue refresh replaces the provider instance's cached
metadata, including clearing profiles that disappeared or became invalid.
`reasoningEffortLevelsFor(model)` and `reasoningEffortDefaultFor(model)` read that
same snapshot, and request admission checks selected levels against it. A failed
or cancelled refresh retains the last successful snapshot. Before discovery,
capability methods return undefined, even for familiar names; hosts should await
`listModels()` before building menus. `probeCredential()` also loads the catalogue.
There is no hidden discovery request on every model turn.

A selected level passes through unchanged in subscription Responses requests as
`reasoning.effort`. Known menus reject unsupported levels before transport.
When exact metadata is unavailable, an explicit effort retains the driver's
existing pass-through behavior and the backend validates it; absence of metadata
is not a claim of support. Omitting effort leaves the backend's default in force.
The provider does not translate a mode name or option into `ultra`.

The API-key provider has a separate transport and metadata source. Its public
`/models` catalogue does not advertise subscription reasoning profiles, so its
existing model-specific capability declarations remain applicable. For example,
the [official Astra model page](https://developers.openai.com/api/docs/models/gpt-6-astra),
checked on 2026-09-08, lists `low`, `medium`, `high`, `xhigh`, and `max`. A
subscription catalogue can expose a different set; subscription `ultra` does not
prove API `ultra` support. The API driver rejects Astra `none`, `minimal`, and
`ultra`; callers previously relying on unknown-model pass-through must select a
published level or omit effort.

The CLI's session effort menu intersects all usable fallback members after
capability discovery. Any member without an exact menu still makes session
selection unavailable. Neither discovery nor intersection invents a menu for an
unknown fallback or grants account access to a model.

This metadata does not add transport features. The API-key provider still uses
Chat Completions; Astra tool calling requires Responses according to the
[official model guidance](https://developers.openai.com/api/docs/guides/latest-model).
The subscription provider already uses Responses.

Request-capture tests use previously unknown model names to verify catalogue
projection, refresh, malformed metadata, rejection before transport and exact
outbound effort fields without live model requests. They establish driver
behavior, not account access or the backend's execution strategy for a level.

## Output ceiling, sampling and the Responses route

These rules were measured against OpenAI's live API and apply on OpenAI's own host
only (no `baseURL`, or `api.openai.com`). A custom base URL is an OpenAI-compatible
endpoint that may only know `max_tokens`: it keeps `max_tokens`, the classic sampling
fields and Chat Completions whatever the model id says.

- **Output ceiling.** Chat Completions takes `max_completion_tokens` for every chat
  model (`gpt-4o` and `gpt-4.1` included), and `gpt-5`, `gpt-5.x`, `gpt-6*` and the
  o-series reject `max_tokens`, so the driver always sends `max_completion_tokens`.
- **Sampling.** `temperature`, `top_p`, `frequency_penalty` and `presence_penalty` are
  sent only where the model accepts them, and only when the caller set them; elsewhere
  they are dropped with no error. Measured: `gpt-3.5`, `gpt-4*` and `chatgpt-4*` accept
  them; `gpt-5.1` to `gpt-5.4` (`-mini` and `-nano` included) accept them while reasoning
  is off, which is their default, and refuse them once an effort other than `none` is
  sent; `gpt-5`, `gpt-5.5`, `gpt-5.6*`, `gpt-6*` and the o-series refuse them always.
- **Reasoning effort.** Sent where the model takes it. `gpt-4o`, `gpt-4.1`, `chatgpt-4*`
  and the other `gpt-3.5`/`gpt-4` ids refuse `reasoning_effort`, so it is left off for them.
- **Responses route.** Some models cannot take function tools on Chat Completions: the
  API answers `Function tools with reasoning_effort are not supported for <model>` for
  every `gpt-5.6-*` and `gpt-6*` id (even with no effort sent), and for `gpt-5.4-mini`
  and `gpt-5.5` when tools and an effort are both sent; `*-pro` and `gpt-live-*` ids are
  not served on Chat Completions at all. The driver sends those requests to `/v1/responses` with the
  same API key. The choice is a rule (`openAIModelNeedsResponses`): the `gpt-5.6*`,
  `gpt-6*`, `gpt-live-*` and `*-pro` families always; `gpt-5.4-mini` and `gpt-5.5` when the request
  has tools and an effort; and any other model after Chat Completions answered it with
  that 400, or with a 404 saying the model is only supported in `v1/responses` (or is
  "not a chat model"), which is remembered for the life of the process and the request is resent
  once through Responses.
- **How the Responses route is built.** It is the subscription driver's request
  building, streaming, tool-call, reasoning-item and usage handling, pointed at
  `https://api.openai.com/v1` with a plain bearer and no account routing. It sends
  `max_output_tokens` for the caller's ceiling, no sampling fields, and `reasoning`
  with the effort. Effort levels are still checked before transport.
  The driver sends named `toolChoice` values as `{ type: 'function', name }`
  and passes string choices through. A nonempty `stop` list raises a
  `bad_request` provider error before the Responses request is sent. Omit
  `stop` for that route. The Chat Completions route forwards `stop`.
  The earlier up-front refusal of `gpt-5.6` with tools and an effort is gone.

## Compatible API catalogues and reasoning

The API-key Chat Completions driver also reads optional compatible-endpoint
declarations from `/models`. A field is read only where its meaning is stated;
anything else stays unknown, which a consumer treats as "ask the SDK's table" or
"do not show", never as zero.

| `ModelInfo` field | Read from, first that is present and valid |
| --- | --- |
| `contextWindow` | `context_window_tokens`, `context_window`, `context_length`, `max_model_len` (positive safe integers) |
| `maxOutputTokens` | `maximum_output_tokens`, `max_output_tokens`, `max_completion_tokens`, `top_provider.max_completion_tokens` |
| `inputModalities` | `capabilities.vision` (true: text and image, false: text), else `input_modalities`, `architecture.input_modalities`, or `modalities` on a chat model (`task` absent or `chat`); only `text`, `image` and `document` are kept |
| `supportsToolUse` | `false` only when `capabilities.tools` is `false`; otherwise true as before |
| `inputPrice`, `outputPrice` | `pricing.prompt`, `pricing.completion`, dollars per token (a number or numeric string) as dollars per million; not read when `pricing.currency` is anything but USD |
| `reasoningEffortLevels` | a valid, duplicate-free `supported_reasoning_efforts`; else `capabilities.reasoning_effort_values` together with the names in `capabilities.reasoning_effort_aliases` (the endpoint accepts them); `capabilities.reasoning_effort: false` is an empty menu; a menu listed as `null` is unknown |
| `reasoningEffortDefault` | `reasoning_effort`, kept only when it belongs to the menu |

A default output length (`default_max_output_tokens`) is not a limit, and a price
in a gateway's own credits is not a dollar price, so neither is read. The CLI
uses these model rows when discovering an unfamiliar model's effort menu, without
a model-name allowlist.

For a base URL that is not OpenAI's own API (from `baseURL` or `OPENAI_BASE_URL`),
the driver also implements `resolveContextWindow`: the window the endpoint declares
for the model decides where compaction triggers, ahead of the SDK's model-name
table, which cannot know what a gateway serves under a familiar name. A window set
in config still outranks it. The listing is requested once per driver and a
fulfilled one is kept; a failure is remembered for five minutes and a listing that
takes more than three seconds is cut short, so a model the listing does not carry,
or an endpoint without a usable listing, leaves the table to answer at the cost of
one request. OpenAI's own API declares no window, so it is not asked.

Streaming string fields `delta.reasoning_content` and `delta.reasoning` are
preserved as thinking deltas (`reasoning_content` takes precedence). This keeps
reasoning-only output cutoffs observable to the runtime. Object-valued or
encrypted reasoning fields are not treated as displayable text. These optional
fields do not change the driver's outbound history normalization described above.

## Effort none on a compatible endpoint

A call that asks for `effort: 'none'`, or whose thinking is disabled, means no reasoning at all. `reasoning_effort` alone is ignored by many compatible endpoints, which have a switch of their own, so `OpenAIConfig.thinkingOffFields` names it: an object of request fields, or a function of the model id that returns them (or `undefined` for a model with none). They are added to the request only on such a call. Reasoning that still arrives on one is dropped from the stream, so a request for no thinking never shows or bills it as thought.

The CLI sets the fields for the endpoints it knows (a `thinking` object for DeepSeek models, `enable_thinking` for Qwen and DashScope) and none for OpenAI's own API or an unknown host, where `reasoning_effort: none` goes out alone as before.

## Hosted web search

The Codex subscription driver also supports opt-in `webSearch: { mode: 'live' }`
or `webSearch: { mode: 'cached' }` on completion parameters and run configuration.
See [Web search](../cli/web-search.md) for capability checks, activity events,
source retention, fallback behavior, and current driver limitations.

## Native conversation continuity

The subscription driver retains finalized Responses output, including encrypted
reasoning, messages, function calls and hosted-tool items, in the assistant
message's opaque `source.replayState`. The runtime persists this state with the
message. It is replayed only when the provider/model/fallback route, visible
content and tool calls still match the original response. Editing or compacting
that message can make the state ineligible; switching models does not send the
previous model's native items to the new model.

The subscription stream can deliver completed items through
`response.output_item.done` while leaving `response.completed.output` empty.
The driver therefore collects finalized items by output index and uses them when
the terminal snapshot is empty or absent. A populated terminal snapshot is used
as supplied, without appending duplicates. The same resolved output determines
the native replay record, tool-call finish reason and hosted citation links.
Only `response.completed` commits replay state; unfinished added items, a
disconnected stream, cancellation and failed/incomplete responses do not create
a completed replay record.

This follows the distinction between finalized items and response completion in
the [official Responses event reference](https://developers.openai.com/api/reference/resources/responses/streaming-events).
The empty terminal snapshot was observed directly on the subscription endpoint;
it is not assumed to be the behavior of every OpenAI-compatible service.
Previously discarded native items cannot be reconstructed from old plain-text
history. This correction preserves newly received items and does not promise
perfect recall or answer accuracy.
