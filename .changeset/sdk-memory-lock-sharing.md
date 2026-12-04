---
"@namzu/sdk": patch
---

Retry stored-memory operations when a sharing error blocks reading an occupied operation lock. If the existing wait expires, report the lock path so the other process can be closed.
