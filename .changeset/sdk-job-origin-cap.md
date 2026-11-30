---
"@namzu/sdk": patch
---

A context message that names more than 64 background jobs (many commands ending while the session was idle) is now stored with the first 64 ids instead of failing its session-log record; the ids are a note on the record and never decided whether it could be kept.
