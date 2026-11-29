---
'@namzu/sdk': minor
'@namzu/cli': minor
---

`session_start` hooks now run after every compaction pass (source `compact`) and when `/fork` opens a copy (source `fork`). A hook that matches `startup|resume` is unaffected; a hook with no matcher now also runs after each compaction and in a fork, so add `matcher: "startup"` if it must not repeat its work. What a hook says after a compaction (bounded to 8000 characters) joins the model's next turn. `PluginSessionSource` gains `fork` and `compact`.

A `permission_denied` hook can answer `hookSpecificOutput.retry: true` (in process, `retryable: true` on a `continue`); the refusal the model reads then says it may retry the call. The refusal itself stands and a retry goes through the same permission check.
