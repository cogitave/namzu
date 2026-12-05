---
"@namzu/sdk": patch
---

Omit missing-path and binary-read recovery hints when the current step cannot call `glob` or `bash` respectively. The underlying error remains visible in read-only runs.
