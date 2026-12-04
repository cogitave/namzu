---
'@namzu/sdk': minor
---

The `schedule` tool has a new `note` action (`noteAction` add, list or remove, with `text`, `sticky` and `noteId`) that leaves a job's next run a note, and `ScheduleToolHost` has three new optional methods, `addNote`, `listNotes` and `removeNote`, with a new exported type `ScheduleNoteSummary`. A host that does not implement all three answers the action with a refusal; nothing else changes, so a host written before this keeps working.
