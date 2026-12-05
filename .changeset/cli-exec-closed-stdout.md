---
"@namzu/cli": patch
---

Exit cleanly when an `exec` pipe reader closes early. Streaming JSON cancels the active turn and releases the session lease so a follow-up with the same `--session` can start immediately.
