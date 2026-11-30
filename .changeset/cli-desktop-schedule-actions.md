---
'@namzu/cli': minor
---

The desktop host (`namzu acp --desktop`) answers four more methods for the Desktop app's Scheduled page: `namzu/schedule/pause`, `/resume`, `/run` and `/delete`, each taking exactly `{ id }`. They call the functions the `namzu schedule` commands now share (`pauseJob`, `queueRunNow`, `performRemove`), so a task that was never confirmed or changed since cannot be resumed or run from Desktop, a task with a run in progress is left to `namzu schedule remove`, a Pal's host refuses them, and nothing starts a scheduler. A host that lists all four is the optional group `scheduleActions` of the desktop contract. The terminal commands behave as before. Additive: an older Desktop ignores the new methods.
