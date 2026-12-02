# AGENTS.md

Canonical instructions for AI agents working in this repository. `CLAUDE.md` imports this file. A nested `AGENTS.md` in a package directory overrides this one for work inside that package.

## Project

Namzu is an AI agent kernel. Its TypeScript SDK exposes the runtime; the CLI is an application built on it. The monorepo ships:

- `@namzu/sdk` — core runtime (agents, tools, providers, stores, compaction)
- `@namzu/cli` — the operator application
- `@namzu/analysis`, `@namzu/browser`, `@namzu/computer-use`, `@namzu/decision`, `@namzu/files`, `@namzu/live`, `@namzu/lsp`, `@namzu/sandbox` — optional capability packages
- `@namzu/telemetry` — optional observability package
- `@namzu/ag-ui` — optional AG-UI protocol adapter
- `@namzu/evals` — the eval suites
- `@namzu/<provider>` — one driver package per service

<dependency_direction>
```
sdk  ←  { ag-ui | analysis | browser | computer-use | decision | live | lsp | sandbox | telemetry | evals | providers }
{ sdk | analysis | browser | computer-use | files | selected providers }  ←  cli
files  (standalone)
```

No circular dependencies. Leaf packages do not import one another; the CLI is
the composition root and may import the leaves it ships with. No package
imports the CLI. If this list and `packages/` ever disagree, the directory is
right.
</dependency_direction>

## Build & Test

```bash
pnpm typecheck    # TypeScript across workspace
pnpm lint         # Biome lint + format check
pnpm test         # vitest
pnpm build        # Build all packages
```

Use `pnpm --filter <pkg>` to scope commands to a single package. SDK tests run
through `pnpm --filter @namzu/sdk test -- <file>`, never bare `vitest`.
CLI tests run from `packages/cli` with `pnpm exec vitest run <file>`; `pnpm
--filter @namzu/cli test -- <file> -t x` does not narrow anything and runs the
whole suite.

**A test must not decide its outcome by racing real time.** `Promise.race`
against a real `setTimeout`, a labelled sentinel like `'hung'`/`'timed out'`,
or a `while (...) { await sleep(n) }` poll with a wall-clock deadline all read
as "prove this doesn't hang" but actually measure how fast the machine is: on
a loaded CI runner the real work can legitimately outlast the guard with
nothing broken, and the guard trips first. Use `vi.useFakeTimers()` and
advance the clock deterministically, or await the real promise/event directly
and let Vitest's own per-test timeout catch a genuine hang (raising it, with a
comment saying why, only when the operation is legitimately slow — real
subprocess, socket or filesystem I/O). Either way, nothing in the test should
depend on how fast the host happens to be.

The Rust workspace (`Cargo.toml`, `crates/`, `rust-toolchain.toml`) is separate from the pnpm one: `crates/namzu-native-core` is plain Rust that tests on any platform, `crates/namzu-native` is the native Windows helper, and `conformance/namzu-native/*.json` is the data both it and `@namzu/computer-use` are held to. On a machine, run cargo with `CARGO_HOME` and `CARGO_TARGET_DIR` outside the checkout; `/target/` is ignored. The workspace's `Cargo.lock` is committed and every CI cargo call is `--locked`.

Four packages are **local-only**: `packages/contracts`, `packages/agents`,
`packages/api` and `packages/docs`. They are absent from a fresh checkout by
design — `.gitignore` lists them under "Local-only packages" and
`pnpm-workspace.yaml` excludes the same four from the workspace — so nothing
in Git carries them and CI never sees them. Where one does exist, it is what a
root script can run through `tsx`: `packages/api` is what `api` and `api:dev`
run, and only a working copy that has the package can. A root script whose
entry point is one of those paths runs
`node scripts/check-local-entry.mjs <path>` first, which says that in one line
rather than leaving `tsx` to report a bare `ERR_MODULE_NOT_FOUND`.

<ci_gates>
Those four are a **subset**. `ci.yml` runs the gates below, split across jobs that run side by side, and the branch is not green until every one passes. Where each runs:

