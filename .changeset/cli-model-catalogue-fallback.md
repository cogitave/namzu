---
'@namzu/cli': patch
---

`/model <name>` no longer refuses a model the built-in catalogue knows when the provider's live model list cannot be read: it switches and says the name came from the catalogue (unknown names are still refused). A `/command` typed while the reasoning menu that follows a model pick is open now closes the menu and runs, so the first `/ultrafast` after `/model` turns ultrafast on instead of being swallowed and answering only `Reasoning: provider default.`
