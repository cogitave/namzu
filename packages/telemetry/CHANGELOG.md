# @namzu/telemetry

## 3.2.1

### Patch Changes

- 8aa49fe: The repository now lives at github.com/bahadirarda/namzu, and every link, installer address, update message and attribution URL the packages carry names it. Nothing a caller does has to change. The Desktop app's update check accepts both the new address and the earlier one, so a build that still names the earlier one is not refused, and the engine feed and the installer's update feed point at the new address.

## 3.2.0

### Minor Changes

- 335c305: `TelemetryConfig` gains `genAiAttributes` (default `true`). With a `@namzu/sdk` that writes them, the kernel's spans carry the OpenTelemetry GenAI convention names (version 1.41.1) beside their own; set `genAiAttributes: false` to leave those names and the schema URL off, for a backend that bills by attribute. An older `@namzu/sdk` inside the peer range ignores the setting and writes none. Existing attribute names are untouched.

## 3.1.0

### Minor Changes

- eae3908: Run headless `--no-session-persistence` turns against an in-memory session log instead of writing a conversation and deleting it later. A crash or signal no longer leaves that run's transcript behind. Resumed history is read without updating its source or creating a durable fork. Stateless JSON runs no longer open the persistent conversation store, and accept the flag explicitly; combining it with `--session` is refused so keyed history is not silently lost. Other project state and explicitly configured exports are unaffected.

  Choose trace and metric exporters independently with `OTEL_TRACES_EXPORTER` and `OTEL_METRICS_EXPORTER`: `none` disables only that signal, and `console` redirects only that signal. Embedders can use the new optional `traceExporterType` and `metricExporterType` overrides; existing `exporterType` remains their fallback. Both pipelines drain on shutdown even when one fails. General and signal-specific OTLP protocol settings select the shipped `http/json` transport; unsupported `grpc` or `http/protobuf` requests are reported rather than silently substituted.

## 3.0.0

### Major Changes

- 3e7a97b: Requires `@namzu/sdk >=44.0.0` (was `>=1.0.0`), and the span, metric and
  attribute names the kernel emits changed with it. Dashboards, alerts and
  queries that filter on the old names stop matching.

  - `agentRunSpanName` (from `@namzu/telemetry/attributes`) is
    `agentTurnSpanName`, and the span it names is `namzu.agent.turn <name>`
    (was `namzu.agent.run <name>`).
  - The histogram `namzu.run.duration` is `namzu.turn.duration`.
  - The attributes `namzu.run.id`, `namzu.run.status` and `namzu.run.parent_id`
    (`NAMZU.RUN_ID`, `NAMZU.RUN_STATUS`, `NAMZU.RUN_PARENT_ID`) are removed.
    Spans carry `namzu.turn.id` (`NAMZU.TURN_ID`), `namzu.turn.status`
    (`NAMZU.TURN_STATUS`) and, on a child session, `namzu.session.parent_id`
    (`NAMZU.SESSION_PARENT_ID`).
  - Every span the kernel opens for a turn — the turn's root span, each
    `namzu.agent.iteration` span, each `chat <model>` span and each
    `namzu.tool.execute` span — now carries `gen_ai.conversation.id`
    (`GENAI.CONVERSATION_ID`), set to the Namzu session id, and `namzu.turn.id`,
    so one conversation's turns group together and any span finds its turn. A
    tool a host calls directly, outside a turn, gets them only when its
    `ToolContext` names a session and a turn.
  - Session export forwards the SDK's renamed events: `turn_*` instead of
    `run_*` and `child_session_*` instead of `subsession_*`, each with
    `sessionId` and, inside a turn, `turnId` instead of `runId`.

  What to do: upgrade both packages together, then replace `namzu.run.*` with
  `namzu.turn.*` (and `namzu.run.parent_id` with `namzu.session.parent_id`) in
  every dashboard and query.

## 2.2.1

### Patch Changes

