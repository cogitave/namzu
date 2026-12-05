---
"@namzu/sdk": minor
"@namzu/cli": minor
---

`BaseAgentConfig` gains optional `backgroundJobs` and `backgroundJobOwner`, and `QueryAgent` forwards both to the turn, so a delegated run can be given the host's job registry under the owner the host names. `BackgroundJobRegistry.listAll()` returns every live job of the registry, whoever owns it, so a host that keeps one registry per session can still list and stop the jobs its delegated turns hold.

A message sent to a running sub-agent now hands that agent's open foreground command to the background first: the command keeps running as a job instead of holding the message until it returns, and the agent reads the message at its next turn. The `send_message` reply says the command was moved, not stopped; a message to an agent with no command open behaves as before. A moved command stays a job of the session — listed and stoppable with its other shells — and its exit is announced to the person and the model, wherever the host has the registry. The hand-over itself needs that registry and a command offered for it; the tool description says what happens when either is missing.
