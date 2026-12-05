---
"@namzu/cli": patch
---

Report missing flag values in `namzu history` and `namzu skills list --json` on stderr and exit with code 64. These usage errors no longer create crash logs.
