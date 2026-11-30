---
'@namzu/sdk': minor
'@namzu/cli': major
---

Breaking default: the CLI's MCP tool-call deadline changes from 30 seconds (120 for the turn) to 100,000,000 ms; a run with nobody at it (exec, scheduled, sub-agent) gets 3,600,000 ms. To keep the old bound, set `NAMZU_MCP_TOOL_TIMEOUT=30000` or `requestTimeoutMs: 30000` on the server. MCP tool calls are no longer cut at 120 seconds, and a few MCP limits are now settable. In the CLI a tool call from an MCP server may run for up to about 28 hours (100,000,000 ms) by default instead of being cut by the 30-second request deadline and the 120-second tool deadline. Stop still ends a stuck call at once. To keep a shorter bound, set `NAMZU_MCP_TOOL_TIMEOUT` (milliseconds) or `requestTimeoutMs` on the server; the latter now also moves the turn's tool deadline, so a value above 120 seconds is honoured. New settings: `NAMZU_MCP_TIMEOUT` (default connect deadline for servers without `connectTimeoutMs`) and `NAMZU_MAX_MCP_OUTPUT_CHARS` (the 30,000-character result cap). Sessions now declare the MCP `roots` capability, answer `roots/list` with the working directory and added folders, and send `roots/list_changed` after `/add dir`.

SDK: `MCPClientConfig` gains `toolCallTimeoutMs` (a tool-call-only deadline, reported by `getToolCallWindowMs()`) and `roots` (with `MCPClient.notifyRootsChanged()`). Both are off unless set, so an SDK host sees no change.
