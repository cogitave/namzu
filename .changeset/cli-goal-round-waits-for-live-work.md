---
'@namzu/cli': patch
---

An automatic `/goal` round no longer starts while the session's agents, workflow runs or background jobs are still running; it waits for the last one to end, so the round is not spent asking about work whose result has not come. A job that never ends holds it at most ten minutes, then the round starts and a line says so. Monitors are not waited for. Nothing to change for callers.
