---
'@namzu/desktop': patch
---

Switching conversations quickly with the conversation strip hidden no longer makes the app ask about the files and draft of a conversation whose tab has just been closed, which the app's host refused and logged as "This conversation moved to another window". Two quick moves that replace the same older tab now leave it to the first one, and a tab that is already gone is not read or closed again. A tab that holds an unsent draft or attachments still stays open.
