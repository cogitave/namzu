---
type: Reference
title: Git in a folder that only looks like a repository
description: What a session does so a folder written to look like a bare git repository cannot make git run a program, the read-only decision on a git line in such a folder, the settings every shell command and every host-run git call carries (safe.bareRepository, core.fsmonitor, core.hooksPath), and what changes for a real bare repository.
resource: packages/sdk/src/tools/git-config-env.ts
tags: [sdk, security, git, permissions, shell]
status: stable
generated: { by: process:claude-code, at: 2026-11-30T00:00:00Z }
---

# Git in a folder that only looks like a repository

Git reads a folder that holds `HEAD`, `objects/` and `refs/` outside a `.git` folder as a bare repository, and obeys its `config`. That `config` can name a program (`core.fsmonitor`) that git runs before it prints anything. A model that may write files in a project can write such a folder, then run `cd vendor/cache` and `git status` as two calls that each look like a read. A session guards three places.

## The read-only decision

A `git` or `gh` line is read-only only when the folder it starts in holds none of those marks, and neither does any folder above it. The folder is the session's own: it carries over between `bash` calls, so the check reads where the next call starts, not where the session began. In `accept-edits` and every mode that asks, the call is then asked about like any other command. A line that changes folder and runs git in the same line was already asked about and still is. A folder inside a `.git` folder is not counted: those names belong there.

`isReadOnlyCommandLine(line, dialect, { directory })` takes the folder explicitly; without it the executor's own session folder is used (`withShellSession(sessionId, fn, directory)`). A sandboxed turn passes none: its files are not the host's.

## What every command a model starts carries

The `bash` tool (foreground, adopted and background jobs), the `monitor` tool, and a command inside the local sandbox start with these entries appended to `GIT_CONFIG_COUNT`:

| Key | Value | Effect |
| --- | --- | --- |
| `safe.bareRepository` | `explicit` | git treats a folder as a bare repository only when it is named (`--git-dir=.`, `GIT_DIR`) |
| `core.fsmonitor` | empty | no file system monitor program is started |

`core.hooksPath` is not set for these commands: a person's own `pre-commit` and `commit-msg` hooks still run for a commit the model makes, because they are part of how the project wants commits made. The entries are appended after the count the caller already set, so a caller's `GIT_CONFIG_*` entries survive and these win a key they share. Applying the helper twice changes nothing. A count git reads (`+1`, spaces around it) is honoured; one it cannot use (`abc`, `-1`, `1e3`, or over 4096) is replaced, and the new entries go after the highest `GIT_CONFIG_KEY_<n>` already present, so a caller's own entries survive. git older than 2.31 ignores `GIT_CONFIG_COUNT` and older than 2.38 does not know `safe.bareRepository`; there the settings are inert.

When git refuses a folder for that reason, the `bash` result says so and how to name a real one.

### A real bare repository

`cd repo.git && git log` no longer works from inside a bare repository. Name it: `git --git-dir=. log`, `git -C repo.git --git-dir=. log` or `GIT_DIR=. git log`. A normal checkout, a subfolder of one, a linked worktree and a submodule are unchanged.

One case follows from the same rule: a folder inside a real checkout that itself looks bare (a vendored mirror or test fixture with `HEAD`, `objects/` and `refs/`) also refuses git from inside it, where git used to use the enclosing checkout. Name the checkout from there: `git -C <checkout root> status`.

## Git the host starts itself

The change detector, the workspace fingerprint, status reads, worktree creation, the status line and the like never involve a model call, so a planted folder at the project root would otherwise run its program for them. These start git with the full set: the two above and `core.hooksPath` pointing at the null device (`/dev/null`, `\\.\NUL` on Windows), so no hook runs either. In the SDK: `LocalExecutionContext.executeCommand` (the full set when the command is `git`, the first two for any other command), the auto-review status read and the worktree driver. In the CLI: the environment and turn snapshots, workspace diff and review, file mentions, the status line and its branch lookup, pull request status, managed worktrees, the sub-agent worktree driver, the local-settings ignore and tracked checks, the legacy project-state move, the Desktop header and project compare reads, and the eval commit read, and the history lookup behind the example text in an empty prompt (it runs at start-up, so a planted `log.showSignature` with `gpg.program` would otherwise run). The Desktop commit flow carries the first two settings only, so a person's own commit hooks still run. A plugin's shell hook (sdk `shell-hook`) also carries the first two, so a hook's own `git status` in a planted folder runs nothing; its hooks are the operator's and are not turned off. `packages/cli/src/git-spawn-guard.test.ts` scans every package's sources and fails when any single git start (counted per call, not per file) lacks one of the helpers in its own call.

`withSafeGitConfig`, `withHostGitConfig`, `withGitConfig`, `hostGitEnv`, `hostGitConfig`, `SAFE_GIT_CONFIG` and `isGitProgram` are exported for a host that starts git itself.

## Not covered

Commands an operator types themselves (the terminal shell escape, a scheduled job's own script) are left alone. Plugin fetching clones into a folder it creates. A `.git` file that points elsewhere is not checked by the read-only decision.

Path spelling: the protected-path check also reads the Windows spellings of `.git` (`.git.`, `.git `, `GIT~1`, `.git::$INDEX_ALLOCATION`) as `.git`, so a nested `.git` cannot be written through them without a yes.
