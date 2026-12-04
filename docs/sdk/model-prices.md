---
type: Reference
title: Model prices, and what an absent one means
description: Optional per-million rates on ModelInfo, why a driver omits a rate it never learned instead of writing zero, and how a reader should render absence.
resource: packages/sdk/src/types/provider/model.ts
tags: [sdk, providers, pricing, cli]
---

# Model prices, and what an absent one means

`ModelInfo.inputPrice` and `ModelInfo.outputPrice` are USD per million tokens,
and both are **optional**. An absent field means the driver does not know the
rate. A rate of `0` means the model is free. Those are different answers and a
consumer must keep them apart.

## Why zero was not good enough

A price of zero is not "I do not know". It is a billing fact — it says the model
costs nothing — and it reaches a consumer as a quote. A total sums it, a menu
prints `(free)`, and an operator believes both. Six drivers wrote `0` wherever
the vendor listing carried no rate, because the type required a number and there
was nothing else to write. On four of them that made every paid model on the
model menu look free.

This is the defect `9d6c482c` removed from `contextWindow`, in the field where a
wrong value is money rather than a compaction pass. The distinction was already
the house rule one level down: `resolveModelPricing` returns `undefined` for a
rate nobody has, and `{ inputCostPer1M: 0, outputCostPer1M: 0 }` for a driver
that genuinely bills nothing. Its own documentation says a caller that flattens
the two reproduces the defect the pricing module exists to remove. `ModelInfo`
carried the flattened version to every consumer that never reached that module.

## What each driver does

A driver that knows a rate writes it. A driver that does not, omits the field.

| Driver | Rates it publishes |
| --- | --- |
| `anthropic` | The bundled offline catalogue carries its published prices. The live `models.list` listing carries none, so it omits them. The offline entry for `claude-haiku-5-5` displays standard input and output prices. The SDK uses the long-context rates for the entire request above 100,000 prompt tokens, counting cache reads and writes toward the threshold. Both tiers include the published five-minute cache-write rate. |
| `openai`, `codex` | The vendor's listing endpoint publishes no rates; both are omitted. The SDK's table prices the `gpt-6*` ids with a length tier: `ModelPricing.longContext` is the rate card the vendor applies to the whole of a request whose prompt is longer than 272,000 tokens (cached tokens included in the count). |
| `deepseek` | Omitted. |
| `google` | A two-row table prices `gemini-2.5-flash` and `gemini-2.5-pro`. Every other model the API returns is unpriced. |
| `openrouter` | The vendor's own `pricing` block. A model priced `"0"` is free and still reports `0`; a model with no pricing block is unpriced. |
| `bedrock` | A reviewed offline catalogue with real per-model list prices. |
| `ollama`, `lmstudio` | `0` for every model, always. A local server bills per token never. |
| `zen` | The pinned catalogue, whose generator refuses any model the source neither prices nor names free. |
| `http` | Lists nothing. |

`ollama` and `lmstudio` are the case the whole distinction protects: their `0`
is the one answer known for every model that could ever appear, and
`packages/sdk/src/pricing/rates.source.json` records the same claim as
`unmetered: true`. Such a driver "is priced at zero, which is KNOWN-free and
therefore distinct from unknown".

## Fast mode

A call served in fast mode costs a published multiple of every rate on its
card. `ModelPricing.fastMultiplier` carries it (`fastMultiplier` in
`rates.source.json`; 2 on `claude-opus-5-5`, `claude-fable-5-2`,
`claude-mythos-5-2`, `claude-opus-5` and `claude-opus-4-8`; on the OpenAI side 2
on `gpt-5.4`, `gpt-5.4-mini`, `gpt-5.6-sol`, `gpt-5.6-terra` and `gpt-5.6-luna`,
and 2.5 on `gpt-5.5`, which lists fast at $12.50 in and $75 out and standard at
$5 in and $30 out) and applies to input, output and cache tokens alike. A driver reports the
speed that served the call as `TokenUsage.speed`; OpenAI reports its fast tier
there and never as `serviceTier: 'priority'`. A fast call on a card with no
multiplier is counted as unpriced, never charged at the standard rate, so
`costLimitUsd` refuses rather than under-counts. The `gpt-6` models carry the vendor's 2x, applied to
the tier the request falls in. `'ultrafast'` has no published per-token
price and is always unpriced, and the multiplier does not apply to it. See
[Fast mode on OpenAI models](fast-mode.md).

