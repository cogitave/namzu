---
'@namzu/anthropic': minor
'@namzu/bedrock': minor
'@namzu/openai': minor
'@namzu/http': minor
---

The Anthropic and Bedrock drivers and the HTTP driver’s Anthropic dialect include cache reads and writes in prompt and total tokens. Cache counts remain available separately. Token totals and `--token-budget` on these routes are therefore larger than before and comparable with the Codex subscription's; a budget set against the old totals trips sooner, so raise it to keep the old headroom. Closes #1367. Anthropic and OpenAI usage identifies subscription or API-key billing when the request route is known.