- 8d5223b: Nothing a consumer installs or calls changes, and that is the whole of this
  release. `vitest` moves from `^3.2.6` to `^4.1.11` in the `devDependencies` of
  all nineteen packages that declared it, and `@vitest/coverage-v8` moves with it
  in `@namzu/sdk`. Every occurrence is a devDependency — checked, not assumed —
  so `dependencies`, `peerDependencies`, exports, types, defaults and the wire
  shape are untouched, and the published tarballs differ from the previous
  release only in `package.json#devDependencies`.

  The reason is a security fix with no 3.x backport. `GHSA-82fw-gwwq-j7x9`
  ("Path Traversal / Arbitrary File Read via `@vitest/mocker` Redirect Mock")
  covers `vitest` and `@vitest/mocker` from `2.1.0` up to `4.1.11`, so `^3.2.6`
  can only be resolved by leaving the 3.x line. `4.1.11` is the first patched
  release and is what the lockfile now resolves for both.

  What this costs anyone who works on the repository rather than with it: the
  upgrade was not a version bump. Vitest 4 changed test discovery, coverage
  configuration, mock construction and reporter output, and each of those broke
  something here that had to be migrated rather than worked around. Those fixes
  are all under `__tests__/`, `vitest.config.ts` files and `scripts/`, none of
  which is published, which is why this is a patch and not a major.

  You do not need to do anything. If you pin `vitest` yourself to run this
  project's own suites, note that the config files it ships are now written for
  `>= 4.1.11` and will not run under 3.x.

## 2.2.0

### Minor Changes

- 03e363c: Declare the Node floor these packages already had, and export a type `TelemetryConfig` already required.

  **`engines.node: ">=20.0.0"`.** Only `@namzu/cli` declared one; the other fourteen published without any, so npm could not warn a consumer installing onto an unsupported runtime — they got a crash at some later import instead. The floor is not new: `@namzu/cli` has declared it since it shipped and `install.sh` has enforced it since it existed. This makes the other fourteen say the same thing.

  If you install with `engine-strict=true` on Node 18, an install that previously emitted nothing will now fail. Upgrade to Node 20 or newer, which the code already assumed. Everyone else sees no change, or an `EBADENGINE` warning that replaces a later crash.

  Worth stating plainly: CI verifies Node 22 and 24. The 20 floor is a declared minimum, not a tested one.

  **`SpanProcessorLike` is now exported from `@namzu/telemetry`.** `TelemetryConfig.spanProcessors` takes `readonly SpanProcessorLike[]`, and the type had no export — a field on the public surface whose type was not on it, so a host supplying the value had to inline the shape or reach for `any`.

## 2.1.1

### Patch Changes

- b2c005c: Make each README an npm package page rather than the package's manual.

  `@namzu/sdk`'s README was a twenty-four-section architecture tour, 45 KB of it; the others ran to several hundred lines each. That is the right shape for a single-package repository, where the README _is_ the documentation, and the wrong one here — it duplicated a `docs/` tree that already existed, and nothing checked that the two agreed.

  Each README is now what a reader needs in the first minute: what the package is, install with its Node requirement, one working example, and links. The long-form material moved into `docs/` whole — `docs/sdk/architecture.md`, `docs/cli/reference.md`, `docs/packages/<name>.md` — where the doc gates cover it.

  Two documentation defects fell out of the move, both in `@namzu/telemetry`'s session-export example, and both had been shipping: the config field is `redactors` and takes a list, not `redactor` taking one; and `secretRedactor` is a factory that has to be called. The required `destination` field was missing from the example entirely. They surfaced because a README is gated by nothing and `docs/` is compiled against the built SDK.

  No API change.

## 2.1.0

### Minor Changes

