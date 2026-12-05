---
"@namzu/sdk": minor
"@namzu/cli": patch
"@namzu/sandbox": patch
---

A folder now counts as a repository checkout only when its `.git` holds valid Git metadata: a repository directory with `HEAD`, `objects` and `refs`, or a linked-worktree file whose `gitdir:` line points at an existing directory. An empty or malformed `.git` entry no longer ends the search for project instructions, skills and ignore files, and no longer makes a temporary folder look like it sits inside a repository. If you create a bare `.git` directory by hand in a fixture or script to mark a project root, run `git init` there instead. The SDK also exports `hasGitCheckoutMarker(directory)` for hosts that need the same check. The SDK test runner now fails a run when a fixture leaves files outside its own temporary directory.
