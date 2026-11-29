---
"@namzu/sdk": minor
"@namzu/cli": minor
---

A schedule job can hand each run's result to one live session. `namzu schedule add` and `edit` take `--deliver-to <session>` (the name, ref or id `namzu peers list` shows), and the `schedule` tool takes `deliverTo` on `create`. The session must be open in the job's own folder when the job is made; a session in another folder, none, or more than one match is refused. The result is queued in that session's inbox as a command-line sender's message, quoted as the run's output and never as an instruction, so it does not interrupt a turn. Each run is sent at most once, and a session that has closed, moved folder or stopped accepting messages is not waited for: the scheduler records `delivery-refused` in the job's history and the job runs again. The confirmation shows the target and the confirmation digest covers it, so naming another session needs a new confirmation. A job has one delivery, so `--deliver-to` replaces a source conversation binding; `--delivery none` removes either. A job saved with a session target is format version 3, so an older namzu holds it for confirmation.

SDK: `ScheduleJobDraft` gains an optional `deliverTo`, and `ScheduleJobPreview.delivery` becomes a union with a `{ kind: 'session', ref, title }` variant (narrow on `kind` where you read it). A `ScheduleToolHost` that ignores `deliverTo` keeps working, but then a model's `deliverTo` is dropped; resolve it to one live session in the job's folder and show it in the preview to honour it.
