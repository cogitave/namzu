---
"@namzu/sdk": minor
"@namzu/cli": patch
---

Manual compaction works again after reopening a conversation with an interrupted reply. SDK hosts can opt in with `abandonInterrupted: true` on `compactSession` or `compactSessionRange` to close that turn under the writer lease and keep its recorded messages. The CLI opts in for manual compaction and explains when a reply is running or paused.
