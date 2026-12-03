---
'@namzu/cli': patch
---

When two Namzu processes opened the same folder at once, the second could report that `namzu.config.local.json` "could not be read" and keep it in place, because the first had just moved it into `.namzu`. It now sees that the file is gone and has nothing to move. No answer was ever lost; the message was wrong and the file was left for the next start.
