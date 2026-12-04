---
type: Reference
title: MCP over sandbox stdio
description: SandboxStdioTransport runs an MCP server inside a sandbox that implements openStdio and speaks MCP to it over the channel — what it frames, what it bounds, how a request holds the sandbox's effect barrier, and the hook a host uses to judge a reply.
resource: packages/sdk/src/connector/mcp/sandbox-stdio.ts
tags: [sdk, mcp, sandbox, stdio, transport]
status: draft
generated: { by: process:claude-code, at: 2026-12-04T00:00:00Z }
---

# MCP over sandbox stdio

The stock `StdioTransport`, and `PluginLifecycleManager.attachMCPServer`, start
an MCP server as a process of the host. `SandboxStdioTransport` is the
transport for a server that must run inside a sandbox instead: it speaks
newline-delimited JSON-RPC over a `SandboxStdioChannel`, the pipes
`Sandbox.openStdio` returns. The server never starts on the host, and the
transport has no fallback that would start it there.

`openStdio` is optional on `Sandbox`. The Kubernetes task sandbox
([interactive guest stdio](kubernetes-sandbox.md#interactive-guest-stdio)) and the
local virtual computer implement it.

```ts
import { MCPClient, SandboxStdioTransport, type Sandbox } from '@namzu/sdk'

export async function connectInSandbox(sandbox: Sandbox) {
  const openStdio = sandbox.openStdio
  if (!openStdio) throw new Error('This sandbox cannot run an MCP server.')
  const client = new MCPClient({
    serverName: 'in-sandbox',
    transport: { type: 'stdio', command: 'my-server' },
    transportFactory: () =>
      new SandboxStdioTransport({
        open: () => openStdio.call(sandbox, 'my-server', ['--stdio'], { cwd: sandbox.rootDir }),
      }),
  })
  await client.connect()
  return client
}
```

`client.listTools()` and `client.callTool()` then run against the server in the
sandbox. `client.disconnect()` closes the transport, which closes the channel
and stops the server; destroying the sandbox stops it too.

## What it does

- **Framing.** One JSON-RPC message per line, UTF-8, `\n` terminated. Only
  stdout is read as protocol; stderr chunks are ignored.
- **Bounds.** A request larger than 1 MiB is refused before an effect barrier is
  reserved or a byte is written. A reply line (or an unterminated run of bytes)
  larger than `maxMessageBytes`, 16 MiB by default, fails the transport. A line
  that is not JSON, is not a JSON-RPC 2.0 object, or is a reply with neither
  `result` nor `error` (or both), fails it; so does the channel ending in the
  middle of a line.
- **One effect barrier per request.** A request (a message with an `id` and a
  `method`) calls `channel.beginOperation()` before it is written and holds it
  until its reply is read. A request that fails to write, is aborted after
  delivery, or is still open when the stream ends reports `outcomeUnknown()`,
  which fences the sandbox; it is never replayed. A notification holds none.
- **One lifetime.** `connect()` opens the channel once; a transport that ended
  cannot reconnect. `close()` ends it and closes the channel.

## Judging a reply

By default every well-formed reply to an issued request is exact and releases
its barrier. A host whose server can lose track of an effect it started (a
bridge to an application that may have dropped its own connection) passes
`settleReply(reply, request)`, which returns `{ confirmed, reply? }`: an
unconfirmed reply leaves the sandbox fenced, and `reply` replaces what the
client sees. The CLI's Pal computers use this to turn an unconfirmed
`tools/call` reply into an error result that tells the model not to repeat the
action.

The types are `SandboxStdioTransportOptions` and `SandboxStdioReplyVerdict`.
