---
"@namzu/sdk": patch
---

A server's other tools survive one malformed entry in its `tools/list`.
`MCPClient.listTools()` took the `tools` array exactly as the server sent it,
so a single `null`, string, number or array among well-formed entries reached
the schema adapter, threw on reading `.inputSchema` off it, and cost every
tool that server offered — and in a headless run, the session rather than one
tool. Such an entry is now dropped, with its position in the flattened listing
logged at `warn` (`namzu.connector.index`, `namzu.connector.entry_type`), and
the rest of the listing loads as before.
