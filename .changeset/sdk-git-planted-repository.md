---
"@namzu/sdk": minor
"@namzu/cli": patch
"@namzu/desktop": patch
---

A folder written to look like a bare git repository (`HEAD`, `objects/`, `refs/` and a `config`) can no longer make git run a program. Before, a model that was allowed to write files could write one, then run `cd` and `git status` as two read-only looking calls and git would run the program the folder's `config` names (`core.fsmonitor`); git that Namzu starts itself, such as the workspace change check, ran it with no model call at all.

What changes for you: a `git` or `gh` line is no longer approved as read-only when the folder it starts in, or one above it, looks like a bare repository, so you are asked. Every command the model starts (`bash`, background jobs, `monitor`, and commands in the local sandbox) now carries `safe.bareRepository=explicit` and an empty `core.fsmonitor` through `GIT_CONFIG_COUNT`, appended after any entries you already set. Your own commit hooks still run for a commit the model makes. Git that Namzu starts itself also turns hooks off for that call. If you rely on running git from inside a real bare repository (`cd repo.git && git log`), name the repository now: `git --git-dir=. log`. A normal checkout, a subfolder, a linked worktree and a submodule are unchanged. git older than 2.38 ignores these settings.

For hosts: new exports `withSafeGitConfig`, `withHostGitConfig`, `withGitConfig`, `hostGitEnv`, `hostGitConfig`, `SAFE_GIT_CONFIG` and `isGitProgram` for code that starts git itself, a third argument to `isReadOnlyCommandLine` (`{ directory }`), and a `directory` argument on `withShellSession`.

Also: the remaining places Namzu starts git itself (the remember-this-rule ignore check, the project-state move, the Desktop commit and header reads, project compare, and a plugin hook's own git commands, and the history lookup behind the example text in an empty prompt, which ran at start-up with no model call) now carry the same settings; a `GIT_CONFIG_COUNT` such as `+1` no longer makes the helper overwrite your own `GIT_CONFIG_*` entries; and edits through the Windows spellings of `.git` (`.git.`, `GIT~1`, `.git::$INDEX_ALLOCATION`) now ask like `.git` does. A subfolder of a real checkout that itself looks like a bare repository also refuses git from inside it; use `git -C <checkout root>`.
