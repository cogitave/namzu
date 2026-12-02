---
'@namzu/sdk': minor
---

An isolated child workspace request (`ChildWorkspaceRequest` with `mode: 'isolated'`) takes an optional `label`, the name of the checkout below the managed worktree folder and so of its branch (`<prefix>/<label>`); without it the child's sub-session id names both, as before. The task completion notification a supervisor reads (`formatCompletionNotification`) now carries `workspace:` and `branch:` lines for a worker that had a Git checkout and left it on disk, and `workspace: removed (the worker changed nothing)` when it was cleaned up. A caller that matches the notification text exactly will see the extra lines.