## Hosted web searches and service tiers

A hosted web search is billed per request, on top of tokens.
`ModelPricing.webSearchCostPer1000` carries the price (`webSearchPer1000` on a
vendor in `rates.source.json`, copied onto each of its rows; $10 for Anthropic) and
`TokenUsage.webSearchRequests` carries the count, which is summed across calls. Fast
mode does not multiply it. A card without the field leaves searches out of the total,
as before.

A driver also reports `TokenUsage.serviceTier` and `TokenUsage.inferenceGeo` when the
provider says them. Only the `standard` tier (or none reported) is priced from the
card: the vendor publishes no per-token price for `priority`, `batch`, `flex` or
`scale`, so tokens served on any of them are counted as unpriced instead of at the
standard rate.

## How a reader should render it

Three answers, three renderings, and the third is the one that used to be
missing:

- rates published — print them;
- a known zero — `Free`;
- nothing published — `unknown`.

A reader that prints `$0.00` for the third has turned an absence into a quote,
which is the same mistake as the one the drivers were making, moved one layer
up. The CLI's model picker marks a row `(free)` only when both rates are present
and both are `0`, and says nothing otherwise; the catalogue block under
`agent_models` prints `Price unknown` for absence.

For cost estimation, nothing on this path is used. `resolveModelPricing` reads
the versioned rate card in `packages/sdk/src/pricing/`, not a driver's listing,
so a turn's cost is unaffected by what a menu displays.

## A cost the provider reports

`TokenUsage.reportedCostUsd` is what a provider says one call was charged, in
US dollars. The OpenRouter driver reads it from `usage.cost` on every response (the vendor returns it unasked; the older
`usage: { include: true }` request flag is documented as a no-op, so it is not
sent) and declares `ProviderCapabilities.reportsRequestCost`. When a call carries it, the turn's `costInfo.totalCost` grows by that
figure and the call's tokens are not priced again. It wins over a rate card
because it is the bill: it includes the route that served the call, the cache
discount and any tier, none of which a list price knows. A call that reports
nothing is priced from the card as before, and a model with neither stays
`unpricedTokens`. A reported `0` is a real zero (a free model); a missing,
`null` or negative `cost` is "not reported". A request made on the caller's own
upstream key (bring-your-own-key) is billed twice, so the driver adds the
upstream charge the response states to OpenRouter's share.

The OpenRouter driver counts cache writes from
`prompt_tokens_details.cache_write_tokens` (documented for models with explicit
caching) when `cache_creation_input_tokens` is absent; when both are present the
older field wins, and `promptTokens` is the same either way.

The figure lives in the turn's `costInfo`; the usage totals written to the
session log stay token counts. A cost limit (`turnConfig.costLimitUsd`) is
accepted for a model no rate card names when the provider declares
`reportsRequestCost`, and is enforced against the reported total; a call that
then reports nothing is unpriced and stops the turn as `cost_unmeasurable`.

## Whole prompt size

`TokenUsage.promptTokens` is what the driver counts as input, and drivers
disagree: some include cached tokens, Anthropic and Bedrock (and the HTTP
driver's Anthropic dialect) report only what follows the last cache breakpoint. `TokenUsage.fullPromptTokens` is the whole
prompt of one call, cache reads and writes included, set by a driver that keeps
cache apart; `promptSizeOf(usage)` returns it, or `promptTokens` when it is
absent. It is a per-call fact, never summed. The context size the compaction
trigger and the context meter read, and the input-token attribute on each
model call's span (streamed or not), use it; the turn's root span and the
budget log line keep the cumulative `promptTokens`, a sum of calls that
`fullPromptTokens` is deliberately not part of; cost still reads `promptTokens`, `cachedTokens` and `cacheWriteTokens`
separately through the rate card's `promptIncludesCacheReads`.

An advisor's consultation follows the same order: the reported charge first, then
the advisor's own pricing, then the catalogue, so an advisor on a model with no
price row shows the real charge instead of unpriced tokens.
