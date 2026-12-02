---
"@namzu/sdk": patch
"@namzu/cli": patch
---

Starting the terminal, `namzu exec` and the other entry points no longer read every session log to open the session store. The index is created without a catch-up and reads the logs the first time a list, search or lookup asks (new `syncOnDemand` option on `openSessionIndex`, with `syncPending` to tell a caller a read will wait); `/resume` shows "Loading sessions…" while it does. Nothing changes for a caller that does not opt in at the SDK, and nothing needs doing in the CLI: the first `/resume` in a large history is where the wait now is.
