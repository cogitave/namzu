---
'@namzu/sdk': major
---

An MCP server whose connection drops is retried until a ten-minute window runs out, instead of six attempts that were over in about half a minute.

`MCPReconnectSupervisor` stopped after `maxAttempts` (6) attempts with the delay capped at `maxDelayMs` (30s), which is roughly 31 seconds of trying. A VPN drop, a laptop that slept, or a server restarting for a minute all outlast that, and the server was then left disconnected for the rest of the process while still reporting as enabled. The retry is now bounded by a window, `maxElapsedMs`, ten minutes by default, with the delay still doubling up to `maxDelayMs` and staying there.

**Changed default:** `maxAttempts` defaulted to 6 and no longer has a default, so the window alone bounds the retry. A host that wants the old behaviour passes `maxAttempts: 6` with a matching `maxElapsedMs` as a fixed policy, or sets the key in the reconnect policy an operator's config registry holds — its schema no longer fills in a value for it. The number passed to `onGaveUp` is now the number of attempts actually made, which with a window bound is not the configured ceiling.

`mcpToolset` reports the end of the window: the new `onReconnectGaveUp` option is called with the server name, the toolset source id and the attempts made, and the same event is logged at warn level through `options.logger`. `MCPReconnectGaveUpEvent` is exported.
