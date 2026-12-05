---
"@namzu/sdk": patch
---

Keep session logs readable and appendable after a degraded write buffer overflows. Recovery records the dropped range in a `log_gap` entry and rebuilds the hash chain for the surviving records.
