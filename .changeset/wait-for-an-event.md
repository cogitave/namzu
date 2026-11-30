---
'@namzu/sdk': minor
'@namzu/cli': minor
---

The model is now told to wait for an event instead of a timer. A background command ends with an exit notice, so the model ends its turn or keeps working and does not poll; a step that waits for a person (a command that prints a sign-in URL) is run in the background with no timeout and is not cut short. `wait_for_job` is described as the way to get a result needed inside the current step. A chain of short sleeps, or a `timeout` under ten minutes wrapped round a sign-in or an until-loop (in any sub-command, also after `env` or `VAR=value`, also for a background launch), is refused with a pointer to a background until-loop or `monitor`; in a background launch the result says to drop the wrapper. A one-turn run (`exec`, a scheduled fire, a drain) is told in its environment block to wait inside the turn with `wait_for_job`, because nothing there starts a new turn when a job exits.

In the terminal app `monitor` is listed in the first request instead of behind `search_tools`, which adds 3,137 bytes (its description and schema) to each request's tools block; other hosts keep it deferred, and a run that is one turn and closes (a scheduled fire, a drain) says in its environment block that no monitor is offered. Nothing is renamed or removed; a caller that checked the refusal text of a long sleep sees new wording.
