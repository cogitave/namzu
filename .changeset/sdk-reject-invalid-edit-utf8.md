---
"@namzu/sdk": patch
---

Reject invalid UTF-8 before editing text files or notebooks so untouched bytes are preserved. UTF-8 files with a byte-order mark remain editable.
