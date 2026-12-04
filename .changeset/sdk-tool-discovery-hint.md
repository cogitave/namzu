---
'@namzu/sdk': minor
---

A tool definition (and `defineTool`) takes an optional `discoveryHint`: one line of at most 100 characters that says what a deferred tool is for and when to use it. The deferred-tool catalogue and the near-miss list of `search_tools` show it in place of the first sentence of the description, so a line is no longer cut before the part that says when to use the tool; a tool without one behaves as before. Tools loaded through `search_tools` are now sent after the tools loaded from the start, in the order they were loaded, so a load extends the tools array of the previous request instead of reshaping it (the request that carries the new tool still re-reads the system prompt and messages once; the tools it had keep their place). Nothing a caller does has to change.
