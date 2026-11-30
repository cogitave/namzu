---
'@namzu/cli': minor
---

Five new settings for what the model is told. `instructionExcludes` lists project instruction files (`AGENTS.md`, `AGENTS.local.md`, rule files and what they include) to leave out, as absolute paths or globs; your own file in the Namzu home is never left out by it. `includeGitInstructions` (default `true`, or `NAMZU_INCLUDE_GIT_INSTRUCTIONS` / `NAMZU_DISABLE_GIT_INSTRUCTIONS`) set to `false` stops Namzu telling the model the branch, worktree, `git status` and recent commits. `language` adds one sentence asking for replies in that language. `timeZone` and `timeFormat` (`auto`, `12-hour`, `24-hour`) set the zone and clock of the message time line, the date in the environment note and the time a reply closes with. Nothing changes until you set one; the shared project file cannot set `language`, `timeZone`, `timeFormat` or `includeGitInstructions`. They appear in Desktop Settings.
