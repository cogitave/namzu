---
'@namzu/cli': patch
'@namzu/sdk': minor
---

A host that runs untrusted plugins can now limit which hook entries it accepts. `ShellHookOptions.handlerTypes` is an allow-list of `command`, `http`, `prompt` and `mcp_tool`: an entry of another type is refused when it is registered, so a host that wants nothing to leave its process but commands run elsewhere can drop web requests, judge calls and tool calls. `ShellHookOptions.matcherForms: 'names'` refuses any matcher that is not a name, names joined by `|`, a prefix ending in `*`, empty or `*`, so a pattern such as `(a+)+$` is never compiled in the host. `createShellHook` and `attachShellHooks` throw a refusal that names the entry or matcher before anything is attached; `shellHookEntryLimitProblem` returns the same wording. In the CLI, `createCliPluginRuntime`'s host argument takes both options, and a refused plugin or operator entry is reported as a hook problem and left off while the others attach. Nothing changes unless you set them. Closes #1325.
