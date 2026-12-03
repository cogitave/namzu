---
'@namzu/cli': patch
---

Asking the model to forget a note now removes it in the same turn and names the note, where it could load the memory tools and stop without a write. Asking it to remember saves at once. `save_memory`, `update_memory` and `search_memory` are loaded from the first request of a session that defers tool schemas, so the first save or forget costs no search step; `delete_memory` stays deferred and still asks for approval.
