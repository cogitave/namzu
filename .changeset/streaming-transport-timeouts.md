---
"@namzu/sdk": minor
"@namzu/http": major
"@namzu/openrouter": major
"@namzu/google": major
---

Streaming requests can run beyond the configured timeout while response bytes keep arriving. The same timeout value now bounds setup and each wait for the next body bytes. Caller cancellation still aborts the request.

Upgrade to `@namzu/sdk` 74.1.0 or later before upgrading these drivers. They share the new `createStreamRequestTimeout` SDK helper.
