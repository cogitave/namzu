---
"@namzu/cli": patch
---

Keep sessions running when MCP servers publish tool names with dots, spaces, or other unsupported characters. Startup and `namzu mcp test` report the safe aliases, and tool calls still use the names the server published.