- `check` (`Build & Test (22)` and `(24)`): everything not named below. Its `Test` step is `pnpm -r --no-sort` with `@namzu/sdk` and `@namzu/cli` filtered out, because those two have jobs of their own.
- `sdk-coverage`: the three SDK coverage and test-presence gates and the process-level regression tests. The SDK unit suite runs once here on node 24, instrumented; `test-sdk` runs it on node 22.
- `test-cli` (`Test CLI (<node>, <n>/3)`): the CLI suite in three vitest shards on each of node 22 and 24.
- `desktop-e2e` (`Desktop e2e (<n>/4)`): the Desktop end-to-end suite (`packages/desktop/e2e`, real Electron through Playwright under `xvfb-run`) in four shards on node 24. A pull-request gate only: `release.yml` exempts it by name (see below).
- `publish-shape`: publish-metadata, signature types, publint. `publish-install`: the pre-publish consumer install check.
- `rust` (`Rust (Linux)`): `cargo fmt`, `clippy`, `cargo test` over the Cargo workspace. `windows-helper` (`Windows helper (<target>)`, `windows-latest`): builds `namzu-native` for `x86_64-pc-windows-msvc` and `aarch64-pc-windows-msvc`, runs the x64 build's tests, uploads the unsigned executables and a SHA-256 as run artifacts. Both are in `Record the validated tree`'s `needs`. The Windows build and test steps are exempt from the direct-push path by name (they need a Windows runner); the Rust format, lint and test steps run on both paths.
- `docs`: the two docs gates below.

Each of those jobs installs and builds on its own, and `Record the validated tree` lists every one in `needs`. A new job that runs a gate must join that list; `check-workflow-gate-parity.mjs` fails otherwise.

| CI step | Run it locally |
|---|---|
| Lint | `pnpm lint` |
| The two paths onto main run the same gates | `node --test scripts/__tests__/check-workflow-gate-parity.test.mjs scripts/__tests__/find-validated-tree.test.mjs scripts/__tests__/pending-changesets.test.mjs scripts/__tests__/prune-stale-tsc-outputs.test.mjs scripts/__tests__/release.test.mjs && node .github/scripts/check-workflow-gate-parity.mjs` |
| Project references match workspace dependencies | `node .github/scripts/check-project-references.mjs` |
| Every workspace test script is scheduled | `node --test scripts/__tests__/check-test-coverage-union.test.mjs && node .github/scripts/check-test-coverage-union.mjs` |
| Type check | `pnpm typecheck` |
| Build | `pnpm -r build` |
| Test | `pnpm -r test` |
| Process-level regression tests | `pnpm --filter @namzu/sdk test:proc` |
| External-name audit | `node --import tsx --test scripts/__tests__/audit-external-names.test.ts && node scripts/audit-external-names.mjs` |
| Log standard gate | `node --import tsx --test scripts/__tests__/check-log-standard.test.ts && node scripts/check-log-standard.mjs` |
| Local entry-point check | `node --import tsx --test scripts/__tests__/check-local-entry.test.ts` |
| Model price catalogue matches its source | `node scripts/generate-model-prices.mjs --check` |
| Zen snapshot generator tests | `node --import tsx --test scripts/__tests__/generate-zen-models.test.ts` |
| Startup and resume budget gate | `node --import tsx --test scripts/__tests__/bench-startup-budgets.test.ts && node scripts/bench-startup.mjs --check` |
| Installer parses as POSIX sh | `sh -n install.sh && dash -n install.sh` |
| Rust format | `cargo fmt --all --check` |
| Rust lint | `cargo clippy --workspace --all-targets --locked -- -D warnings` |
| Rust tests (also run the conformance vectors the TypeScript codec reads) | `cargo test --workspace --locked`, then `pnpm --filter @namzu/computer-use test -- native-protocol` |
| Windows helper builds and tests | CI only (`windows-latest`): `cargo build --release --locked --target x86_64-pc-windows-msvc -p namzu-native`, same for `aarch64-pc-windows-msvc`, and `cargo test --workspace --locked --target x86_64-pc-windows-msvc`. Never run the exe on a developer's own desktop. |
| Evals | `node packages/cli/dist/bin.js eval --dir packages/evals --out eval-report.json` |
| SDK coverage (produce summary) | `pnpm --filter @namzu/sdk test:coverage` |
| SDK coverage floor gate | `node .github/scripts/check-sdk-module-coverage.mjs` |
| SDK test-presence gate | `node .github/scripts/check-sdk-test-presence.mjs` |
| Publish-metadata gate | `node .github/scripts/check-publish-metadata.mjs` |
| Desktop end-to-end flows (one shard; needs `xvfb-run`, a built workspace and the Electron runtime libraries) | `pnpm -r build && pnpm --filter @namzu/desktop test:e2e --test-shard=1/4` |
| Pre-publish consumer install check | `node --import tsx --test scripts/__tests__/verify-consumer-install-snapshot.test.ts && bash .github/scripts/verify-consumer-install.sh` |
| Signature types are exported | `node .github/scripts/check-signature-types-exported.mjs` |
| publint (package.json shape) | `npx -y publint@latest packages/<pkg>` |

