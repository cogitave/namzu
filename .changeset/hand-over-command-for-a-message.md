---
"@namzu/sdk": minor
"@namzu/cli": minor
---

`BaseAgentConfig` gains optional `backgroundJobs` and `backgroundJobOwner`, and `QueryAgent` forwards both to the turn, so a delegated run can be given the host's job registry under the owner the host names.

A message sent to a running sub-agent now hands that agent's open foreground command to the background first: the command keeps running as a job instead of holding the message until it returns, and the agent reads the message at its next turn. The `send_message` reply says the command was moved, not stopped; a message to an agent with no command open behaves as before.

A command a sub-agent hands to the background belongs to that agent: it is stopped when the agent's run ends or the session closes, and the agent's own turn hears when it exits. Sub-agent commands that run past their time limit can now continue as jobs the same way, instead of being killed.
