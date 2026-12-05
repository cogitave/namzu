---
"@namzu/sdk": patch
---

Fix session log edits and replacements of spilled tool results. Each revision stores its own body, so the append succeeds and the original spill stays readable.
