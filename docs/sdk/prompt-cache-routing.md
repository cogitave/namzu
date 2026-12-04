---
type: Reference
title: Prompt cache routing and prefix stability
description: How a conversation's requests name one cache, keep their opening bytes identical, and record where a cache break begins.
resource: packages/providers/openai/src/codex.ts
tags: [sdk, providers, cache, codex]
---

# Prompt cache routing and prefix stability

A provider reuses the start of a request it has already read, but only when the
next request begins with the same bytes and is sent to the same cache. Two
things decide that on the OpenAI subscription (Codex) route.

## One name for the conversation

`ChatCompletionParams.cacheKey` is a stable name for the conversation. The
query loop sets it to the session id on every request it makes for the turn,
including the closing summary. The Codex driver sends it as `prompt_cache_key`
in the body and as the `session_id` header. A caller that sets no key sends
neither, and a driver with no cache-routing field ignores it.

## What opens the request

`instructions` carries only the system messages that open the message list. The
query loop places a step's preamble (changing guidance, skills, turn notes) as a
system message after the history. It stays there, sent as a `developer` message
in `input`, so the opening bytes (instructions, tools, earlier history) are the
same from one request to the next and only the tail differs. Before this, every
system message was joined into `instructions`, so a preamble that changed each
step changed the first bytes of the request and no request shared a cache
prefix with the one before it.

## What one conversation keeps from request to request

Whatever the provider, the cache covers the longest unchanged start of a
request, and a request is read in the order tools, system prompt, messages. So
the loop keeps each part in a place that only grows:

- **Tools** keep their order. The tools offered from the start come first; a
  tool loaded with `search_tools` is added after them, in the order it was
  loaded, and stays there for the rest of the conversation. A load therefore
  extends the tool list and never reshuffles it. It still changes the tool
  list, and a provider reads tools before the system prompt and the messages,
  so the request that carries a new tool re-reads everything after the tools
  once; the request after it is cached again.
- **The system prompt** is one text for the whole conversation. A step's
  preamble (changing guidance, skills, turn notes) is not part of it; it follows
  the history, as described above.
- **Earlier messages** are never rewritten. What the loop learns about files
  and finished work, a changed project instruction file, a memory edit, a
  changed branch, a mode change, a question answer, a background-job exit and a
  slash command are all added after the history as it stands.
- **What is true for one request only** (the retrieved conversation evidence,
  the task list, a note that something is unavailable) is a runtime-context
  message placed after the whole history, and a caching driver ends its
  breakpoint before it. It is the one part of a request that cannot be reused
  by the next request, because the next request has more history ahead of it.

Three changes cannot keep the start and are expected: a switch to another model
(the provider keys its cache on the model), a compaction (the history is
rewritten on purpose; the tools and the system prompt up to the summary still
match), and a pause longer than the provider keeps its cache.

`runtime/query/__tests__/consecutive-requests-share-a-prefix.test.ts` runs five
turns of one conversation through the query loop, with a plain answer, tool
calls and a deferred tool loaded in the middle, and asserts that every request
repeats the tools and every message of the one before it, apart from that
request's own runtime-context notes at the end.

## If the backend refuses the new shape

Whether the subscription backend accepts a `developer`-role item in `input`, the
`session_id` header and `prompt_cache_key` is guarded by one resend. A request
that fails with HTTP 400 whose message names `developer` (or `input[n].role`),
`session_id` or `prompt_cache_key` is resent once without exactly the field the
message named, and that is remembered for the rest of the process. A refused
`developer` item is sent as a `user` item in the same place; the text is never
moved into `instructions`, because a changing step note there sits in front of
the whole input and no later request shares anything with the one before it
past the tools (the cached count then stays flat while the prompt grows). A 400
that names none of those (a bad image at `input[3].content`, a context error)
is not a refusal of the shape and changes nothing. No other error is retried.

`codex-conversation-prefix.test.ts` runs a whole tool turn through the loop and
this driver, once normally and once after a refused `developer` item, and holds
every request to the one before it.

## Where a cache break began

`token_usage_updated` carries an optional `requestPrefix`: hashes of the model,
the tools, the leading system text, each message after it, and the settings
that are not part of the start (effort, speed, tool choice), which of those
moved since the previous request of the conversation (`changed`) and the index
of the first earlier message not repeated in place (`firstChangedItem`). It
holds no content.

The hashes are taken from the request the loop hands to the driver, before the
driver builds the wire request. So an unchanged digest with a flat cached count
rules out only a change in that request; it says nothing about what the driver
then did to it. To cover that, a driver may report the shape it actually sent
(`TokenUsage.requestShape`): the subscription driver reports whether
`prompt_cache_key` and the `session_id` header were sent after any refusal, and
whether it is sending guidance as `user` items because the backend refused the
`developer` role. The digest records them as `cacheKey`, `sessionHeader` and
`developerRefused`, with `wire` in `changed` when one of the three moved.
`developerRefused` follows the driver's process-wide state: it is true on every
request made while the backend's refusal of the `developer` role is in force,
whether or not that request had guidance to send. A first developer item
appearing later in a healthy conversation is not a change. A `cacheKey` of
`false` is a cache key the backend refused and the driver dropped. A driver
that reports nothing leaves the three fields absent; they are never filled in
from what was asked for. With the shape recorded, an unchanged digest and flat
cached count also rule out a dropped field, and what remains is the provider's
own routing.

The digest compares each request with the one before it in the same process, so
the first request after a restart or a resume has no baseline: `changed` and
`firstChangedItem` are absent for it, and a low cached share there is not
traced by the digest.

The turn record already keeps the cached share of each call's prompt tokens
(`cachedTokens` on the usage and the `cache read tokens` span attribute); read
it to see whether a conversation is hitting its cache.
