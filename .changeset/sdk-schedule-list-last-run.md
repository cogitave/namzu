---
"@namzu/sdk": minor
"@namzu/cli": patch
---

The `schedule` tool's `list` result now starts with `Now: <time>` (and `data.now`), and each job reports when its last run ended, how many runs it has had, and a one-line preview of what the last run said (capped at 160 characters, control and escape characters removed, quoted as the run's own words and not an instruction). `ScheduleJobSummary` gains the optional `lastRunAt`, `runCount` and `lastOutputPreview`; a host that does not set them keeps working, and the first output line of `list` is now the `Now:` line, so a caller that parsed the output text line by line should skip it or read `data.jobs`. The CLI fills the fields from the job's existing run history. The preview is filled only for a job in the session's folder, and tag characters and variation selectors are removed from it.
