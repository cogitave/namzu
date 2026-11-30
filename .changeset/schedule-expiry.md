---
"@namzu/sdk": minor
"@namzu/cli": minor
---

A schedule job can have a time box. `namzu schedule add` and `edit` take `--expires <time>` (`in 30d`, `at 2026-12-31 17:00`, an ISO instant; `--expires never` on `edit` removes it), and the `schedule` tool takes `expires` on `create` and `update`. The time is written once as an absolute instant, must be after the job's first run, is shown on the confirmation and is part of the confirmation digest, so changing it needs a new confirmation. No run starts at or after it, and the scheduler ends the job as `expired` and does not catch up past it. `schedule list --json` and `show` carry `expiresAt`. A job saved with an expiry is written at format version 3, so an older namzu holds it for confirmation rather than ignoring the limit.

SDK: `evaluateJob` reads a new optional `expiresAt` on its job and may return the new `job-expired` skip reason (the union may grow; keep a `default:` branch when you switch over it), `parseScheduleExpiry` is exported, and the schedule tool's `ScheduleJobDraft`, `ScheduleJobChanges`, `ScheduleJobPreview` and `ScheduleJobSummary` gain an optional expiry field. A `ScheduleToolHost` that ignores them keeps working, but then a model's `expires` is dropped; pass `draft.expires` and `changes.expires` through to `parseScheduleExpiry` to honour it.
