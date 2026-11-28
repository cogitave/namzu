---
"@namzu/cli": patch
---

A command that colours its output through a pipe (a test runner, a tool with a forced colour flag) no longer shows its colour codes as `\u{001b}[32m` text: the live tail of a running command, the rows of a finished one and the `/tasks` detail view draw the colour it printed, and cursor and screen codes are dropped. Background-job rows and results no longer print the job id, and the outcome line is built from the corrected record (a failed run that a wider passing run settled is no longer listed).