- dbd9d3b: `@namzu/telemetry` gains a session export seam: a run's own events, through an ordered redaction chain, to a sink you supply — with one sentence a host can show a user before any of it leaves the machine.

  Spans and metrics describe the agent's execution. They are deliberately not a mirror of the conversation, so an operator who wanted to hand a session to support had no seam at all: they would instrument the store by hand, with no redaction extension point and nothing to disclose.

  New exports: `createSessionExportListener`, `describeSessionExport`, `secretRedactor`, `CONTENT_BEARING_EVENT_TYPES`, and the `SessionExportSink` / `SessionExportRedactor` / `SessionExportRecord` / `SessionExportConfig` / `SessionExportListener` types. The listener is assignable to the SDK's `RunEventListener`, so it attaches to `query({ onEvent })` with no new hook. The record wraps `RunEvent` verbatim rather than flattening it into an export-shaped copy — a second definition of every event in the kernel is one that can drift, and the drifted one would be what an operator reads during an incident.

  **A redactor may refuse, and a refusal never falls open.** Returning `null` drops the record and stops the chain; a redactor that THROWS also drops it, and the un-redacted record is never emitted as a fallback. The exception does not escape into the run either. `emit` is fire-and-forget, so a slow destination cannot stall a turn, and a throwing sink is counted apart from a refusing redactor — "the redactor refused" and "the collector is down" send an operator to different places.

  **The disclosure cannot disagree with the filter.** `describeSessionExport` names the destination, the event types, the redactor count, and whether conversation text is included — and that last one is derived from `eventTypes` rather than declared beside them. It returns a distinct sentence when export is off, because one that read the same in both states would tell a user nothing.

  In `@namzu/cli`: a `telemetry.sessionExport` config block (`destination`, `eventTypes`, `redactors`), the disclosure emitted at boot under `namzu.telemetry.status`, and a `telemetry.session-export` doctor row that names the destination and the redactor count.

  Two refusals rather than degradations. If `sessionExport` is configured and `@namzu/telemetry` is not installed, the run does not start — continuing would mean the session happens and the record the operator was counting on does not exist. And a malformed `sessionExport` block is dropped whole rather than field by field, because a mistyped `redactors` read leniently would leave export ON with redaction silently OFF; dropping it makes the boot line read "off", which is visible.

  Omitting `redactors` installs the shipped `secrets` redactor. Turning redaction off takes an explicit `[]`.

## 2.0.1

### Patch Changes

- 48d9d67: Published tarballs no longer contain test files.

  `files: ["dist", "src", ...]` reads as "the build output and the sources" and
  means "everything the compiler emitted and everything in the tree", so every
  compiled test, its declaration, and both source maps shipped to the registry —
  and for the twelve packages that also ship `src`, the raw test sources went with
  them.

  Measured on the versions currently published:

  | package      | files       | of which tests | unpacked           |
  | ------------ | ----------- | -------------- | ------------------ |
  | `@namzu/sdk` | 3879 → 2239 | 1640 (42%)     | 12.73 MB → 6.81 MB |
  | `@namzu/cli` | 462 → 282   | 180 (39%)      | 1.21 MB → 0.73 MB  |

  Nothing you can import changes. Every package restricts `exports` to `"."`, so
  Node refused a deep subpath into those files already — they were weight in the
  tarball and nothing else. Hence `patch`: there is no consumer-visible surface
  here, only less to download.

  The exclusions are at the packaging layer, not the compiler. Adding `exclude`
  to `tsconfig.json` would have kept tests out of `dist` and also dropped them
  from `tsc --noEmit`, silently ending type-checking of the entire test suite —
  trading a packaging defect for a much worse one.

## 2.0.0

### Major Changes

- 935b8f3: Lift the dependency floor to versions without published advisories

  Eighty-two open advisories collapsed to a handful of real decisions, because most of them were the same package reached through one path.

  The telemetry exporters carried a serialization library with twenty-four advisories against it, two of them critical. The exporters move from the 0.57 line to 0.221, and the stable packages beside them from 1.x to 2.x — a major bump for this package, since a consumer pinning the older peers must move with it.

  The two vendor driver SDKs move to their current releases, closing the advisories that came with them.

  The test runner accounted for fourteen critical advisories on its own. It is a development dependency and never reaches a published artifact, but it runs in CI against the repository's own contents, so it moves to the first patched release rather than being waved through as out-of-scope.

### Minor Changes

