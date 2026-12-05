<!-- okf
type: Reference
title: "@namzu/openai"
description: >-
  Implements the kernel's `LLMProvider` interface for OpenAI API keys and
  account-routed ChatGPT subscription sessions.
tags: [readme, package, provider, openai]
status: stable
generated: { by: human:bahadirarda, at: 2026-08-31T00:00:00Z }
-->

<div align="center">

<h1>@namzu/openai</h1>

**OpenAI API-key and ChatGPT subscription drivers for [Namzu](https://github.com/bahadirarda/namzu).**

[![npm](https://img.shields.io/npm/v/@namzu/openai.svg)](https://www.npmjs.com/package/@namzu/openai)
[![build](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml/badge.svg)](https://github.com/bahadirarda/namzu/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-FSL--1.1--MIT-blue.svg)](https://github.com/bahadirarda/namzu/blob/main/LICENSE.md)

[Install](#install) · [Usage](#usage) · [Documentation](#documentation)

</div>

---

Implements the kernel's `LLMProvider` interface over the official OpenAI SDK.
The package has two explicit transports: `OpenAIProvider` speaks Chat
Completions and Responses with an API key, while `CodexProvider` speaks the account-routed
Responses backend with a ChatGPT subscription session. Installed only if you
use either one — the kernel has no preferred vendor and no driver is a
dependency of it.

On the API-key Responses route, named `toolChoice` values use the Responses
request format. Nonempty `stop` lists raise a `bad_request` error before
sending the Responses request. Omit `stop` for models on that route.

## Install

```bash
pnpm add @namzu/sdk @namzu/openai
```

`@namzu/sdk` is a peer dependency. Install both.

## Usage

### OpenAI API key

```ts
import { ProviderRegistry } from '@namzu/sdk'
import { registerOpenAI } from '@namzu/openai'

// Once, at startup.
registerOpenAI()

const { provider } = ProviderRegistry.create({
  type: 'openai',
  apiKey: process.env.OPENAI_API_KEY!,
  model: 'gpt-4o-mini', // default; overridable per call
})

for await (const chunk of provider.chatStream({
  model: 'gpt-4o-mini',
  messages: [{ role: 'user', content: 'Hello' }],
})) {
  if (chunk.delta.content) process.stdout.write(chunk.delta.content)
}
```

`chatStream` is the only model entry point; a non-streaming call is that
stream collected. In practice the kernel's turn loop calls it and hands you
events.

### ChatGPT subscription

```ts
import { ProviderRegistry } from '@namzu/sdk'
import { registerCodex } from '@namzu/openai'

declare const accessToken: string
declare const accountId: string

registerCodex()

const { provider } = ProviderRegistry.create({
  type: 'codex',
  accessToken,
  accountId,
  model: 'gpt-5.6-luna',
})
```

`accessToken` and `accountId` must come from a user-authorized ChatGPT session.
The driver does not discover, refresh or persist credentials; that ownership
belongs to the host. Namzu CLI can reuse a usable device session owned by the
Codex CLI, without copying it into Namzu's credential store, or create a
separate Namzu-owned device login when no external session is available.

The subscription transport maps PNG, JPEG, WebP and GIF inputs and image tool
results to Responses `input_image` parts, preserving their order with text.
Documents and unresolved stored references are refused before transport. The
API-key Chat Completions transport accepts user images and documents but its
tool-result wire remains text-only; the SDK capability warning makes that
degradation visible before the affected request.

## Fast mode

`speed: 'fast'` on `ChatCompletionParams` (or `turnConfig.speed`) asks for the
vendor's faster tier at a higher price; `'standard'` and an absent value send
nothing. The API-key driver sends `service_tier: "priority"` to the models in
`OPENAI_FAST_TABLE` (at 2 times the standard rate, 2.5 on `gpt-5.5`). The
subscription driver sends the same value, plus a routing header, only to models
whose account listing offers a fast tier (`ModelInfo.speedTiers`,
`speedTiersFor(model)`), and `speed: 'ultrafast'` the same way where the listing
offers it. Ultrafast is refused on an API key.

Anything else is refused before a request with a `bad_request`
`ProviderRequestError` whose `providerCode` is `fast_mode_unsupported`: an
unlisted model, a base URL that is not `api.openai.com`, a tier the account does
not list, or a listing that has not loaded yet. The tier that served each call is
read back into `TokenUsage.speed` (`priority` and `fast` are `'fast'`; `default`
and `auto` are standard; a missing echo is the tier asked for), and the SDK
prices a fast call at the catalogue's `fastMultiplier`; ultrafast has no
per-token price and counts as unpriced.

```ts
import { resolveFastModeVerdict } from '@namzu/openai'

const verdict = resolveFastModeVerdict({
  route: 'api',
  model: 'gpt-5.5',
  tier: 'fast',
  firstPartyEndpoint: true,
})
const speed = verdict.ok ? 'fast' : undefined
```

See [Fast mode on OpenAI models](https://github.com/bahadirarda/namzu/blob/main/docs/sdk/fast-mode.md).

## Documentation

- [Namzu docs](https://github.com/bahadirarda/namzu/tree/main/docs)

## License

FSL-1.1-MIT, converting to MIT two years after each release.
