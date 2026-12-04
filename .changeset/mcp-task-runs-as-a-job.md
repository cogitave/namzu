---
'@namzu/sdk': minor
'@namzu/cli': minor
---

A `tools/call` that a 2026-07-28 tool server answers with a task no longer holds the turn open. The task is registered in the background job registry before the call returns, so nothing waits inside the call and the call's deadline no longer cancels the server's work. The model is told the task's result through the job's exit notice (or reads it with `job`), and stopping the job sends `tasks/cancel`.

- `BackgroundJobRegistry.registerExternal`, and `startExternal` on an owner-bound `BackgroundJobRegistryRef`, hold work the host runs itself with the same id, output, exit notice and owner teardown as a process job.
- `MCPRequestOptions.onTask` and `MCPIssuedTask` let a host take a task the server issued, follow it under its own signal, and cancel it. Without `onTask`, `callTool` waits inside the call exactly as before.
- To keep the in-call wait, set `tasks: "inline"` on a server entry, `MCPClientConfig.tasks: "inline"` for one client, or `NAMZU_MCP_TASKS=inline` for every server. `tasks: false` still declares no tasks extension, so a server never returns a task.
