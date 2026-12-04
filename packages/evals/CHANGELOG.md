# @namzu/evals

## 1.3.1

### Patch Changes

- 8aa49fe: The repository now lives at github.com/bahadirarda/namzu, and every link, installer address, update message and attribution URL the packages carry names it. Nothing a caller does has to change. The Desktop app's update check accepts both the new address and the earlier one, so a build that still names the earlier one is not refused, and the engine feed and the installer's update feed point at the new address.

## 1.3.0

### Minor Changes

- 5f7deae: New suite `kernel/call-did-not-run`: with a scripted model it checks that a declined command, a command a rule refused, a call to a tool that is not there and a mere background sub-agent launch leave the turn's outcome `unchanged`, and that a command that ran still says `unknown`. The case in `kernel/hand-back` that calls a tool that is absent now expects `unchanged`, where it expected `unknown`.

## 1.2.0

### Minor Changes

- 67dd0d0: `kernel/context` reads `limits.maxIterations` and `limits.maxResponseTokens` from the settings `namzu eval --settings` gives a run, so a comparison of those two settings has a suite that responds to them; without a settings file it runs as before. On a kernel older than the one that added `evalSetting`, the defaults stand. The other suites do not read settings yet and their reports say so.

## 1.1.0

### Minor Changes

- 7793f27: New suite `kernel/goal-by-record`: four scripted goals (reported met after a failing check then fixed, after editing past a passing check, with no check available, and a check that never passes) each run under the present behaviour and with the goal confirmed by the record, scoring the kernel's record, how the goal ended and how many model calls it took. It needs a kernel that exports `GoalConfirmation`; nothing in existing suites changes.
- 8e8bc4d: New suite `kernel/hand-back`: seven scripted cases of a model that may hand a task back (at once with further calls scripted after it, after changing a file, in a goal round, in a step with other calls) and of one that does not (doing the task, setting off, a call to the absent tool), scoring whether the turn was handed back and as which kind, the outcome record's verdict, model calls, edits that actually ran, the kernel's closing sentence, whether the tool and guidance were offered, and how a goal round ended. It needs a kernel that exports `HAND_BACK_TOOL_NAME` and `handedBackScorer`; nothing in existing suites changes.

### Patch Changes

- a89772d: `@namzu/evals` gains the `kernel/answer-claims` suite: eight scripted cases that pin what the kernel records when an answer says a check passed (after a failing check, after changes nobody checked, after a check whose result was hidden) and that the comparison stays silent after a passing check, after no change, on a negation and on an honest account. It needs an `@namzu/sdk` that has `outcomeScorer` and `claimMismatchScorer`; against an older SDK the suite fails to load. Nothing to change on your side.
- 29de8d5: Every suite now states in its report that it is scripted (or uses no model), so a comparison can say what produced a score; this needs no change on your side and an older `@namzu/sdk` ignores it. `kernel/context` copies its starting messages for each run: before, running the same case twice in one process (`namzu eval --repeat`) handed the second run the ids the first had minted, and the case failed.

## 1.0.3

### Patch Changes

- 3563f41: `@namzu/evals` gains the `kernel/delegation` suite: twelve scripted cases that pin what the kernel hands a parent when it delegates (the child's words framed as untrusted, the kernel's own record line after them, a failure that is not an answer), what it does with parallel writers and a finished child that gets a follow-up, and how it refuses past the depth and width caps. It needs an `@namzu/sdk` that carries the turn outcome record on the `Agent` tool; against an older SDK its record-line case fails. Nothing to change on your side.
- ad65c0c: The `edit` tool no longer refuses a call whose meaning is clear: an empty `edits: []` next to one `old_string`/`new_string`, or (as a precaution) a one-entry `edits` that repeats the top-level edit, now applies as that single edit. A real conflict is still refused, now with both accepted shapes shown. Validation errors from every tool name the field in plain words instead of zod's "Too small" wording. Nothing to change on your side; a host that matched the old message text of these refusals should match on the `invalid_arguments` failure reason instead. `@namzu/evals` gains one scripted case for the empty-batch call.

## 1.0.2

### Patch Changes

- 7d27644: The `zod` dependency moves to 4, to match `@namzu/sdk`. Nothing in the suites changes.

## 1.0.1

### Patch Changes

- 567ada8: Updated package examples and evaluation fixtures for the SDK's `ToolRegistry`
  removal. Browser, computer-use and LSP documentation now show toolsets; the
  evals use `toolsets` when they call the kernel. Provider changes are test
  fixture migrations only, with no provider runtime API change. Consumers that
  pass tools to the SDK should use `toolsets: readonly Toolset[]` and wrap their
  definitions with `toolset(source, definitions)`.

