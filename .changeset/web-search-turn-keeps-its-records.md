---
'@namzu/sdk': patch
---

A turn that ran a hosted web search, or whose provider reported a cost, could not save its checkpoint or its closing `turn_completed` / `turn_failed` record: its usage total carried `webSearchRequests` and `reportedCostUsd`, which the strictly read checkpoint and settlement shapes do not name, so Desktop showed "Work incomplete" and the turn could not be resumed. Those two summed fields are now left out of what is written (the turn's cost keeps its own field), so the records are written and stay readable to older releases sharing the session folder. Records already written as abandoned stay as they are.
