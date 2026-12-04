---
'@namzu/cli': minor
---

The `/tasks` list no longer keeps finished work for the whole session. A background command, monitor or agent leaves the list 30 seconds after it ended (the one you have open stays until you close it); its output is still readable with the `job` tool, and the conversation keeps the row that said how it ended. The counts in the footer and in the list header count running work only. The line that closes a turn adds `· N running in the background` when background work is still running. The away recap is no longer skipped while background work runs: it says which background tasks finished while you were away and how many still run. Nothing to change on your side; if you relied on ended commands staying listed in `/tasks`, read them with the `job` tool instead.
