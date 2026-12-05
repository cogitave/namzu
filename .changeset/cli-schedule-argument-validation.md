---
"@namzu/cli": patch
---

Schedule commands report extra positional arguments as usage errors (exit 64) instead of ignoring them. Adding or editing an agent job with `--script`, `--script-file`, `--shell` or `--script-timeout` now reports that the option needs `--kind script` or `script+agent`. A note for a job named `list` or `remove` needs the explicit form `schedule note add <job> <text>`.
