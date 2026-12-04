---
'@namzu/cli': minor
---

New: leave a scheduled job information for its next run with `namzu schedule note <job> <text>` (also `note list <job>`, `note remove <job> <id>` and `--sticky`). Up to 8 notes of 2 KiB each are kept beside the job, outside its confirmation, so adding one does not change the job or ask you to confirm it again; the next run reads them as quoted data that says they come from you and grant no permission, and consumes the ones that are not sticky. `namzu schedule edit <job> ... --pending` stages an edit while a run is in progress and asks for its confirmation when the run ends (`namzu schedule pending show|apply|drop <job>`). `schedule show`, the TUI `/schedule` list and the Desktop host's job answer list the waiting notes and a staged edit. Nothing existing changes; an older namzu ignores the new `notes/` and `pending-edits/` folders under `schedule/`.
