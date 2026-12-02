---
type: Design
title: Desktop toolchain
description: Which programs the engine starts on a person's computer (git, node, npx, npm), what happens when one is missing, and how an installed Namzu Desktop carries its own Node, npm and (on Windows) Git so nothing is installed by hand.
resource: packages/desktop/src/main/bundled-toolchain.ts
tags: [desktop, installer, node, git, requirements]
status: draft
generated:
  by: namzu/desktop-toolchain
  at: 2026-12-02
---

# Desktop toolchain

A person installs Namzu Desktop and it works. No feature asks for git or Node to be installed by hand.
The installer carries a **toolchain** under `resources/toolchain`, and the app puts it on the engine's
`PATH` only where the computer has no usable program of its own.

## What the engine starts

| Where | Program | If it is missing |
| --- | --- | --- |
| Managed checkouts for delegated work and sessions (`@namzu/sdk` `GitWorktreeDriver`, the CLI's managed worktrees) | `git` | the checkout is refused with git's own error; the turn does not start there |
| Safe git reads: workspace fingerprint, turn snapshot, environment context, tracked-file check for local settings | `git` | the read is skipped and the turn goes on without that detail |
| Plugin and marketplace sources fetched from a git address | `git` | the fetch fails with a message that git was not found |
| A new project folder (`new-project.ts`) | `git init` | ignored: a project without git is still a project |
| External tool servers started from `command` (`node server.js`, `npx -y some-server`, `npm exec`) | `node`, `npx`, `npm` | the server is listed as not working with the spawn error (`ENOENT`) |
| Plugin-shipped tool servers, skills that run a script, hook commands | whatever the entry names, usually `node` or `npx` | the entry fails with the shell's "not found" |
| The engine itself and the Desktop's own short commands | the app's own executable run as Node (`ELECTRON_RUN_AS_NODE`) | never missing: it is the app |

On Windows `spawn('npx')` cannot start `npx.cmd` without a shell even when Node is installed, so an `npx`
tool server never started there. That is fixed as part of this page.

## Node, npm and npx

The toolchain holds three shims in `toolchain/bin` (`node.cmd`, `npm.cmd`, `npx.cmd` on Windows; scripts
elsewhere). Each sets `ELECTRON_RUN_AS_NODE=1` and runs the app's executable; `npm` and `npx` run the
vendored npm in `toolchain/npm` (a pinned registry tarball, which bundles its own dependencies). The pin
(version and sha256) is `NPM` in `scripts/stage-toolchain.mjs`.

Which Node the engine uses is decided each time an engine starts (`planToolchain`):

- The computer's own `node` is used when it is on `PATH` and at least 22.13, the line the engine needs.
  The shim folder is then put **after** `PATH`, so it only supplies a tool the computer lacks.
- Otherwise the shim folder goes **first** and everything the engine starts runs on the app's Node.
- The setting **Use Namzu's own Node** (`alwaysUseBundledNode`, off by default, applies to the next
  conversation) puts the shims first whatever the computer has. So the app's Node is used by default only
  when there is no usable computer Node.

The engine is told what was chosen through `NAMZU_TOOLCHAIN_DIR` and `NAMZU_TOOLCHAIN_NODE`
(`bundled` or `system`). A stdio tool server whose command is `node`, `npx` or `npm` is then started as
the app's Node (with `ELECTRON_RUN_AS_NODE=1`) running the vendored npm, or, on Windows with the
computer's Node, as `node` running the vendored `npm-cli.js` (`resolveStdioProgram` in
`packages/sdk/src/connector/mcp/stdio-program.ts`). Shell commands such as hooks find the shims on `PATH`.
Without those variables nothing changes: the CLI outside the app is untouched.

A limit worth knowing: the app's Node is Electron's, so a package that downloads a native binary for
Node's ABI may not find one. Choosing the computer's own Node avoids it, which is why it wins when usable.

## Git

- **Windows:** when no `git.exe` is on `PATH`, `toolchain/git` (MinGit, the minimal Git for Windows;
  version, URL and sha256 are `MINGIT` in `stage-toolchain.mjs`, fetched at release build time like the
  Python runtime) is put after `PATH`. Its `LICENSE.txt` and a note with the source location travel with it.
- **macOS:** `/usr/bin/git` is a stub that makes the system offer the Command Line Tools install the first
  time something runs it. That is the least work for the person and needs nothing bundled; until they accept,
  the rows in the table above behave as "missing". Nothing is bundled because the offer is the system's own
  and installs git for every program.
- **Linux:** git comes from the distribution's package manager; Namzu bundles nothing, and the rows above
  behave as "missing" until it is installed.

Measured for Git for Windows 2.56.1 (x64): 52.7 MB zip, 128 MB unpacked, added to the installer's own
compression. npm 11.21.3: 3.0 MB tarball, 9.6 MB unpacked once its manuals and docs are removed.

## Build and checks

- `scripts/stage-installer.mjs` calls `stageToolchain` (`scripts/stage-toolchain.mjs`), which writes
  `extra/toolchain`; `electron-builder.yml` packs it as `resources/toolchain`.
- `scripts/check-packed.mjs` (run by the after-pack hook) fails the packaging when the shims, the npm entry
  files or, on Windows, `git/cmd/git.exe` are not packed.
- `scripts/packed-smoke.mjs` runs `node --version`, `npm --version`, `npx --version` and `git --version`
  through the packed shims on the target platform, and the npm answers must equal the pinned version.
