---
'@namzu/sdk': minor
'@namzu/cli': minor
---

`session_start` hooks now run after every compaction pass (source `compact`) and when `/fork` opens a copy (source `fork`). A fork used to report `resume` when the copy had earlier turns and now reports `fork`, so a hook whose matcher must keep running on `/fork` needs `fork` added (for example `startup|resume|fork`). A hook with no matcher now also runs after each compaction and in a fork, so add `matcher: "startup"` if it must not repeat its work. What a hook says after a compaction (bounded to 8000 characters) joins the model's next turn in the terminal app (other entry points run the hooks but do not yet deliver the text). The text is kept per session, so a sub-agent's compaction never reaches its parent. This changes a default: a `session_start` hook with no matcher used to run only at start and resume, and now also runs after each compaction and in a fork; add `matcher: "startup"` (or `startup|resume`) to keep the old behaviour. `PluginSessionSource` gains `fork` and `compact`.

A `permission_denied` hook can answer `hookSpecificOutput.retry: true` (in process, `retryable: true` on a `continue`); the refusal the model reads then says it may retry the call. The refusal itself stands and a retry goes through the same permission check.
