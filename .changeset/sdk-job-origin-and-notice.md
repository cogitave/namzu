---
"@namzu/sdk": minor
---

The message the kernel records when a background job ends, or a monitor speaks, now names the jobs it is about in a typed `origins` list on its `runtime-context` source (`job-exit` for the end of a job, `job-event` for a monitor's output, notices and end), beside the existing text tag; older records have none and nothing about the text changes. New exports: `RuntimeContextOrigin`, `isRuntimeContextOrigin`, `RUNTIME_CONTEXT_ORIGIN_KINDS` and `formatJobExitNotice`; `createRuntimeContextMessage` takes the origins as an optional third argument and `SteeringChannel` gets an optional `keys()`. A job's exit notice also says how long it ran and where its saved output is. A `bash` call that only starts a background command is marked `launched`, so the turn that started it no longer ends with the line that a command may have changed files.
