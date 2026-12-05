---
"@namzu/openai": patch
"@namzu/deepseek": patch
---

A stream that goes silent after its first events no longer hangs until the turn watchdog fires. The driver's `timeout` (ten minutes when unset) now also bounds the silence between events; on expiry the request is aborted and fails as a retryable network error. Nothing to do unless a model legitimately stays silent longer: raise `timeout`.
