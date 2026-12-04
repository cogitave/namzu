<!-- okf
type: Reference
title: "@namzu/openrouter"
description: >-
  Implements the kernel's `LLMProvider` interface over OpenRouter, which
  fronts many vendors behind one key and one wire format.
tags: [readme, package, provider, openrouter]
status: stable
generated: { by: human:bahadirarda, at: 2026-08-17T00:00:00Z }
-->

<div align="center">

<h1>@namzu/openrouter</h1>

**The OpenRouter model driver for [Namzu](https://github.com/bahadirarda/namzu).**

[![npm](https://img.shields.io/npm/v/@namzu/openrouter.svg)](https://www.npmjs.com/package/@namzu/openrouter)
[![build](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml/badge.svg)](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-FSL--1.1--MIT-blue.svg)](https://github.com/bahadirarda/namzu/blob/main/LICENSE.md)

[Install](#install) · [Usage](#usage) · [Documentation](#documentation)

</div>

---

Implements the kernel's `LLMProvider` interface over OpenRouter, which
fronts many vendors behind one key and one wire format. Installed only if
you use it — the kernel has no preferred vendor and no driver is a
dependency of it.

## Install

```bash
pnpm add @namzu/sdk @namzu/openrouter
```

`@namzu/sdk` is a peer dependency. Install both.

## Usage

```ts
import { ProviderRegistry } from '@namzu/sdk'
import { registerOpenRouter } from '@namzu/openrouter'

registerOpenRouter() // once, at startup

const { provider } = ProviderRegistry.create({
  type: 'openrouter',
  apiKey: process.env.OPENROUTER_API_KEY ?? '',
  siteUrl: 'https://example.com', // optional
  siteName: 'Example',            // optional
})

for await (const chunk of provider.chatStream({
  model: 'anthropic/claude-opus-5',
  messages: [{ role: 'user', content: 'Hello' }],
})) {
  if (chunk.delta.content) process.stdout.write(chunk.delta.content)
}
```

`chatStream` is the only model entry point; a non-streaming call is that
stream collected. In practice the kernel's turn loop calls it and hands you
events.

## Reasoning

The driver carries the SDK's thinking controls and returns what the model thinks:

```ts
import { registerOpenRouter, OpenRouterProvider } from '@namzu/openrouter'

registerOpenRouter()
const provider = new OpenRouterProvider({ apiKey: 'sk-example' })

for await (const chunk of provider.chatStream({
  model: 'nvidia/nemotron-3.5-lightning:free',
  messages: [{ role: 'user', content: 'What is 17 times 3?' }],
  thinking: { type: 'enabled', budgetTokens: 4_096 },
})) {
  if (chunk.delta.reasoning?.text) process.stderr.write(chunk.delta.reasoning.text)
  if (chunk.delta.content) process.stdout.write(chunk.delta.content)
}
```

`thinking: { type: 'enabled', budgetTokens }` is sent as `reasoning: { enabled: true,
max_tokens }`, `adaptive` as `{ enabled: true }`, `disabled` as `{ enabled: false }`, and
`effort` as `{ effort }`. `effort: 'max'` and `'ultra'` are refused rather than sent — this
wire cannot carry those levels. Reasoning arrives on the kernel's reasoning channel with an
index per block and a `done` marker when output starts, and `usage.reasoningTokens` reports
the thinking share of the completion tokens OpenRouter already bills as output. OpenRouter
sends each fragment twice (a flat `reasoning` string and the indexed `reasoning_details`);
the driver emits it once.

The model's reasoning goes back to it with the message that produced it. OpenRouter's guide says
to send the assistant message with its `reasoning_details` unmodified, so the driver keeps the
entries as the wire sent them in the message's replay state (a `namzu-openrouter-reasoning`
envelope that names its route) and sends them on every assistant message of the conversation,
not only the current turn's: the upstream caches by prefix, and an earlier message sent without
the reasoning it carried before moves the prefix and bills the whole history again at the next
user message. A route that sends only the flat string gets `reasoning` back instead. State that
names another route or no longer matches the stored reasoning (a compaction rewrote it) is
ignored, so reasoning leaves the history only when the history is rewritten anyway.

## Cost and window

Every response states what the request was charged (`usage.cost`). The driver reports it as
`usage.reportedCostUsd`, and the kernel records it as the call's cost, ahead of any price table,
so a model with no price row still shows real money (and a cost limit works for it). A model's
context window comes from OpenRouter's model list (`context_length`) before the SDK's name table.
For the DeepSeek V4 and reasoner ids, `acceptsForcedToolChoiceFor` answers `false` while thinking
is on, so the kernel asks for a tool call in words instead of forcing one.

## Documentation

- [Namzu docs](https://github.com/bahadirarda/namzu/tree/main/docs)

## License

FSL-1.1-MIT, converting to MIT two years after each release.
