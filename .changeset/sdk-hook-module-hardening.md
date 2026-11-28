---
"@namzu/sdk": patch
"@namzu/cli": patch
"@namzu/desktop": patch
---

Plugin hooks modules and `pre_tool_use` hooks now refuse where they used to let a call through. A hooks module that fails to load (its `register()` throws, or it does not finish loading) used to answer every event with "continue", so a guard that never loaded waved tool calls through; a `PreToolUse` call is now refused with the reason, a skill's shell command is skipped, and a permission request is left to the person. When a `pre_tool_use` hook rewrites a tool's input, every hook is now run once more on the rewritten input as a check, because they run side by side and a guard never saw the rewrite; a refusal or an `ask` it gives to the rewritten input stands, and a hook that logs or has side effects runs twice for such a call. The host answers a module's `$` calls only for the calls its own scan declared. The trust screen, `namzu plugin validate` and the Desktop plugin view now say a module that hooks `PreToolUse`, `PermissionRequest` or `PreSkillShellCommand` "can approve, deny or change tool calls without asking you", and describe the worker as running "with your permissions" instead of "isolated". A module with a top-level `let x;` no longer stops the plugin runtime from starting. Nothing to change on your side; a plugin that relied on a failed module letting calls through now sees the refusal.
