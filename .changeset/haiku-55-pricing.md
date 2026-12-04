---
"@namzu/sdk": minor
"@namzu/anthropic": patch
---

Price Haiku 5.5 requests at the published rates for their prompt length, counting
cache reads and writes toward the 100,000-token threshold. Custom long-context
rate cards can now set `longContext.cacheWriteCostPer1M`. The driver includes
Haiku 5.5 in its offline model list.