- 935b8f3: Retry works on a wrapped error, and the runtime actually emits metrics.

  **Every error signal is now read across the whole cause chain.** It was read
  off the error handed in, so one layer of wrapping hid it — and wrapping is
  the normal case, not an edge one: a vendor SDK wraps its transport error and
  the runtime wraps again on the way out. A rate limit wrapped **once**
  classified as `unknown`, which is treated as non-retryable, so the retry
  policy was dead for every failure that was not the outermost throwable. A
  socket reset two levels down was likewise unknown — the one class of failure
  where retrying is almost always right.

  Status, transport errno, `Retry-After`, and message text are all searched
  along the chain now, outermost first, with a `seen` set so a cause cycle
  (easy to build by accident when errors are re-wrapped in a retry loop)
  terminates instead of hanging. Precedence is unchanged — status, then errno,
  then message — and an unwrapped error classifies exactly as before.

  **The runtime emitted spans and not one measurement.** Metrics lived in a
  bag a host was expected to construct, and nothing in the workspace ever
  constructed one. Worse, the bag bound its instruments eagerly, so one built
  before `registerTelemetry()` captured the no-op meter and discarded every
  write for the rest of its life — silently, forever, from a line of call
  order.

  - The instruments now live beside the code that records them, and the
    runtime records token usage and model latency per call, tool outcomes per
    call, and run duration per run.
  - Instruments resolve **lazily** and re-resolve when a real provider is
    installed, so registration order no longer decides whether anything is
    measured.
  - One token metric split by `gen_ai.token.type`, not two under two names
    with the second invented — a dashboard aggregating the conventional name
    was getting input tokens only and under-reporting usage by roughly half.
  - Cache reads and writes are recorded as their own token types. They bill
    differently, so a total that hides them cannot explain a bill.
  - Tool calls carry an error type, so a broken tool can be told apart from
    one whose input the model keeps getting wrong.
  - `createPlatformMetrics()` still works and now delegates to the same
    instruments, so host and runtime measurements aggregate instead of
    describing the same events under two names.

- 935b8f3: `registerTelemetry` accepts host-supplied span processors.

  The tracing SDK used to let a host attach a processor to an already registered provider, and takes them only at construction now — so a host that wants its own export path (a test collector, a second destination, a redaction stage) had no way in at all. `spanProcessors` is that way in. They are installed ahead of whatever `exporterType` selects, so they still see spans under `exporterType: 'none'`, which suppresses the exporter rather than the pipeline.

  This is what the consumer-install smoke fixture needed: it attaches an in-memory exporter to prove the span pipeline wires up end to end, and the call it used to make no longer exists.

### Patch Changes

- 935b8f3: Retire the declarations that promised behaviour nothing implemented, and implement the ones worth keeping.

  Seven fields were declared on exported types and read by nothing. Each was a contract a host could satisfy and get no result from — the worst kind of gap, because the only signal is that nothing happens.

  **Implemented**

  - `maxToolContentBytes` capped the rich channel of a tool result, and no caller could set it: `ToolingBootstrapConfig` had no such field, so the cap was always `0` and the capping branch was unreachable. It is now settable on `ReactiveAgentConfig` and on query params, and reaches the executor through the same chain `maxToolOutputChars` already had.
  - `AdvisoryResult.warnings` and `.decisions` had two consumers each — the advisory phase folds decisions into working state so they survive compaction, and renders warnings back to the executing agent — and no producer at all. Advisors are now told the convention their answer is read with, and `parseAdvisoryResponse` lifts `<warnings>` / `<decisions>` blocks out of the prose. The contract is appended to a host-written prompt and a persona-assembled one too, not only the default; an advisor never told the convention would have had its warnings silently discarded.
  - `AdvisoryBudget.maxCostPerRun` is enforced before each call against real accumulated spend, and `maxTokensPerCall` clamps the advisor's own response ceiling. Cost is now computed from a new optional `AdvisorDefinition.pricing`, and a run that sets a cost cap over unpriced advisors is **refused at construction** rather than left with a cap that could never be reached.

  **Removed** — declared, never read, and not worth building:

  - `AdvisoryBudget.maxCallsPerSession` and `maxCostPerSession`: the advisory stack is built once per run, so no accumulator outlived one and a per-session cap could only ever be decoration. `maxCostPerCall` went with them — a per-call cap can only be checked after the spend, which is a log line, not a budget.
  - `AdvisoryResult.plan`, `.modelSuggestion`, `.toolGuidance`: no producer and no consumer.
  - `ToolsetDefinition.toolPolicies`: stored on the toolset and never consulted, so a per-tool `{ enabled: false }` override was inert.
  - `SandboxConfig.cleanupOnDestroy`: defaulted to `true` and read by nothing; `destroy()` removes unconditionally either way.
  - `StructuredOutputConfig.enforceToolChoice`: documented a tool-choice mechanism no code implemented.
  - `RuntimeConfig.promptCache`: caching is unconditional at both model calls, and no surface accepts a `RuntimeConfig`, so nothing could set it even in principle.

  Also ports the telemetry provider to the current tracing API — `Resource` became a type with a factory, and span processors moved to the provider constructor — and lifts a run deadline inside the long-document flow test that aborted the run at 5s and read as a broken flow rather than a busy machine.

