---
"@namzu/cli": patch
---

A message sent right after Namzu's engine was killed or crashed no longer fails with "leased by another writer". When the engine died in the instant after it finished a reply and before it gave the conversation back, the next engine now sees that the process named in the lease is gone and frees the conversation, instead of refusing for up to five minutes. A lease held by a live process, or written in another place, is still left to run out. Nothing to change on your side.
