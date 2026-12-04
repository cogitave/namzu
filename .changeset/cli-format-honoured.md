---
'@namzu/cli': minor
---

The global `--format json` and `--format yaml` now reach `namzu doctor` and `namzu config list|get|set|unset`, printing the same data as their `--json`. A command that prints only text (`acp`, `agents`, `computer`, `drain`, `eval`, `exec`, `extension`, `github`, `learn`, `resume`, `send`, `serve`, `watch`, `workspaces`) now refuses `--format json|yaml` with a usage error (exit 64) instead of printing text and exiting 0. A script that passes `--format json` to one of those commands must drop the flag (for `exec`, use `--json` or `--output-format`).
