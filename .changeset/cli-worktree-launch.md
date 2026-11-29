---
"@namzu/cli": minor
---

New `-w, --worktree [name]` launch flag starts the interactive session in a managed Git worktree: the one called `name` if it exists, a new one otherwise (a name is made up when none is given). It is never removed afterwards. Two new settings shape new worktrees: `worktrees.baseRef` (`head`, unchanged and still the default, or `default` to branch from the remote's default branch after fetching it, falling back to the last fetched copy or HEAD with a notice) and `worktrees.symlinkDirectories` (folders of the main checkout, such as `node_modules`, linked into a new worktree; absolute paths, paths that leave the project and folders whose real place is outside it are refused). `-w` with `-p`, `exec`, `-c`, `-r`, `--from-pr` or `resume` is refused with exit 64 before anything is created, and a linked folder is kept out of the worktree's `git status`. Nothing changes for anyone who sets neither.
