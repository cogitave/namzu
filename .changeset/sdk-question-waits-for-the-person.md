---
'@namzu/sdk': minor
---

A question put to a person no longer times out. `ask_user_question`, `approve_plan` and the `schedule` confirmation declare no deadline, where the first two used the executor's two-minute default and the last a thirty-minute one. Before, a person who answered after two minutes saw their answers listed on screen, but the model had already been told the tool timed out and had ended its turn, so it never saw them. Now the call waits until the person answers or the turn is stopped. `ask_user_question` passes its call's abort signal to the park handler as `ResumeContext.signal` (the handler's second argument, with `transcript` filled from the turn); a host that draws the question should close it when that signal fires. A call that was abandoned asks nothing and returns a "withdrawn" error. A host that wants a bound on a question sets `toolTimeoutMs` per tool itself; nothing else changes for tools that do not wait on a person.
