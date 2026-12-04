---
'@namzu/sdk': patch
---

A command line wrapped in a plain `timeout DURATION prog ...` is now read as `prog` when it decides whether the line only reads, so `timeout 30 rg foo` and `timeout 5 git status` run without a prompt for a read. An option of `timeout`'s own (`-s`/`--signal`, `-k`/`--kill-after`, `--preserve-status` and any other), a missing duration, a line with nothing left to run and a program that is not read-only still ask; no other re-exec wrapper is unwrapped.