Two carry `if: matrix.gates` (in `check`) and so run on one matrix leg only. Locally there is no leg, so run them all. `pnpm -r test` is the local spelling of the whole suite; CI runs it as the `check` Test step plus the SDK and CLI jobs, and `check-test-coverage-union.mjs` fails if a package with a `test` script is in none of them.

A **direct push to `main` runs a different job**: `release.yml` validates inline before it publishes. `check-workflow-gate-parity.mjs` fails on any gate present in one path and not the other unless it is exempted by name with a reason.

**A merge whose tree CI already passed skips that inline validation.** `ci.yml`'s last job, `Record the validated tree`, runs only when both matrix legs and `Docs` succeeded, and uploads an artifact named `validated-tree-<tree sha>` for the tree the gates checked out. `release.yml` first asks `.github/scripts/find-validated-tree.mjs` about `git rev-parse HEAD^{tree}`; it answers yes only for such an artifact, unexpired, from a `ci.yml` run that concluded `success` on `pull_request` or `merge_group` in this repository, never a fork, and that provably executed the pushed commit's own `ci.yml`. The artifact also carries the run's workflow OIDC token (audience `namzu-validated-tree`); the helper verifies its signature against GitHub's published keys, requires its claims to name this repository, this run, this event, `ci.yml` and, for `pull_request`, base `main`, and then requires the `ci.yml` blob at the token's `workflow_sha` to equal `git rev-parse HEAD:.github/workflows/ci.yml` and the tree of its `sha` to be the tree being released. The artifact's name is written by whichever `ci.yml` ran; a `pull_request` run executes the file in `refs/pull/N/merge`, which the PR's base branch can supply, and `main`'s ruleset requires a review but no status check, so without that proof any collaborator's throwaway PR into a branch carrying a forged `ci.yml` could forge the record and turn every release gate off. Neither the run's head commit nor its `pull_requests` (only PRs open now, so empty once a PR merged) says which file ran. Every other outcome, API errors included, is no. On a yes each validation step is skipped through `if: steps.revalidation.outputs.skip != 'true'`. Install and Build always run, and the pre-publish consumer install check keeps its version-commit condition either way. **A push that cannot publish skips it too.** `changesets/action` publishes only when the pushed tree has no pending changeset; with one it only versions and opens or updates the version PR. So `release.yml`'s `revalidation` step first runs `.github/scripts/pending-changesets.mjs`, which reads the tree with `git ls-tree` (top-level `.changeset/*.md` except `README.md`, as `@changesets/read` does) and sets the same `skip=true`, with `path=no-publish`, when one is pending. `.changeset/pre.json`, a non-regular entry, a bad tree id or any error answers no and falls through to the validated-tree lookup and then to every gate. The merge of the version PR deletes the changesets, so it never takes this path: it still needs the validated-tree record or the full inline gates, and the pre-publish consumer install check and Install/Build run regardless. A PR merged after `main` moved lands a different tree and gets the full validation, and so does a direct push, unless its tree is byte-identical to one CI passed. The step log and a notice name the path taken and the CI run relied on. The parity check also compares conditions: a `release.yml` gate carries no `if:` or exactly that guard, a guarded step must be a gate `ci.yml` runs, Install, Build and the pre-publish check never carry the guard, a `ci.yml` gate carries no `if:` or exactly `matrix.gates`, and `matrix.gates` only in a job whose own `strategy.matrix.include` has an entry setting `gates: true` (in any other job it is empty and the step is skipped, which is green), no `ci.yml` job that runs a gate carries a job-level `if:` (a skipped job does not fail the run), and no gate on either path, nor the job that runs it, carries `continue-on-error` other than a literal `false` — under it a `ci.yml` gate can fail while the run concludes `success`, the record is written, and `release.yml` skips that gate too. `Record the validated tree` must also list every job that runs a gate in its `needs`, and run under exactly `success() && (github.event_name == 'pull_request' || github.event_name == 'merge_group')`, so that a failed, cancelled or skipped gate job leaves no record; `!failure()` or `always()` would write one over a skipped job.

