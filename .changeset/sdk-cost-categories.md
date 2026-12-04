---
'@namzu/sdk': minor
---

Pricing adds one-hour cache-write rates, including on long-context tiers. Haiku 5.5 uses the cache-write rate for each lifetime and prompt length, and its US-only inference carries the 1.1x surcharge. Long GPT 5.4, GPT 5.5 and GPT 5.6 requests (above 272,000 prompt tokens) use their long-context rates, so a long prompt on those models now reports a higher price than before. Fast long-context calls on GPT 5.4 and GPT 5.5, and fast calls on Opus 4.8, now report an unknown price where a standard price was shown before; a dollar limit refuses those calls rather than under-counting. The US-only surcharge applies to first-party API calls only.

Subscription tokens are recorded separately from API charges. A turn's dollar limit counts its descendants' spend, so a delegating run that used to stay under `costLimitUsd` can now stop earlier. Token budgets count cache reads and writes in a prompt: a budget tuned against the old totals on Anthropic trips sooner, and raising it restores the old headroom.
