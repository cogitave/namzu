---
'@namzu/sdk': minor
'@namzu/cli': patch
---

Commands that a skill holds (`!` lines) now answer to the same checks as the model's own `bash` call. In auto mode a command that changes something no longer runs just because the skill's `allowed-tools` covers it, or because a rule allows the whole shell tool: only a command that reads, or one a rule allows by a pattern that names it, runs, and anything else fails the load with a line telling you to run it as a direct call so the auto-mode reviewer sees it. If you relied on a skill's commands running unreviewed in auto mode, add a narrow `Bash(<command>)` allow rule for them or run them yourself. A typed `/name` skill now judges and runs its commands in the folder the session's shell was left in by an earlier `cd`, not the session's starting folder, so a command that writes `hooks/x` after `cd .git` is refused as the protected path it is. The permission mode is read again right before a command starts, so a switch to plan or strict mode during a hook or sandbox start still stops it. The refusal for a command a rule or the dangerous-command floor sent to review no longer says an allow rule would lift it.

`@namzu/sdk` adds `allowedCallTooWide` and `pinBashWorkingDirectory` to its exports, and `nestedCallModeRefusal` takes an optional `ruleTooWide`. A host that runs skill commands itself should pass it, and use the shell's carried folder (`effectiveBashWorkingDirectory`) for its check and its run.
