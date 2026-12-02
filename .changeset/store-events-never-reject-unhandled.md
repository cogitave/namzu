---
"@namzu/sdk": patch
---

A task, activity or plan event that the session log refuses to record no longer ends the process with an unhandled rejection. The refusal is reported on the turn's log as "Could not record a session event raised by a store", and the event still reaches the live stream. Nothing changes for a log that accepts the write.
