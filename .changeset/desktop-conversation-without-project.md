---
'@namzu/sdk': minor
'@namzu/cli': patch
'@namzu/desktop': patch
---

A Desktop conversation that has no project now keeps its own empty working folder and its own stored memory, inside its session folder (`projects/<chats>/<session-id>/scratch-<date>-<hex>/` and `.../memory/`). Before, every such conversation shared one folder and one memory. A second no-project conversation, and every project conversation, no longer sees what the first one remembered. Conversations that began before this change keep the shared folder and memory they had. The composer's project picker lists "Don’t work in a project" at the top, and the sidebar row of such a conversation reads "No project". `SessionPaths.sessionMemoryDir(locator)` is new. Nothing a caller does has to change.
