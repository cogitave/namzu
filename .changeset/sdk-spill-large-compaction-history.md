---
"@namzu/sdk": minor
---

Keep compaction running when removed messages exceed the session log's record limit. The log can now carry an optional `messagesSpill` field on `compaction_shed` records. Full transcript reads restore the original messages, including screenshots and attachments, from the verified spill.
