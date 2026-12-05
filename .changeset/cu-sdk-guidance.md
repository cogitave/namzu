---
"@namzu/sdk": patch
"@namzu/cli": patch
---

Skip the decision model when `ui_do` finds a unique exact control name, and resolve the chosen ref through the usual delivery checks. The CLI can rank a lone exact match locally. Pal guidance asks for a fresh control tree when available and a screenshot when the task needs pixels.
