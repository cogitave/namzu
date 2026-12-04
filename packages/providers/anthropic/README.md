<!-- okf
type: Reference
title: "@namzu/anthropic"
description: >-
  The Anthropic model driver for the Namzu agent kernel. Implements
  LLMProvider over the vendor's official SDK with route-bound signed-thinking
  replay, so the kernel can resume native tool continuations safely.
tags: [readme, package, provider, anthropic]
status: stable
generated: { by: human:bahadirarda, at: 2026-08-20T00:00:00Z }
-->

<div align="center">

<h1>@namzu/anthropic</h1>

**The Anthropic model driver for [Namzu](https://github.com/bahadirarda/namzu).**

[![npm](https://img.shields.io/npm/v/@namzu/anthropic.svg)](https://www.npmjs.com/package/@namzu/anthropic)
[![build](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml/badge.svg)](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-FSL--1.1--MIT-blue.svg)](https://github.com/bahadirarda/namzu/blob/main/LICENSE.md)

[Install](#install) · [Usage](#usage) · [Documentation](#documentation)

</div>

---

Implements the kernel's `LLMProvider` interface over the official
`@anthropic-ai/sdk`, so nothing above the driver layer knows which vendor is
answering. Installed only if you use it — the kernel has no preferred vendor
and no driver is a dependency of it.

## Install

```bash
pnpm add @namzu/sdk @namzu/anthropic
```

`@namzu/sdk` is a peer dependency. Install both.

## Usage

```ts
import { ProviderRegistry, collectChatCompletion } from '@namzu/sdk'
import { registerAnthropic } from '@namzu/anthropic'

// Once, at startup. Module augmentation extends the config union, so the
// call below is fully type-narrowed on `type: 'anthropic'`.
registerAnthropic()

const { provider } = ProviderRegistry.create({
  type: 'anthropic',
  apiKey: process.env.ANTHROPIC_API_KEY,
  model: 'claude-sonnet-5-5',
})

const response = await collectChatCompletion(
  provider.chatStream({
    model: 'claude-sonnet-5-5',
    messages: [{ role: 'user', content: 'Hello' }],
  }),
)
```

`chatStream` is the only model entry point; a non-streaming call is that stream
collected. In practice the kernel's turn loop calls it and hands you events.

Signed thinking and encrypted redacted blocks are persisted with versioned
adapter state plus their exact provider/model/fallback route. The same
configured route replays them after restart or `/resume`; another model,
provider, or chain member receives portable assistant/tool history without
foreign native thinking metadata.

When message caching is enabled, its final breakpoint ends before any
[request-only step context](../../../docs/sdk/step-context.md), on the stable
conversation history. The changing context remains in the request, outside that
cache boundary. Requests without step context keep their ordinary message
breakpoint; provider cache hits are not guaranteed.

Set exactly one of `apiKey` or `authToken`. The kernel's credential vault can
hold the key instead, so it never reaches the driver's config as a plain
string.

## Model catalogue

`AnthropicProvider.listModelsStrict(signal?)` returns only rows supplied by the
account's Models API. An empty response remains empty; authentication, network
and unsupported-SDK failures reject rather than substituting bundled models.
Use this method when presenting current account availability. It is a side call,
not an inference request, and follows every API page with the same caller's
cancellation signal. It rejects catalogues exceeding 100 pages or 10,000 rows
instead of presenting a partial list.

The existing `listModels(signal?)` retains its offline-menu behavior: on failure
or an empty response it returns `OFFLINE_MODEL_CATALOGUE`. Those fallback rows
are known model definitions, not evidence of current credential or account
access. The CLI's desktop catalogue uses the strict method.

The offline menu offers current models only: `claude-sonnet-5-5`,
`claude-opus-4-8` and `claude-haiku-4-5`. A model the vendor has retired
(`claude-opus-4-1-20250805`) is not offered, and `claude-sonnet-4-5-20250929`,
announced for retirement on 2026-11-30, is no longer recommended; naming it still
works until the vendor stops serving it.

## Paused server tools

When a server tool such as hosted search stops a response with `pause_turn`,
`chatStream` sends the content received so far, unchanged, as the last assistant
message and continues, up to five times, as one turn: one finish, usage added
up. A turn still paused after that fails with a `server` provider error.

## Cache diagnostics

On the vendor's own host the driver sends `diagnostics: { previous_message_id }`
(`null` on a conversation's first request) and reads the response's
`cache_miss_reason` into `TokenUsage.cacheMiss`. It sends nothing to a
compatible or third-party endpoint.

## Usage fields

`TokenUsage` also carries `webSearchRequests` (from `server_tool_use`),
`serviceTier` and `inferenceGeo` when the response reports them.

## Documentation

- [Namzu docs](https://github.com/bahadirarda/namzu/tree/main/docs)

## License

FSL-1.1-MIT, converting to MIT two years after each release.

## Native JSON response format

Direct `chatStream` calls map `responseFormat: { type: 'json_schema', json_schema }`
to Anthropic's `output_config.format`, alongside any reasoning effort. Supply an
Anthropic-compatible JSON schema; the driver does not remove constraints.
`json_object` and `json_schema.strict: false` fail locally with a `bad_request`
provider error. The shared format name is not sent to this API.

This provider-level feature does not enable native mode in
`QueryParams.structuredOutput`; that still uses the SDK output tool. See
[structured output review and native transport](../../../docs/sdk/structured-output-review.md)
for the boundary and tested behavior.

## Thinking and effort

`thinking` on a request is an intent. The driver resolves it against the model
before it builds the request, because the vendor rejects a thinking mode the
model does not have instead of adjusting it:

- On a model with adaptive thinking only (Claude 4.7 and later), `enabled` is
  sent as `adaptive`, without its budget.
- On a model with manual thinking only (Claude 4.5 and earlier), `adaptive` is
  sent as `enabled`.
- On a model that cannot stop thinking, a `disabled` intent is left out and the
  model runs its default adaptive thinking. These are the Fable and Mythos
  families, Mythos Preview, and Opus from 5.5. On those models `effort` is the
  only thinking control.

`effort` must be a level the model accepts with the thinking that is actually
sent, or the request fails before it is sent. `provider.effortLevelsFor(model,
thinking)` returns those levels. `resolveThinkingCapability(model)` also says
whether thinking can be switched off at all (`canDisable`).

## Forced tool choice

`toolChoice: 'required'` and a named function force a tool call. The vendor
rejects both on Claude Opus 5.5, Claude Fable 5.1 and Claude Mythos 5.1, and on
any model when the request carries manual extended thinking
(`thinking: { type: 'enabled' }` as sent, after the resolution above). The
driver refuses such a request before sending it, with a `bad_request`
`ProviderRequestError` whose `providerCode` is `forced_tool_choice_unsupported`.
Use `toolChoice: 'auto'` and say in the prompt which tool to call, or
`responseFormat` for a fixed JSON shape. `'auto'` and `'none'` are accepted on
every model.

Ask before you force a step:

```ts
import { acceptsForcedToolChoice } from '@namzu/anthropic'

const toolChoice = acceptsForcedToolChoice('claude-opus-5-5') ? 'required' : 'auto'
```

Pass the thinking configuration you will send as the second argument; the
answer comes from the same resolution the request uses.

## Fast mode

`speed: 'fast'` (on `ChatCompletionParams`, or `turnConfig.speed` for a turn) asks
for the vendor's fast mode: faster replies at twice the standard rates, on the
full context window. The driver sends it as the top-level `speed: "fast"` field
and only to models the vendor documents it on; `'standard'` and an absent value
are the same request and send nothing.

| Model | Beta header |
| --- | --- |
| Claude Opus 5.5 and later Opus, Fable 5.2 and later Fable, Mythos 5.2 and later Mythos | none |
| Claude Opus 5 (research preview, needs account access) | `fast-mode-2026-02-01` |
| Claude Opus 4.8 (research preview, until 2026-11-30) | `fast-mode-2026-02-01` |

Any other model, and Opus 4.8 from 2026-11-30, is refused before sending with a
`bad_request` `ProviderRequestError` whose `providerCode` is
`fast_mode_unsupported`; the Opus 4.8 message names `claude-opus-5-5`. A
driver that is not on the vendor's own host (`compatibleEndpoint: true`, or a
`baseURL` other than `api.anthropic.com`, such as a gateway, Microsoft Foundry
or Bedrock) is refused too: those platforms do not take `speed`, or sell fast
variants as separate model ids. `speed` is a per-turn setting, so a turn that
switches models mid-way (or falls back to another model) and lands on one
without fast mode fails with the same error; it is not dropped quietly.
`speed: 'ultrafast'` is not an Anthropic mode and is refused the same way, so it
can never be sent as standard speed.
The refusal is local because the vendor either errors or, on Opus 4.6, quietly
serves standard speed while the caller believes otherwise. The removal date is
read from `AnthropicConfig.clock` (default `Date.now`). The beta header is
added to the headers the client already sends, never in place of them.

`usage.speed` on the response reaches `TokenUsage.speed`, and the SDK prices a
`'fast'` call at the catalogue's `fastMultiplier` (2 on the five models above).
A model with no multiplier reports a fast call as unpriced, not as standard.
Fast mode has its own rate limit, and its prompt cache is separate from standard
speed: dropping `speed` after a 429 is a cache miss.

```ts
import { supportsFastMode } from '@namzu/anthropic'

const speed = supportsFastMode('claude-opus-5-5') ? 'fast' : undefined
```

Source: https://platform.claude.com/docs/en/build-with-claude/fast-mode

## Request size

The driver declares `ProviderCapabilities.maxRequestRichContentBytes` of 100 MiB
of base64 for the vendor's own endpoint: the first-party Messages limit is
128 MB, and the rest is headroom for the JSON envelope, text and tool schemas
(https://platform.claude.com/docs/en/api/overview). Behind any other `baseURL`
or with `compatibleEndpoint: true` it declares nothing and the SDK default of
24 MiB applies, because a gateway or partner platform has its own limit
(Amazon Bedrock 20 MB, Google-managed 30 MB). `turnConfig.maxRequestRichContentBytes`
overrides it. The vendor's per-image limit (10 MB of base64) is separate and
unchanged.
