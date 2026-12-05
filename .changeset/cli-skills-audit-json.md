---
"@namzu/cli": patch
---

`namzu skills list --audit --json` now prints the audit report with each skill's status and exits with code 1 when an enabled skill is invalid.
