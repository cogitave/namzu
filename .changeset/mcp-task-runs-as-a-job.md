---
'@namzu/sdk': major
'@namzu/cli': major
---

A `tools/call` that a 2026-07-28 tool server answers with a task no longer holds the turn open. The task is registered in the background job registry before the call returns, so nothing waits inside the call and the call's deadline no longer cancels the server's work. The model is told the task's result through the job's exit notice (or reads it with `job`), and stopping the job sends `tasks/cancel`.

**Breaking.** The MCP adapter and the CLI change what a task-answering call returns: the completed tool result becomes the id of a background job whose result arrives later. A host that reads the result from the call itself must set `tasks: "inline"` on that server entry, or `NAMZU_MCP_TASKS=inline` for every server, to keep the previous behaviour. A caller of `MCPClient.callTool` that passes no `onTask` is unaffected: it still waits inside the call.

- `BackgroundJobRegistry.registerExternal`, and `startExternal` on an owner-bound `BackgroundJobRegistryRef`, hold work the host runs itself with the same id, output, exit notice and owner teardown as a process job.
- `MCPRequestOptions.onTask` and `MCPIssuedTask` let a host take a task the server issued, follow it under its own signal, and cancel it.
- To keep the in-call wait, set `tasks: "inline"` on a server entry, `MCPClientConfig.tasks: "inline"` for one client, or `NAMZU_MCP_TASKS=inline` for every server. `tasks: false` still declares no tasks extension, so a server never returns a task.
