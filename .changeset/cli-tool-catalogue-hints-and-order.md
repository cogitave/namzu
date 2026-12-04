---
'@namzu/cli': patch
---

The model's list of deferred tools now says in full when to use each tool (browser, workflow, memory, timers, settings, session tools and the others no longer end mid-phrase), a tool it loads with `search_tools` is added after the tools already sent instead of in the middle of them, so only the request that carries it re-reads the conversation, and the prompt asks it to load a listed tool as its next step when the step in front of it matches. `session_cost` is no longer sent with every request: it is listed with the other deferred tools and loaded when someone asks what the conversation has cost (`/cost`, `namzu cost`, the status line and the Desktop ring are unchanged).
