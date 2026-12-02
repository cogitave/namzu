---
'@namzu/sdk': patch
---

A background job's exit notice quotes the job's command bounded to its first and last stretch, 300 characters in all with the number left out between them, instead of pasting however long it is. A 5000-character pipeline or heredoc no longer rides into every later session that learns the job ended. The whole line is unchanged in the job's record, which the `job` tool lists.
