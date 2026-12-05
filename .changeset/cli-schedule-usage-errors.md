---
"@namzu/cli": patch
---

Report invalid schedule durations and counts as argument errors. For example, `schedule prune --older-than -1d` names the invalid value and exits with code 64 without writing a crash log.