- 935b8f3: Four places where namzu knew something and told no one.

  **A backoff is now visible.** `withProviderRetry` logged and slept. There
  was no run event, no wire event, and — worse than that — the sole
  production call site never passed a logger, and every warn in the decorator
  is guarded behind it, so the log lines were dead code too. A run could sit
  silent for the better part of a minute between `iteration_started` and the
  next event, or up to the 60s server-directed cap, with no signal and no
  keepalive: a backoff was indistinguishable from a hang, and a host's
  watchdog would cancel a run that was about to succeed.

  A `provider_retry` run event now carries the attempt, the ceiling, the
  delay, the classified code and whether the server asked for it, mapped to
  `provider.retry` on the SSE wire and to a `running` status update over A2A.
  It is emitted **before** the sleep, so the delay it names is still ahead —
  which is also why it rides the stream as a delta-less chunk rather than an
  out-of-band callback: the consumer is blocked inside the provider's
  iterator, so a callback could not reach it until the wait was already over.
  The omission was never principled; `tool_progress` exists to answer "is it
  still working?" and the wire contract justifies the reasoning events on
  exactly the same grounds.

  **Two latency measurements that could not be recovered from the data.**
  `gen_ai.client.time_to_first_token` is recorded at the first delta of any
  kind. namzu streams, so perceived latency is dominated by that number, and
  the one existing latency histogram measures the whole request — it cannot
  tell a fast-first-token long generation from a stalled one, and no host
  could reconstruct the difference in any form.
  `gen_ai.tool.call.duration` records what the executor has measured since
  its first version: the value was already in scope one frame above the call
  site, emitted per call on `tool_completed`, and had no instrument. It
  carries the same attributes as the tool-call counter, so "which tool is
  slow" and "which tool fails" are one query rather than two that cannot be
  joined.

  **`run_failed` carries the classification it always had.** The event was a
  bare string, and the run boundary flattened the throwable into it,
  discarding `code`, `status`, `retryAfterMs`, `retryable`, `details` and the
  cause chain. This was never a missing taxonomy: the provider-boundary
  classifier already walks all of that, so a fully-populated error arrived at
  the boundary and was thrown away one line later — and `toPlatformError`,
  the projection written for exactly this, had no callers outside its own
  test. `run_failed` now carries `failure` alongside `error`; the A2A bridge
  sends it as event metadata (a peer deciding whether to retry needs the
  flag, not prose to pattern-match) and the CLI prefixes the code. Nothing
  had to change at the hundreds of `throw` sites.

  Not fixed, and worth naming: the advisory `on_error` trigger still
  substring-matches. Its input is tool output from the message history, which
  has no structured code to preserve — that needs a tool-side error catalog,
  not this change.

  **The published attribute constants can no longer drift.**
  `@namzu/telemetry/attributes` restated the attribute bags by hand and had
  already lost `GENAI.TOKEN_TYPE`, the dimension that splits the token
  counter by kind. The consequence was narrow — namzu emits through the
  canonical module, so the dimension is on the data regardless — but this is
  the entry point the observability docs steer consumers to, the package had
  no tests at all, and the public-surface verifier only loads the SDK bundle.
  It is now a re-export, with a parity test so a future hand-copy fails
  immediately.

