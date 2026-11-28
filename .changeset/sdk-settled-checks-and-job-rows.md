---
"@namzu/sdk": patch
---

Two fixes to what a turn reports. A check that a signal cut short (a killed job) is recorded as `unsettled` instead of `failed`, and a failed check stops standing once a later passing run of the same program covers every path it ran (a later run with no path covers an earlier run of the same program; a run under a different program prefix does not settle it), so the turn outcome no longer reads `failing` beside a final state that passes. The `job` and `wait_for_job` tool rows read `Stop background job`, `Read background output` and `Wait for background job` without the job id; the id is still in the tool input and results. Command output is not changed: the `bash` result, `job` read, `wait_for_job` and the live progress message carry what the command printed, escape sequences included.
