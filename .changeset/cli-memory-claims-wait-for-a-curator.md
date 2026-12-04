---
'@namzu/cli': patch
'@namzu/sdk': patch
---

Without a small model, what a turn learned is no longer written as one record per turn. The screened claims now wait in the CLI's inbox (the newest 200 are kept) until a small model can be asked, then are curated as usual; `/memory` says how many are waiting and that `smallModel` (or `NAMZU_SMALL_MODEL`) names one. Memory that had been piling up as per-turn records with a model-less setup stays readable, and a small model that fails still writes the claims as before. The first message of a session is also offered to the curator once as a stated preference, and a record written by `createMemoryPromoter` is titled from its first claim instead of the session's first message. Nothing a caller must change; to keep per-turn records, set `memory.curation: off`.
