---
'@namzu/sdk': minor
'@namzu/cli': minor
---

A hook entry may name a tool on a connected tool server.

```json
{ "type": "mcp_tool", "server": "policy", "tool": "check_command", "arguments": { "strict": true }, "onFailure": "block" }
```

`server` is the server's name in the tool-server config and `tool` is the name that server itself reports (no `mcp__` prefix); `arguments` is the one JSON object the tool is called with, and absent means none. The text of the tool's answer is read as the hook's answer exactly as a command's stdout is, so a JSON object the tool returns can refuse the action, or carry `additionalContext`, `systemMessage` and the other fields a hook may answer with.

A hook that consults a tool no longer has to shell out to a separate client, and a tool that cannot be called is the hook failing: with `onFailure: block` the action the event guards is refused. The call is made through the caller a host supplies as `mcpToolCall` in the options of `attachShellHooks` (`ShellHookMcpToolCaller`); the CLI wires it to the session's own tool servers, so each server's `allow` and `deny` lists still decide what may be called and a server that asks for approval before use is not called. A host that supplies no caller counts the entry as a failure rather than passing the action through.

Reading the common hook contract's `hooks` block in the CLI now accepts this kind too, and a kind it does not have says so naming `mcp_tool` among the ones it does.