## 1.0.1

### Patch Changes

- b776acf: Make the package-version read bundle-safe. `version.ts` read `../package.json`
  via `createRequire(import.meta.url)` at module-init with no guard. esbuild leaves
  `createRequire` calls as runtime requires and collapses the dist tree into a
  single file, so in a bundle `../package.json` no longer resolves and the read
  threw at import time — crashing the whole process on any code path that touches
  the SDK runtime (`Cannot find module '../package.json'`). Wrap the read in
  try/catch with a `0.0.0` fallback, mirroring the CLI's existing
  `readPackageVersion`. Unbundled behaviour is unchanged (real version is read);
  a bundled build degrades the cosmetic version string instead of crashing.

## 1.0.0

### Patch Changes

- Updated dependencies [542f057]
- Updated dependencies [df09910]
- Updated dependencies [140bcc0]
- Updated dependencies [ea21863]
- Updated dependencies [38c4b62]
- Updated dependencies [265150b]
- Updated dependencies [a1c6694]
- Updated dependencies [52af97e]
- Updated dependencies [a71422a]
- Updated dependencies [d6b5bc1]
- Updated dependencies [8fd9349]
- Updated dependencies [63e44f7]
- Updated dependencies [63b4885]
- Updated dependencies [38c4b62]
- Updated dependencies [6b74cd0]
- Updated dependencies [d86b161]
  - @namzu/sdk@1.0.0

## 0.1.1

### Patch Changes

- c9b180d: Coordinated patch bump across all publishable packages after the `@namzu/telemetry@0.1.0` extraction landed. No functional changes — this is a compatibility and release-pipeline validation cut to (a) exercise the Trusted Publisher binding for `@namzu/telemetry` that was configured after the 0.1.0 bootstrap publish, and (b) give consumers a single aligned set of patch versions that all know about the new telemetry package.

  Resulting versions:

  - `@namzu/sdk` → `0.4.1`
  - `@namzu/telemetry` → `0.1.1`
  - `@namzu/computer-use` → `0.2.1`
  - `@namzu/anthropic`, `@namzu/bedrock`, `@namzu/http`, `@namzu/lmstudio`, `@namzu/ollama`, `@namzu/openai`, `@namzu/openrouter` → `0.1.2`

## 0.1.0

### Minor Changes

- 96e3f84: Initial publish. OpenTelemetry exporter pipeline extracted from `@namzu/sdk@0.3.x` so consumers who don't emit telemetry no longer transitively install the OTEL Node SDK.

  Exports:

  - `registerTelemetry(config): Promise<TelemetryProvider>` — **async**. Awaits `TelemetryProvider.start()` and mutates `@opentelemetry/api`'s global TracerProvider and MeterProvider before resolving.
  - `TelemetryProvider` — class moved verbatim from `@namzu/sdk`.
  - `getTelemetry`, `getTracer`, `getMeter` — thin readers over the api globals.
  - `createPlatformMetrics` + `PlatformMetrics` — common runtime metric counters.
  - `TelemetryConfig`, `ExporterType` — types.
  - `@namzu/telemetry/attributes` subpath — `GENAI` + `NAMZU` constant bags, span-name helpers (`agentRunSpanName`, `agentIterationSpanName`, `chatSpanName`, `toolSpanName`).

  Peer dependencies: `@namzu/sdk >=0.4.0 <1.0.0`, `@opentelemetry/api ^1.9.0`.

  Ships with `exporterType: 'console' | 'otlp' | 'none'`. Datadog/Honeycomb/Lightstep and any third-party OTEL exporters are not bundled; install them directly alongside `@namzu/telemetry`.

  `withTelemetry(provider)` (provider-call wrapping) is **not** shipped in this release and is the scope of a follow-up session. Provider packages' "forthcoming `@namzu/telemetry`" README copy remains truthful — the package exists, the wrapper lands later.

  See [`docs/migration/0.4.md`](https://github.com/cogitave/namzu/blob/main/docs/migration/0.4.md).
