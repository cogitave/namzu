---
"@namzu/cli": patch
---

Discard the new, unchanged Git worktree and its branch when `exec -w` or `-p -w` exits before starting a turn. Existing named worktrees are kept.