A **second job**, `Docs`, runs two gates:

| Docs step | Run it locally |
|---|---|
| Docs OKF gate | `pnpm docs:check` (`tools/check-docs-okf.mjs` and its test) |
| Docs fence gate | `pnpm -r build && node tools/check-doc-fences.mjs` |

The fence gate compiles the ```ts in `docs/` and the package READMEs against the built packages. A fence opts out by declaring itself: ```ts sketch is not compiled and is counted out loud; ```ts verbatim is asserted to appear byte-for-byte in the file its `// from:` marker names.

A **separate workflow**, `desktop-install-smoke.yml` (`Desktop install smoke`), runs when `packages/desktop`, `sdk`, `cli`, `computer-use`, `pnpm-lock.yaml` or `scripts/kernel` change. It builds the unsigned installer the way `desktop-release.yml` does, installs it silently on fresh Windows machines (a plain account and a local account named with a space and Turkish letters) and starts the installed app. It is not in `ci.yml`, so it is outside the gate parity and the validated-tree record; a change to the packed app is not done until it is green.

| Install smoke step | Run it locally |
|---|---|
| Installer installs, the app starts and logs `window_shown`, `cli_started` and `engine_ready`, uninstall is clean | Windows only: `powershell.exe -File packages/desktop/scripts/install-smoke.ps1 -Installer <Namzu-Setup-x.exe> -Out <dir>` in a throwaway Windows user or Sandbox; otherwise dispatch the workflow |

**Why the short list is not enough.** A job stops at its first failing step, and every step after it is reported `skipped`, not `failure`. Green on lint, typecheck, build and test establishes four steps and nothing about the rest.

**A worktree is not a working checkout until `pnpm install && pnpm -r build` has run in it.** Several gates read build output, and they name the source when they fail. `pnpm lint` checks each package's whole source tree, never your diff: check `git diff --name-only origin/main...HEAD` before you accept a hit as yours.
</ci_gates>

## Documentation

