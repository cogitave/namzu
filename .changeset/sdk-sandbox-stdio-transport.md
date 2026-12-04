---
'@namzu/sdk': minor
---

New export `SandboxStdioTransport` (with the types `SandboxStdioTransportOptions` and `SandboxStdioReplyVerdict`): an `MCPTransport` over the channel `Sandbox.openStdio` returns, for an MCP server that must run inside a sandbox instead of on the host. Pass it to `MCPClient` as `transportFactory: () => new SandboxStdioTransport({ open: () => sandbox.openStdio(command, args, options) })`. It frames one JSON-RPC message per line, refuses a request over 1 MiB and a reply over `maxMessageBytes` (16 MiB by default), and holds the sandbox's effect barrier for each request until its reply is read. Nothing changes for existing code.
