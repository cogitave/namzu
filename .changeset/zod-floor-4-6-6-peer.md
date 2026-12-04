---
'@namzu/sdk': major
'@namzu/ag-ui': major
---

The `zod` peer range is now `^4.6.6`; it was `^4.1.0`. The advisory GHSA-mrhx-c7xc-m3w5 (zod can exhaust memory validating oversized constrained collections) is fixed only from 4.6.6, so zod 4.1.0 through 4.6.5 no longer satisfies the peer. If your project resolves one of those, upgrade zod to 4.6.6 or later (`pnpm add zod@^4.6.6`); nothing else changes.
