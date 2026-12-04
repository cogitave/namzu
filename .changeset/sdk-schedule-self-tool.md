---
'@namzu/sdk': minor
---

New: `buildScheduleSelfTool(host)` and `SCHEDULE_SELF_TOOL_NAME` give a scheduled run one tool for its own job, `schedule_self`, with three actions: `note` (information for the job's next run), `pause`, and `propose` (a suggested change to the prompt, schedule or limits that changes nothing until a person accepts it). There is no job argument, and any field outside `prompt`, `when` and `budget` is refused by name. The new types `ScheduleSelfHost` and `ScheduleSelfChanges` describe the host side. Register it only in a scheduled run and never beside `schedule`. Nothing existing changes.
