---
'@namzu/cli': patch
---

The `usage` event of `exec --json` reports `inputTokens` as the whole prompt on every provider: fresh input plus cache reads and cache writes. On Anthropic and Bedrock it was only the uncached remainder before, so a script that added `cacheReadTokens` and `cacheWriteTokens` to `inputTokens` must stop adding them, as they are now parts of it. `docs/cli/exec-json.md` says so.
