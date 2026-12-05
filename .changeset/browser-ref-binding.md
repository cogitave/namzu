---
"@namzu/browser": minor
"@namzu/sdk": patch
---

Browser actions now refuse an origin mismatch even when both sites allow actions. After a redirect, take a fresh snapshot and use its origin and refs before acting. An action also refuses a ref if the current tab or page differs from the snapshot, or the ref's role or accessible name has changed.
