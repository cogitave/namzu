---
'@namzu/cli': patch
---

Stop a status line command that prints past the output cap. The cap was only a limit on what was kept in memory: a command that kept printing was left running until the ten-minute deadline or until the next run aborted it, so a broken `statusLine.command` held a stale row and a live process for minutes. The command is now stopped as soon as its output passes 64 KiB, and the line is drawn from what it had already written.
