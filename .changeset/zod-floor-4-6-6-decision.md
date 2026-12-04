---
'@namzu/decision': patch
---

The `zod` dependency now starts at `^4.6.6` (it was `^4.1.0`), the first release that fixes GHSA-mrhx-c7xc-m3w5. A fresh install already resolved a newer zod; nothing a caller does has to change.
