---
"@namzu/lsp": patch
"@namzu/decision": patch
"@namzu/telemetry": patch
"@namzu/live": patch
"@namzu/ag-ui": patch
"@namzu/files": patch
---

Keep language-server replies separate from incoming requests with the same ID. Reject invalid decision answers and return an unavailable result after five seconds. Normalize OTLP endpoint paths, throw at start for an unsupported `exporterType` (JavaScript callers only; it used to print spans to the console, so use `'console'` to keep that), and document session export wiring. Cancel queued speech on barge-in after a turn completes. Update AG-UI requirements and document the file storage and HTTP exports.
