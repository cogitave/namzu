---
'@namzu/cli': major
---

Use the global `--format json` or `--format yaml` with `namzu doctor` and `namzu config list|get|set|unset` for structured output. The existing JSON final result from `namzu --format json exec` (including `-p`) and structured reports from `eval` still work.

`agents`, `resume`, `watch`, and `workspaces` now exit 64 when given the global `--format json` or `--format yaml`. Previously those invocations could run and show their usual terminal output. Remove the flag or use `--format text` to keep that behavior.
