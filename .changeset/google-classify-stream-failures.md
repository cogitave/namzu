---
"@namzu/google": patch
---

Classify connection failures, resets, and request timeouts as provider network errors. Invalid stream JSON and malformed function calls surface as retryable server errors with fixed descriptions. Recoverable failures can pause the turn for resumption.
