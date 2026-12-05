---
"@namzu/cli": major
---

`namzu eval --timeout-ms` now exits 3 (usage error) before loading suites unless the value is a whole number from 1 to 2147483647. Before, `0`, a negative number or text was accepted and ran with a meaningless limit (or failed with "did not finish within NaNms"). Pass a positive whole number of milliseconds, or omit the option for the 300000 ms default.
