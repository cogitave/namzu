---
'@namzu/desktop': patch
---

A newly downloaded engine is now proven to load its native image, parser and terminal parts on this computer before the app switches to it. An engine whose native part does not load is not used: the app keeps the engine it has and records why in its log.
