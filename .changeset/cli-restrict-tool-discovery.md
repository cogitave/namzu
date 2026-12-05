---
"@namzu/cli": patch
---

Keep `search_tools` out of restricted turns when the selected tools need no discovery. For example, `namzu exec --tools "read"` offers only `read`.
