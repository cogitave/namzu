---
'@namzu/sdk': major
---

`isReadOnlyCommandLine` now reads a plain `timeout DURATION prog ...` as `prog`, so `timeout 30 rg foo` and `timeout 5 git status` are reported as lines that only read and a host that prompts on a false answer no longer asks for them. That removes the default question for these lines, which is why this is a major change: a caller that wants the old confirmation keeps it by requiring confirmation for the lines it wants asked about before it consults `isReadOnlyCommandLine`, or with an `ask` rule on the command, such as `"ask": ["Bash(timeout *)"]` in a settings file of the CLI.

Only the plain form unwraps: an option of `timeout`'s own (`-s`/`--signal`, `-k`/`--kill-after`, `--preserve-status`, or one it does not know), a missing duration, a duration that is not one `timeout` takes (`soon`, `1m30s`), a wrapper or program name in quotes, a duration decided at run time, a line with nothing left to run and a program that is not read-only still ask. A program an enabled plugin supplies under the wrapper's own name still asks, no other re-exec wrapper (`env`, `nice`, `command`, `sudo`, ...) is unwrapped, and a command the shell answers itself (`cd`, `alias`, `history`) still asks behind the wrapper, which starts an executable and cannot reach the builtin.