`docs/` is an [OKF v0.2](https://github.com/GoogleCloudPlatform/knowledge-catalog/blob/main/okf/SPEC.md) knowledge bundle, and `pnpm docs:check` enforces exactly the spec's conformance rules:

- Every page other than `index.md` and `log.md` is a **concept**: YAML frontmatter with a non-empty `type`. Recommended: `title`, `description`, `resource` (the code the page describes), `tags`.
- `docs/index.md` carries only `okf_version: "0.2"`. Every other `index.md` carries no frontmatter and lists its directory as `* [Title](file.md) - description`. Add a page to its directory's index when you add the page.
- `docs/log.md` is the update history, newest date first, `## YYYY-MM-DD` headings, one bullet per change with a leading bold word (`**Creation**`, `**Update**`, `**Deprecation**`). Write the entry in the same commit as the change.
- `docs/log.md` merges by union (`.gitattributes`), so concurrent branches that each add a bullet under the same date heading land both bullets with no conflict; a reviewer should still check that the date headings stayed newest-first after a merge, since the union driver only keeps lines, it does not reorder them.
- Trust is frontmatter, not prose. `generated: { by, at }` says who produced the content and when; `verified: [{ by, at }]` says who confirmed it against its sources. Actors are `human:<id>`, `process:<id>`, or `<producer>/<version>`. Omit `verified` rather than guess it: absent reads honestly as unverified.
- `status` is `draft`, `stable` (the default) or `deprecated`. Set `stale_after` when a page has a known expiry.

A change to a public surface (an exported symbol, a CLI flag, a config key, a wire shape) updates the page that describes it in the same commit, or creates one. Documentation that describes code which no longer exists is a defect, not a backlog.

## Working flow

1. Read the neighbouring code, and the page in `docs/` that describes it if one exists, before a non-trivial change.
2. After implementation: `pnpm typecheck && pnpm lint && pnpm test`, then the rest of the `<ci_gates>` table before pushing.
3. A change to a publishable package adds a `.changeset/<slug>.md`. A change to a public surface updates `docs/` and `docs/log.md`.
4. Commit when a change is coherent. Uncommitted work is the only kind that has ever been lost here.

## Hard rules

<git_identity>
Required author: `bahadirarda <bahadirarda@users.noreply.github.com>`. Verify `git config --show-origin user.email` before any commit. Identity contamination has previously required filter-branch remediation.
</git_identity>

<commit_format>
Conventional Commits: `<type>(<scope>): <subject>`, types `feat|fix|refactor|docs|test|chore|build|ci|perf`, scope the package or area. No AI co-author trailers.
</commit_format>

<releases>
Releases are driven by [Changesets](https://github.com/changesets/changesets). Every PR that touches a publishable package adds a `.changeset/<slug>.md` declaring bump intent; on merge to `main`, `changesets/action@v1` opens a "chore(release): version packages" PR; merging that PR publishes every bumped package to npm via `pnpm changeset publish` under `.github/workflows/release.yml`. Never hand-edit `package.json#version`, never `npm unpublish`, and never run `npm publish` yourself: releases go through changesets. When GitHub Actions cannot run, `pnpm release local` (npm) and `pnpm release desktop` (the installer) are the only allowed manual path. They run the same checks as the workflows and refuse on the first that fails; run them only with the owner's go for that specific release. See `docs/cli/releasing.md`.

**Bump intent is a claim about the consumer, not about effort.** [SemVer rule 8](https://semver.org/) admits no exception: `major` for *any* backward-incompatible change to the public API — a removed or renamed export, a narrowed union, a changed default, a widened peer range. Rewriting the whole kernel without touching the public surface is `patch`. An additive public field or export is `minor`; a changed default or a removed export is `major`.

**Deprecate before you remove.** Renaming an exported identifier ⇒ ship the new name plus the old one marked `@deprecated` in a `minor`, remove the old name in a later `major`. Removing a declaration that provably does nothing may go straight to `major`; say so in the changeset. Changing a default ⇒ `major`, naming the value that changed and what a caller does to keep the old behaviour.

A changeset body is read by a stranger deciding whether to take the upgrade. Name what breaks and what to do about it, not what the work was.

**A version PR is a snapshot.** Before merging `chore(release): version packages`, every changeset file present on `main` must appear in that PR's deleted files; otherwise the publish step sees pending changesets and opens a fresh version PR instead of publishing.

**A green release run is not a publish.** Confirming a release means asking the registry: `npm view <pkg> version`.

**The Desktop app's number moves in small steps.** `@namzu/desktop` is private and is released by hand (`desktop-release.yml`). Its number is what a person reads in About, so it says how finished the app is, not what changed in an interface. A changeset for it declares `patch`, whatever the change; a `minor` or a `major` for the app is the owner's decision, made in so many words. The updater never installs a lower number, so the number cannot go below the newest released installer.
</releases>

<workflow_safety>
- Never push without explicit user approval. Approval for one push does not extend to the next.
- Never run destructive ops (`git reset --hard`, `git push --force`, `rm -rf`, `npm unpublish`) without explicit approval.
- Never skip hooks or checks (`--no-verify`, `--no-gpg-sign`) unless the user explicitly asks.
- File-scoped operations (lint, unit tests) may run freely. Risky operations (installs, pushes, infrastructure changes) require approval.
- Stage explicit paths. Never `git add -A` or `git add .`.
- Never check out a branch in a worktree you did not create; git carries the occupant's uncommitted files across the switch. If you need another branch, create your own directory.
</workflow_safety>
