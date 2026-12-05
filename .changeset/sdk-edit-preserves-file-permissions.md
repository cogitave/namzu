---
"@namzu/sdk": patch
---

Reject updates to read-only files from `edit`, `write`, and `notebook_edit` on the host and in local sandboxes. Successful updates preserve the file's existing mode.
