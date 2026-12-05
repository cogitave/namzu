---
'@namzu/cli': patch
---

A completion gate's command now starts with `NAMZU_STARTED_BY_SESSION=1`, like every other process a session starts, so a person-only command (`namzu send`, `namzu mcp approve`) run from a gate is refused as a session's. Nothing a caller does has to change.