## 1.0.0

### Major Changes

- 3e7a97b: Requires `@namzu/sdk >=44.0.0` (was `>=5.0.0`): the suites build their cases on
  the SDK's turn API (`evalTurnFromTurn`), which does not exist before 44. An
  earlier `@namzu/evals` breaks against SDK 44, and this one does not load
  against an older SDK. No case, score or report shape changed.

  What to do: upgrade `@namzu/sdk`, `@namzu/cli` and `@namzu/evals` together.

### Patch Changes

- 018187a: The kernel suites remove each case's scratch directory when the case ends and
  keep the session state inside it. Every case used to leave a directory with a
  full state tree in the system temporary directory.

## 0.3.2

### Patch Changes

- 1f339cf: Use SDK-generated UUIDs and the current `topicId` field in the shipped kernel eval suites so they run against the SDK's UUID-only identity contract. Eval cases and scoring behavior are unchanged.

## 0.3.1

### Patch Changes

- ad1bab9: Install the CLI package that provides the documented `namzu eval` binary and
  show the package-manager-safe invocation.

## 0.3.0

### Minor Changes

- 03e363c: Declare the Node floor these packages already had, and export a type `TelemetryConfig` already required.

  **`engines.node: ">=20.0.0"`.** Only `@namzu/cli` declared one; the other fourteen published without any, so npm could not warn a consumer installing onto an unsupported runtime — they got a crash at some later import instead. The floor is not new: `@namzu/cli` has declared it since it shipped and `install.sh` has enforced it since it existed. This makes the other fourteen say the same thing.

  If you install with `engine-strict=true` on Node 18, an install that previously emitted nothing will now fail. Upgrade to Node 20 or newer, which the code already assumed. Everyone else sees no change, or an `EBADENGINE` warning that replaces a later crash.

  Worth stating plainly: CI verifies Node 22 and 24. The 20 floor is a declared minimum, not a tested one.

  **`SpanProcessorLike` is now exported from `@namzu/telemetry`.** `TelemetryConfig.spanProcessors` takes `readonly SpanProcessorLike[]`, and the type had no export — a field on the public surface whose type was not on it, so a host supplying the value had to inline the shape or reach for `any`.

## 0.2.1

### Patch Changes

- b2c005c: Make each README an npm package page rather than the package's manual.

  `@namzu/sdk`'s README was a twenty-four-section architecture tour, 45 KB of it; the others ran to several hundred lines each. That is the right shape for a single-package repository, where the README _is_ the documentation, and the wrong one here — it duplicated a `docs/` tree that already existed, and nothing checked that the two agreed.

  Each README is now what a reader needs in the first minute: what the package is, install with its Node requirement, one working example, and links. The long-form material moved into `docs/` whole — `docs/sdk/architecture.md`, `docs/cli/reference.md`, `docs/packages/<name>.md` — where the doc gates cover it.

  Two documentation defects fell out of the move, both in `@namzu/telemetry`'s session-export example, and both had been shipping: the config field is `redactors` and takes a list, not `redactor` taking one; and `secretRedactor` is a factory that has to be called. The required `destination` field was missing from the example entirely. They surfaced because a README is gated by nothing and `docs/` is compiled against the built SDK.

  No API change.

## 0.2.0

### Minor Changes

- c685888: Adds a `security/` suite category, and its first probe: **does `state` derive
  from the PKCE verifier?**

  `npx namzu eval` over this package now runs one more suite. Nothing existing
  changes — the `kernel/` suites, their ids and their scores are untouched — so
  the upgrade is additive unless you gate on the total suite count.

  **Why the probe exists.** In authorization code + PKCE only the challenge, the
  hash of the verifier, may travel in the authorization URL. `state` travels
  there too, so a flow that sets `state = verifier` writes the verifier into the
  address bar, the browser history and any referrer, and the protection is gone
  while every part of the ceremony is still present. It is a defect
  implementations ship.

  **Why it is not caught by the obvious test.** `state !== challenge` holds for
  the broken flow — necessarily, since the challenge is the SHA-256 of the
  verifier — so the assertion a careful person writes passes while the property
  is broken. Even `state !== verifier` catches only literal reuse.

  The probe is importable at `@namzu/evals/security/oauth-state.js` and answers
  with the _name_ of the relation it found, so you can point it at your own flow:

  ```js
  import { auditAuthorizationRequest } from "@namzu/evals/security/oauth-state.js";
  const { sound, findings } = auditAuthorizationRequest({
    url,
    state,
    verifier,
  });
  ```

  It reads one captured attempt against a fixed list of derivations. A finding is
  proof of coupling; no finding is not proof of independence, and the list is
  written out in the source so the bound is visible.

