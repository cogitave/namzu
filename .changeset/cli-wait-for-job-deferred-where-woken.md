---
'@namzu/cli': minor
'@namzu/sdk': patch
---

In the terminal and in Desktop, the `wait_for_job` tool is no longer sent on every request: it is listed by name in the deferred tools and loaded through tool search, because a background command's exit now wakes those sessions and the model ends its turn on it instead of blocking. `exec`, `exec --json`, `-p`, `drain`, scheduled runs, plain ACP clients and Pals keep it loaded exactly as before. A person who wants the old behaviour in the terminal or Desktop loses nothing: the model can still reach `wait_for_job` by asking tool search for it. The text the model reads changes with it: the `bash` `run_in_background` description and the refusal of a long `sleep` name `monitor` with an until-loop for "wait until a condition is true" (its exit or an output line is the event), and the `wait_for_job` description says it is only for a result needed inside the step in a host that cannot be woken later.
