---
type: Guide
title: Model lists show chat models only
description: Which models a provider's picker offers, the rule each driver uses to leave out speech, image, embedding and other models that cannot hold a conversation, and how to still use one by id.
resource: packages/providers/openai/src/listed-chat-models.ts
tags: [sdk, provider, models, picker]
status: stable
---

# Model lists show chat models only

A provider's list answers every model the account can see, including models
that cannot hold a conversation: speech in and out, realtime sessions, image
generators, embeddings, moderation. A picker that offers them lets a person
choose a model whose first message fails. Each driver's `listModels()`
therefore leaves those out. The OpenAI rule is on the id; it does not check tool support. The
terminal picker, the Desktop model popup, the model search tool and the host's
provider listing all read that one list, so they show the same models.

The rule uses the provider's own metadata where the listing carries it, and an
explicit id rule where it does not.

| Provider | Rule | Hidden |
|---|---|---|
| OpenAI (api.openai.com) | The id is in a chat family (`gpt-*`, `o1`, `o3`, `o4*`, `chatgpt-*`, `chat-latest`) and names none of audio, realtime, `gpt-live`, transcribe, diarize, whisper, tts, image, sora, dall-e, embed, moderation, `search-api`, `search-preview`, computer-use, instruct, babbage or davinci. The listing has no capability field. `-pro` and `-codex` ids stay: the driver sends them through the Responses endpoint. `gpt-live-*` is hidden because it is a voice model that serves only the Live endpoint (source: its model page, developers.openai.com/api/docs/models/gpt-live-1.1). | `gpt-audio*`, `gpt-realtime*`, `gpt-live-*`, `*-transcribe*`, `gpt-transcribe`, `*-tts*`, `tts-1*`, `whisper-1`, `gpt-image-*`, `text-embedding-*`, `omni-moderation-*`, `gpt-5-search-api*` |

Other drivers need no rule here: Anthropic and DeepSeek list chat models only, LM
Studio lists loaded language models, Zen lists only models whose wire is a chat
wire, Bedrock's list is fixed, and an OpenAI-compatible host (a custom base URL)
is shown as the host sent it, because its ids are its own.

An empty LM Studio list means no language models are loaded. If the server is
unreachable, `listModels()` throws a `ProviderRequestError` with kind
`network`, and `healthCheck()` returns `false`.

## Using a hidden model

The filter shapes the list and nothing else. A model typed by id (`--model`,
`/model <id>`, a config file, a sub-agent's `model`) is never refused by it.
The subscription route lists only what that backend offers and is not
filtered.

## Where it lives

Each driver keeps its rule in a module of its own under `src/` (`listed-chat-models.ts` for OpenAI) and calls it once, where the
list is produced. The tests are `src/__tests__/chat-models-only.test.ts` in each
driver; the OpenAI one holds the 100 ids OpenAI returned on 2026-12-04 and the
exact set it keeps.