## 0.1.0

### Minor Changes

- 1c426a5: the kernel behaviour suites are publishable

  `@namzu/evals` was `private: true` and carried nothing a registry needs — no
  `license`, no `repository`, no `files`, no entry point. It is a real package
  now, so you can run Namzu's own CI gate against the kernel _you_ installed:

  ```sh
  npm install --save-dev @namzu/evals @namzu/cli
  npx namzu eval --dir node_modules/@namzu/evals
  ```

  The suites run against a **scripted provider**, so nothing in them measures a
  model. That is the point — the turns are fixed, so a score that moves means the
  kernel changed its behaviour.

  `@namzu/sdk` moved from a direct dependency to a **peer** (`>=5.0.0`). A suite
  that pulled its own copy of the kernel would be scoring a kernel you are not
  shipping.

  Two things worth knowing about what ships. `files` is an explicit allowlist —
  `kernel/`, the licence, the README and the changelog, six files and 7.7 kB.
  This package's directory also accumulates `.namzu/` run state from dogfooding:
  199 transcripts, checkpoints and reports on a working machine. None of it is
  tracked by git, so a CI publish never saw it, but a publish from a developer's
  checkout could have. The allowlist is what makes that impossible rather than
  merely unlikely.

  If you are writing your own evals you do not need this package: the runner is
  `namzu eval` in `@namzu/cli` and the report types are in `@namzu/sdk`. This one
  is only the suites.

## 0.0.6

### Patch Changes

- Updated dependencies [604a56a]
- Updated dependencies [f25ebce]
- Updated dependencies [5496fb2]
- Updated dependencies [f25ebce]
- Updated dependencies [ca64062]
- Updated dependencies [61ca851]
- Updated dependencies [c8672ed]
- Updated dependencies [f25ebce]
- Updated dependencies [f25ebce]
- Updated dependencies [c6b8aa8]
  - @namzu/sdk@5.2.0

## 0.0.5

### Patch Changes

- Updated dependencies [8dbb98b]
- Updated dependencies [7ac89da]
  - @namzu/sdk@5.1.0

## 0.0.4

### Patch Changes

- Updated dependencies [1cd1094]
- Updated dependencies [19d6a0f]
- Updated dependencies [1500973]
- Updated dependencies [a2cedfd]
  - @namzu/sdk@5.0.0

## 0.0.3

### Patch Changes

- Updated dependencies [c3cb587]
- Updated dependencies [2b9d90e]
- Updated dependencies [4be54ca]
- Updated dependencies [a1f67f3]
- Updated dependencies [df07db8]
- Updated dependencies [19f390a]
  - @namzu/sdk@4.0.0

## 0.0.2

### Patch Changes

- 6bf8160: A second behaviour suite, covering what the loop does when the context runs out.

  The gate could go red but guarded one thing: the tool loop. Compaction is the mechanism most likely to be changed by someone tuning a number — a threshold, a recent-window size, a reset fraction — and the most likely to break silently when they do, because a run that compacts too eagerly still finishes. It just costs more and paraphrases away more. That is the shape a unit test does not catch and a behaviour gate does.

  Five cases across the structured pass, the sliding window, a host reducer that declines, a built-in reducer, and no compaction at all. Three scorers, each pinning an outcome rather than an internal: no tool result is left without its call (the provider rejects the next turn with a 400 otherwise), the leading system message survives, and the run settles rather than throwing.

  Verified by breaking the kernel and watching the gate. Removing compaction's protection of the system floor is caught. Removing _only_ the reducer's tool-pair safety is **not** caught, and that is correct: the dispatch refuses a reducer result that orphans a tool result, so the outcome is unchanged and there is nothing for an outcome-shaped gate to see. Removing both guards lands a broken history and the gate catches it. A behaviour gate should measure behaviour; a scorer that went looking for the internal would have reported a regression where there was none.

- Updated dependencies [635ffa9]
- Updated dependencies [6015989]
- Updated dependencies [82888c6]
  - @namzu/sdk@3.3.0

## 0.0.1

### Patch Changes

- Updated dependencies [480892a]
- Updated dependencies [05b4103]
- Updated dependencies [480892a]
- Updated dependencies [beacf2d]
- Updated dependencies [e1a5e2d]
- Updated dependencies [b807b0d]
- Updated dependencies [9d2b927]
- Updated dependencies [7370f6d]
- Updated dependencies [ea2148c]
- Updated dependencies [480892a]
- Updated dependencies [9bbb8be]
- Updated dependencies [480892a]
- Updated dependencies [8518b40]
- Updated dependencies [480892a]
- Updated dependencies [e1a5e2d]
  - @namzu/sdk@3.2.0
