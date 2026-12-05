---
'@namzu/desktop': patch
'@namzu/cli': patch
---

Renaming a conversation from the sidebar while its reply is still running no longer fails with "busy"; the name is kept and saved when the reply ends. Closes #1334.
