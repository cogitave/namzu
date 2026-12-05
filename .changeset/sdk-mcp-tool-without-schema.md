---
"@namzu/sdk": patch
---

An MCP server that lists a tool without an `inputSchema` no longer fails the whole connection when the tool is mounted; the tool is exposed as taking no declared arguments. Nothing to change on your side.
