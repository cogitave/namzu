---
type: Reference
title: Session log
description: The one append-only, hash-chained JSONL file per session that records everything a session did, its record schema, the turn rules it enforces, and the layout under NAMZU_HOME.
resource: packages/sdk/src/types/session/records.ts
tags: [sdk, sessions, turns, persistence, storage, schema]
status: stable
generated: { by: process:claude-code, at: 2026-09-21T00:00:00Z }
---

# Session log

The kernel's model is **session → turn → message**. A session is one
conversation with one agent. A turn is one unit of work inside it: a user
prompt, a goal round or a verification step, and everything
the agent did to answer it. A subagent is a child session, with its own log.

Each session has exactly one log: an append-only JSONL file whose lines are
records, each linked to the one before it by hash. The log is the source of
truth. Every other store (the SQLite index, checkpoint documents, the
`<child>.meta.json` files) can be rebuilt from, or is checked against, the
logs.

This page describes the schema and the rules. The schema is code:
`packages/sdk/src/types/session/records.ts` (records and documents),
`events.ts` (the live events), `turn.ts` (turns, settlement, the
one-active-turn error) and `checkpoint.ts`. The writer and reader are
`SessionLog` (`DiskSessionLog`, `InMemorySessionLog`,
`packages/sdk/src/store/session-log/`); the index over every log is
[The session index](sqlite-sessions.md). The per-run layout this replaces is
mapped, for hosts with an old tree, in
[From the per-run layout](#from-the-per-run-layout).

## Where the files are

`NAMZU_HOME` (default `~/.namzu`, resolved by `resolveNamzuHome`) is shared by
the SDK and the CLI. `SessionPaths` (`packages/sdk/src/session/paths.ts`)
computes every path below and checks every id that becomes a path segment.

```text
$NAMZU_HOME/
├── index.sqlite                        rebuildable index (PRAGMA user_version = 1)
└── projects/<slug>/
    ├── project.json                    {"v":1,"kind":"project","projectId":…,"cwd":…,"slug":…,"createdAt":…}
    ├── memory/   worktrees/<label>/
    ├── <session-id>.jsonl              the session log
    └── <session-id>/
        ├── subagents/<child-id>.jsonl, <child-id>.meta.json, <child-id>/subagents/…
        ├── tool-results/<sha256(tool-use id)>.txt, ….txt.manifest.json
        ├── checkpoints/<checkpoint-id>.json
        ├── budgets/<root-turn-id>.json   (root sessions only)
        ├── tasks/<task-id>.json   feedback/<message-id>.json   goals/<goal-id>.json
        ├── file-history/
        ├── lease.<fence>.json            one per claim; the highest fence is the holding
        └── lease.json                    {"v":1,"kind":"lease","holder":…,"fence":…,"expiresAt":…} (a readable copy)
$NAMZU_TMPDIR (else $TMPDIR)/namzu-<user>/<slug>/<session-id>/scratchpad/
```

- **Slug.** `slugForCwd` replaces every character of the canonical working
  directory outside `[A-Za-z0-9]` with `-`. A POSIX path starts with `/`, so
  its slug starts with `-`; `C:\…` gives `C-…`; a UNC path gives `--…`. A slug
  therefore never looks like a UUID, which is how a reader tells a slug from
  a legacy `projects/<uuid>/` directory. A slug longer than 200 characters is
  cut and suffixed with 8 hex digits of the path's SHA-256.
- **Project id.** `ensureProject` mints the id once, into `project.json`. The
  document is written complete to a private temporary file and hard-linked
  into place, which fails if another process got there first, so of two
  racing processes exactly one mints the id and the other adopts it. If the
  existing `project.json` names a different directory, the project moves to
  `<slug>-<first 8 hex of sha256(cwd)>`.
- **Temporary root.** `tempRoot` (built on `privateTempRoot`, with `resolveTempBase`,
  `createTempDir`, `createTempDirSync` and `tempFilePath` for the rest of Namzu's scratch
  files) is `<base>/namzu-<user>`, where the base is `NAMZU_TMPDIR` or `os.tmpdir()`. It uses
  the numeric uid where the platform has one, otherwise 12 hex digits of the SHA-256 of the
  user name. On POSIX the directory is mode 0700 and refused if it is a symlink, owned by
  another uid or open to others (`SessionPathError` from `tempRoot`, `TempDirectoryError`
  from the others). On win32 a symlink or junction is refused. A full disk, an exhausted
  quota, an unwritable or missing parent raise a `TempDirectoryError` whose message is one
  plain sentence naming the folder and `NAMZU_TMPDIR`; nothing falls back to another place.
- **The kernel writes nothing under the working directory.** Project config
  that people write (`<cwd>/.namzu/agents`, `skills`, `commands`, `plugins`,
  `MEMORY.md`, `settings.json`) is read from there by the kernel. An
  application built on it, such as the CLI, writes there only what the person
  asks for; the CLI's one such file is `.namzu/settings.local.json` (see
  [Permission layers](../cli/permission-layers.md#the-local-file)).

## Ids

Every id the kernel mints is a UUID version 7 (see [Ids](ids.md)): records,
turns, sessions and checkpoints sort by creation time as plain strings. A
caller-side id (an AG-UI thread, an A2A context, a desktop session) is never
used as a namzu id; it is recorded as an origin or external reference and may
be any string.

## A line, and the chain

One record per line: the record as JSON, then `\n`. A line's hash is the
SHA-256 of exactly those bytes, the newline included; nothing is
canonicalised (`recordSha256`, `parseSessionLogLine`,
`formatSessionLogLine` in `packages/sdk/src/session/log-hash.ts`). A record is
at most 4 MiB (`SESSION_RECORD_MAX_BYTES`). Message bodies, compaction summaries
and completed-result text above that threshold can spill to `tool-results/`;
the spill file and its manifest are on disk before the record that points at
them. A plain tool message uses its tool call ID as the spill key, so
identical writes reuse the same spill. Each `message_replaced` or
`message_edited` record uses its own record ID, preserving the original body
and each revision. A tool call's input is spilled the same way when its record
would not fit a line: `tool_review_requested`, `decision_requested`, `tool_executing` and
`tool_input_completed` keep `{ "$spilledInput": <spill reference>, "preview": … }`
in place of each large `input`, largest first and only as many as it takes. A
resumed turn reads the spilled inputs of its parked request back whole. Other
fields still have to fit inside the record. By default, opt-in
[`tool_completed.structuredResultJson`](structured-output-review.md#retaining-structured-tool-results)
and `turn_completed.settlement.structuredOutput` are inline. The ceiling includes
escaping and metadata; an oversized record is refused, not silently truncated.

`structuredResultJson`, when present, is JSON-safe text from a successful direct
`structured_output` execution after result guardrails and post-tool hooks. Strict
record admission rejects malformed JSON, non-finite decoded numbers and a field
paired with failure, skip, input-failure classification, another tool name or
nested `via` metadata. It is candidate evidence, not an acceptance flag. Legacy
completions without this optional field retain their original bytes and hashes.

### Structured JSON spills

`SessionLogCoreOptions.structuredResultSpilling` (also on `DiskSessionLog`,
`DiskSessionLog.at` and `InMemorySessionLog`) defaults to `false`. With `true`,
a record above `spillAboveBytes` stores its screened candidate in
`tool_completed.structuredResultSpill` or its accepted value in
`turn_completed.structuredOutputSpill`. The corresponding inline JSON field is
absent. Each reference is `{path, manifest, bytes, sha256}`; its body is at most
`STRUCTURED_RESULT_MAX_BYTES` (16 MiB UTF-8), and its paths are canonical
`tool-results/<sha256-of-key>.txt` and the matching `.manifest.json`.

Admission checks the original completion's successful direct output-tool
classification before spilling, and rejects contradictory inline/reference
evidence. A final structured reference requires `settlement.status: 'completed'`
and `settlement.resultSource: 'structured_output'`
without inline `structuredOutput`. Record-scoped keys separate candidates,
accepted JSON and ordinary result text. Writes finish before records append;
an append failure may leave an unreferenced body. Small records, live events
and returned `Turn` values retain their original representation.

Raw reads return references. `readStructuredOutput(log, verifiedCompletedRecord,
{signal?})` reconstructs accepted JSON; the caller obtains that record from a
verified log read. It does not rerun validation callbacks or reviews. Pending
tool recovery verifies the log first and hydrates only each selected call's
latest completion. A missing, changed or malformed body is refused, never
repaired from preview text or raw tool input. Evidence search still indexes
bounded tool receipts; it does not expand structured spills into searchable text.
Recovery preflights a **64 MiB aggregate limit** across the latest selected
structured references before reading any body. Exceeding it leaves the batch's
outcomes unknown and does not permit automatic replay. Individual writes remain
subject to the separate 16 MiB body limit.

`SpillStore.read` and `SessionLog.readSpill` accept optional `SpillReadOptions`
with `{maxBytes?, signal?}`. `maxBytes` is a nonnegative safe integer; omitted
limits preserve existing reads. Built-in bounded disk reads inspect actual size
before allocation, read in chunks and verify stable regular-file bytes, UTF-8,
length and SHA-256. They refuse symlinks. Structured hydration always supplies
the 16 MiB limit and verifies custom-reader output independently; custom
backends are responsible for their own internal I/O bounds and cancellation.
This constructor option does not alter the public session-log conformance
version or make third-party logs spill automatically. See
[structured result storage](structured-output-review.md#spilling-large-structured-results).

Every record carries this envelope:

| Field | Meaning |
|---|---|
| `v` | Schema version, `1` (`SESSION_RECORD_SCHEMA_VERSION`). A reader refuses any other value. |
| `type` | The discriminant (below). |
| `id` | The record's own UUIDv7. |
| `sessionId` | The session this log belongs to. |
| `turnId` | The turn the record belongs to; absent on a record outside any turn. A record never names a turn that has closed (see [Children](#children-that-outlive-their-turn)). |
| `seq` | 1-based and contiguous. |
| `ts` | ISO-8601 in UTC, with `Z`. |
| `prev` | `{seq, offset, length, sha256}` of the previous line; `null` only at seq 1. |
| `prevText` | Optional skip link to the previous record that carries text, for evidence search. |
| `gen` | The fencing token of the lease the writer held. |

Chain rules:

- Seq 1 is `session_started`, at offset 0, and no other record is.
- A strict read refuses any break: a `prev` that does not name the previous
  line's seq, offset, length and hash. A tolerant read stops at the first
  break and reports how far the log is intact. A verified `after` cursor
  also satisfies `expectHead` when both pointers name the same record.
- A torn tail (a last line with no newline, left by a crash mid-append) is
  truncated when the log is opened, and a `log_repaired` record says how many
  bytes went and which seq was the last good one.
- An append whose `gen` is lower than the lease's fence is refused, so a
  writer that lost its lease cannot interleave with its successor.
- If disk appends race past the size check, a writer whose bytes missed the
  expected offset receives `SessionLogConflictError`.

## Records

A record is either a **live event that is persisted**, or a **record-only
type**.

### Persisted events

The live event union (`SessionEvent`, `packages/sdk/src/types/session/events.ts`)
has 69 type literals. Every one except the nine ephemeral ones —
`text_delta`, `tool_input_delta`, `reasoning_delta`, `tool_progress`,
`monitor_event`, `compaction_started`, `compaction_skills_carried`,
`session_log_degraded` and `session_log_recovered` — is
appended as a record of the same `type`. The record is the event with
`sessionId` and `turnId` moved to the envelope and `lineage` dropped (it
follows from `session_started.parent`). Its payload is the event's.

The turn lifecycle events are checked field by field:

| Type | Payload |
|---|---|
| `turn_started` | `userMessageId`, `systemPrompt?`, `config` (model, token budget, timeout and the other durable limits), `origin?`, `budget?` (`{rootSessionId, rootTurnId, accountId}`) |
| `request_envelope` | `iteration`, `model`, `toolNames`, `toolSchemaDigest`, and either `systemPrompt` or `systemPromptFrom: 'turn_started'`. The pointer is written when the request's system text is the turn's own prompt (the request joins its parts with a blank line where the turn prompt uses a rule, so the two are compared with that one separator swapped; the pointer means "the same up to that separator", so a reader rebuilding the request text from `turn_started` gets the rule form), and the text is then read from the turn's `turn_started`. A request whose prompt a step rewrote keeps its `systemPrompt`. Logs written before this carry the text in both; both forms read the same. The live event always carries `systemPrompt`. |
| `turn_paused` | `reason`, `checkpointId`, `failure?`, `providerError?`, `explanation?`, `budget?`, `handoff?` (a tool asked for a person; see [Tool handoff](tool-handoff.md)). Ends a segment; **not** terminal. |
| `turn_resuming` | `fromCheckpointId`, `resolvedDecisionId?` |
| `turn_completed` | `result` (a preview when `resultSpill` holds the whole answer), `resultSpill?`, `stopReason?`, `cancelCause?`, `budget?`, `settlement` |
| `turn_failed` | `error`, `failure?`, `providerError?`, `explanation?`, `budget?`, `settlement` |
| `child_session_spawned` | `childSessionId`, `toolCallId`, `kind`, `description`, `path` (relative to the session directory), `batch?` (`{batchId, name, phase?}`), `budgetAccountId?` |
| `child_session_messaged` | `childSessionId`, `messageId`; `turnId` optional (below) |
| `child_session_idled` | `childSessionId`; `turnId` optional (below) |

`settlement` is `{status, iterations, usage, cost, durationMs,
resultMessageId?, resultSource, structuredOutput?, servingProvider?,
abandonedTaskIds, abandonedJobIds}`. `status` is `completed` or `cancelled`
on `turn_completed` and `failed` on `turn_failed`: the terminal verdict is the
record's type. `failure.code` on `turn_failed` is `interrupted` or
`abandoned` when the session log itself closed the turn (see below).

The other persisted events are checked for their envelope and type, and must
not carry `lineage`, `generation` or `schemaVersion`. Events that can
only happen inside a turn (iterations, messages, tool calls, reviews, plans,
spawning a child) must carry `turnId`, and the TypeScript view
(`SessionRecord`, `SessionEventRecord`) types their `turnId` as present; the
list is exported as `TurnBoundSessionEventType`. Events a host can cause between turns — a
manual compaction, a background job exiting, an approval-policy change, a
session hook, task and sandbox bookkeeping — may omit it.

A `tool_completed` event and its persisted record may carry `skipped: true`
when a pre-tool hook deliberately prevented execution. It is a non-error
receipt: `isError` must be `false`, and `inputFailure` must be absent. Record
validation and completed-call collection reject any other present marker
value or contradictory combination. The existing executing/completed event
pair still closes the call's lifecycle; a completion does not establish that
its tool body ran.

The executor sets this marker from the hook outcome, without inferring it
from receipt text, provider metadata or raw `ToolResult` properties. It is
retained in `CompletedToolRecord`, recovered batch outcomes and
`StepToolResult` observations. Recovery reuses the receipt without rerunning
the skipped call. Legacy records without the field keep their original
bytes and hashes and are not reclassified from their text. See
[skipped calls and terminal answers](tool-execution.md#skipped-calls-and-terminal-answers).

### Record-only types

| Type | Payload |
|---|---|
| `session_started` | `projectId`, `tenantId?`, `topicId?`, `cwd`, `agent {id, name, type?}`, `parent?` (`{sessionId, turnId, toolCallId, rootSessionId, depth, kind}` for a child session), `forkedFrom?` (`{sessionId, turnId, checkpointId}`), `origin?`, `harness?` (immutable external execution binding) |
| `session_updated` | `title?`, `titleSource?` (`derived`/`named`), `archived?`, `approvalPolicy?`, `externalRefs? {add?, remove?}`, `harness?` (typed external dispatch/item/review/recovery receipt) |
| `message` | `messageId`, `role`, `kind?` (`prompt`, `steering`, `auto-continuation`, `context`), `content` (the message), `spill?` |
| `message_replaced` | `targetMessageId`, `content`, `reason` (`pin-slot`, `guardrail_blocked`, `guardrail_rewritten`, `review`, `outstanding_work`, `structured_output`, `history-repair`), `spill?` |
| `checkpoint_written` | `checkpointId`, `iteration`, `throughSeq`, `throughSha256`, `path`, `docSha256` |
| `checkpoint_pruned` | `checkpointIds` |
| `decision_requested` | `decisionId`, `checkpointId`, `request` (what the human is shown; `perCall: true` when it asks about some calls of a batch, see [asking one call at a time](review-policy.md#asking-one-call-at-a-time)), `deadlineAt?` |
| `decision_resolved` | `decisionId`, `decision`, `resolvedBy` |
| `decision_expired` | `decisionId` |
| `compaction` | `compactionId`, `strategy`, `trigger` (`auto`/`manual`/`idle`; `idle` is a host compacting an unused conversation before its prompt cache lapses; a pass that installed a summary written ahead of time says `auto` here and `prepared` in `compaction_measured`), `replacesSeqRange`, `summary` (messages, or a spill), `keptMessageIds`, `pinned?`, `tokensBefore`, `tokensAfter` (the context's size in estimated tokens before and after the pass; `0` only when the writer measured nothing) |
| `child_session_ended` | `childSessionId`, `status`, `stopReason?`, `resultMessageId?`, `usage`, `cost`; `turnId` optional (below) |
| `audit` | `auditId`, `actor`, `persona?`, `action`, `tool?`, `resource?`, `outcome` (`success`, `failure`, `refused` or `approved`), `cost?`, `reason?`, `traceId?` and `spanId?` (together or not at all) |
| `budget_bound` | `rootSessionId`, `rootTurnId`, `accountId` |
| `account_bound` | `accountId`, `provider`, `reason` (`start`, `user_switch`, `limit_switch`); see [accounts](accounts.md#session-binding) |
| `log_repaired` | `truncatedBytes`, `lastGoodSeq` |
| `turn_outcome_recorded` | `ignorable: true`, `outcome` (the turn's [outcome record](turn-outcome.md)); inside the turn, just before its `turn_completed` or `turn_failed` |
| `child_outcome_recorded` | `ignorable: true`, `childSessionId`, `outcome` (the child's own [outcome record](turn-outcome.md)); in the parent's log just before the child's `child_session_ended`; `turnId` optional, as there |
| `outcome_progress_written` | `ignorable: true`, `checkpointId`, `progress` (what the outcome record had gathered, so a resume can restore it); inside the turn, just before the `checkpoint_written` of the same `checkpointId` |
| `compaction_measured` | `ignorable: true`, `compactionId` (the `compaction` record it follows), `trigger` (`auto`/`manual`/`idle`/`prepared`), `durationMs?` (from the decision to the swap), `cumulativeDroppedTokens?` (every pass's `tokensBefore - tokensAfter`, never below zero, summed up to and including this one), `precomputed?` (`true` when the summary was written ahead of time); written right after its `compaction` record, and only when the pass measured something |
| `message_edited` | `ignorable: true`, `targetMessageId`, `content`, `reason` (free text: `compaction` for a pass, `resume` for a restored context that differs), `spill?`; one per message a compaction pass edited in place (a narration cut to its first sentence, a large tool result cleared), inside the turn |

The three `*outcome*` records are flagged `ignorable` and are the only place the outcome record is stored: it is not a field of `turn_completed`, `turn_failed`, `child_session_ended` or the checkpoint, because a release that validates those strictly would refuse a log or checkpoint that carried one. A release that has not heard of these types keeps them in the hash chain and skips them (see [records from a newer writer](#records-from-a-newer-writer)), so it reads the log and loses only the outcome. A test pins the key sets of those three shapes so none gains a field.

### Parks of a per-call review

With [per-call review](review-policy.md#asking-one-call-at-a-time) on, each open question about a tool call is its own park: its own checkpoint, and a `decision_requested` whose request names the one call (or the few asked together) with `perCall: true`. Several can be open at once. A park is written only when its answer takes more than a quarter of a second, like any other.

A second process resumes one of them with `resumeFromCheckpoint` and `pendingDecision`. The decision applies to the calls that park named and to no others. Calls that had already run are answered from their recorded results and are not run again. A call that had not run and was not named by the park is not run: the model is told so and asks again if it still needs it. The batch's other still-open one-call questions are not restored; the model asks again for each call it still needs. The batch's other open `perCall` parks are then recorded as superseded (a `decision_resolved` carrying a `pause` whose reason starts `crash-recovery-superseded`), so `findPendingCheckpoint` does not serve them again. A plain refusal's `endTurn` is not applied on resume; the turn goes on and the model reads the refusal.

### Continuing under the recorded owner

Every new session writes its project, tenant and topic into `session_started`.
The schema still accepts older logs with no `tenantId` or `topicId` so they
can be read and exported. A new turn, `resumeSession`, the public turn-state
loaders or `prepareForkState` refuse to continue or restore such a log: its
owner cannot be proved from the record. The three recorded IDs must match the
caller's scope, and the log's `sessionId` must match the requested session. The
check runs before a new turn's budget and topic queue are touched, before
turn-state, resumed or forked checkpoints are read, and again under the writer
lease before history is folded. A same-scope turn continues normally.
`prepareForkState` requires the source `scope.topicId` and checks it against
the recorded topic before restoring conversation messages.

The SDK claims the writer lease with `repairTornTail: false` until it has
checked the owner under that lease. The first authorized append repairs a torn
tail as usual. A custom `SessionLog.claim` implementation must honor this
option: it must not truncate or append repair records when the option is false.
The session-log conformance suite now declares contract version 2 and checks
that deferred repair occurs on the first append.

To move a legacy log forward, treat it as read-only: verify its owner outside
the log, then start a new session under the correct scope and seed that
session with the trusted conversation messages. Do not edit the hash-chained
`session_started` line. A paused turn in an ownerless legacy log cannot be
resumed by this release. `listCheckpoints` receives only a checkpoint store,
not the source log, so a host must authorize the listing against its own
session ownership data before calling it.

Three payload fields are checked against the rest of the record by
`SessionRecordSchema`, not by the per-type schema alone: a `message` record's
`role` is its `content.role`; `checkpoint_written.throughSeq` is below the
record's own `seq`, since a checkpoint covers only records already written; and
a `compaction`'s `replacesSeqRange` `[fromSeq, toSeq]` is ascending and before
the record, `fromSeq <= toSeq < seq`.

`origin` is `{protocol, externalSessionId?, externalTurnId?, kind?, goalId?,
round?}`, where `protocol` is `cli`, `sdk`, `ag-ui`, `a2a`, `acp`, `http`,
`desktop` or `resident` (which no version writes any more; a log written by an earlier one still parses). An external reference is `{protocol, kind, externalId}`
with `kind` `session`, `thread` or `context`. The index's `external_refs` table
is derived only from these two, never written directly, so it survives a
rebuild.

An `audit` record holds everything an `AuditEvent`
(`packages/sdk/src/types/session/audit.ts`) records: `who` becomes `actor`
plus `persona`, `what` is flattened into `action`, `tool` and `resource`, and
the envelope's `seq`, `ts` and `turnId` stand for the event's own sequence,
timestamp and turn. A session-level entry omits `turnId`. `replayAudit` reads
them back as an `AuditSummary`.

### Records from a newer writer

A log written by a newer release may hold a record `type` this reader has never
heard of. The reader refuses it (`not-a-record`) unless the writer flagged it
`ignorable: true` in the record, the promise that no reader needs it to rebuild
the conversation. A flagged record of an unknown type (`IgnorableRecordSchema`:
the envelope, a `type` outside `SESSION_RECORD_TYPES`, and `ignorable: true`,
any other fields kept) is read like any other: it holds its seq, its bytes are
hashed into the next record's `prev`, and altering it breaks the chain. It never
moves the fold, which only `message`, `message_replaced`, `message_edited` and
`compaction` records do. The flag excuses nothing else: a known type is validated by its own
schema whatever the flag says, an unknown type without the flag is refused so a
record that does move the fold fails loudly, and a flagged record cannot be the
first of a log. This release writes seven: the three [turn outcome](turn-outcome.md) records above, `message_edited`, `compaction_measured` (what a compaction pass measured; an older release skips it and still has the `compaction` record's real sizes) and `skill_hooks_attached` (a skill's hooks were attached to the conversation; see [After a resume](hooks.md#after-a-resume)), and `log_gap` (see [a volume that stops accepting writes](#a-volume-that-stops-accepting-writes)). An older release skips `message_edited` and so folds the message with the text it was first recorded with (see [a compaction edit](#a-compaction-edit)).

### Children that outlive their turn

A delegated child can still be running when the parent turn that spawned it
ends: the settlement's `abandonedTaskIds` names such workers. Only
`child_session_spawned` is bound to a turn. `child_session_messaged`,
`child_session_idled` and `child_session_ended` carry the spawning turn's id
while that turn is open and omit it once the turn has closed, even when a
later turn is running: naming the closed turn would break the envelope rule,
and naming the running one would attribute the child to the wrong turn. A
reader finds the spawning turn through `childSessionId` and the
`child_session_spawned` record (or the meta file's `parentTurnId`). The
`batch-annotated` fixture has one child of each kind.

The `compaction` record is what the fold reads. The live
`compaction_started` (live only, never recorded: an automatic pass is about to run; always followed by
`compaction_completed`, `compaction_failed` or `compaction_tool_results_cleared`),
`compaction_completed`, `compaction_shed` and `compaction_tool_results_cleared`
events are persisted beside it as history: `compaction_shed` keeps what a pass
removed for audit and undo. Oversized shed records carry a verified message
spill. See [Large compaction records](retained-tool-evidence.md#large-compaction-records).

The recorder's message-identity indexes use weak keys, so identity bookkeeping
alone does not keep message objects removed from the live context alive.
`recordedIdOf(message)` still returns the historical record ID while a caller
holds that object. This does not bound total turn memory: the session log,
step results and activity tracking can independently retain historical payloads.

## Turn rules

- **One active turn per session.** The active turn is the last `turn_started`
  with no `turn_completed` or `turn_failed` for its `turnId`. It is `paused`
  when its last segment record is `turn_paused`, `running` while a live lease
  is held, and `interrupted` otherwise (its process is gone).
- **Starting another turn is refused** with `TurnInProgressError {sessionId,
  activeTurnId, state}`. `isTurnInProgressError` recognises one, including
  from another copy of the package, so a protocol server can map it.
- **An interrupted turn** is closed only when the caller opts in: beginning
  the next turn with `abandonInterrupted` first appends
  `turn_failed` with `failure.code: 'interrupted'`.
- **A recoverable failure pauses the turn.** A provider fault classified
  retryable (a rate limit, an outage, a stalled stream) that survives the
  turn's retries and fallbacks appends `turn_paused` naming the turn's newest
  checkpoint, and `Turn.lastProviderError` carries the classification. A turn
  that fails this way before writing a checkpoint of its own (a 429 on its
  first request, or on a later request made before any checkpoint: after a
  `max_tokens` continuation, a structured-output re-prompt, steering
  delivered with prose, the outstanding-work hold) first commits one of the
  turn as it stood where its iteration loop began. That checkpoint carries
  the iteration the loop began at (`0` for a fresh turn, the restored count
  for a resumed one), covers the log only through that point and counts
  none of the guards used since, so the resume restarts the turn from where
  its loop began. Everything the turn did after that point is discarded:
  every iteration it ran before the fault, completed ones included (each
  continuation request opens a new iteration, so a chain of `max_tokens`
  continuations is several), with the partial answers and prompts they
  added, is not carried into the resumed request.
  A failure before the loop begins (in a
  `turn_start` hook, for one) has no such point and fails the turn. A
  permanent fault (a bad key, a malformed request) fails it at any point.
- **A paused turn is never closed implicitly.** It continues under the same
  `turnId` through `resumeSession`, or is closed by `abandonTurn`, which
  appends `turn_failed` with `failure.code: 'abandoned'`. By default the
  turn's messages stay in the fold, as a record of what happened and as context
  for the next turn. A caller that hands the prompt back to a person to send
  again passes `abandonTurn(..., { withdrawMessages: true })`: the closing
  record then carries `failure.details.messagesWithdrawn: true`, and the fold
  leaves that turn's messages out of the context the next turn carries (the
  records stay in the log, and a host's cached copy of them is dropped by id).
  Without it the provider would see the re-sent prompt twice.
- **What is a new turn:** a user prompt, a goal round and a
  verification step (`origin.kind` says which). Steering and automatic
  continuation are `message` records inside the current turn. The prompt that
  opens a turn is the `message` record right after `turn_started`, named by
  its `userMessageId`.
- **Token budget:** a ledger per root turn, keyed by `(rootSessionId,
  rootTurnId)`. A child session's turns bind to the root turn that spawned
  them; a resumed turn reuses its key; a new turn opens a new ledger, so a
  limit that changed between turns is not a conflict.

## A volume that stops accepting writes

When an append fails with `ENOSPC` (disk full), `EDQUOT` (quota used up) or
`EROFS` (read-only), the session does not end. The log is marked **degraded**:
the record is accepted into the chain in memory and held in a buffer, and the
turn goes on. Every later record is added to the buffer and the log tries to
write the whole buffer again, oldest first; the first time that works the buffer
is empty and the mark is cleared. Part of a record the refused write left behind
is cut off before the retry, so the file stays a valid chain.

The buffer holds `degradedBufferBytes` (default `DEFAULT_DEGRADED_BUFFER_BYTES`,
8 MiB) of records. Past that the oldest are discarded, and the log tells its
listeners once (`dropping`). The buffer always keeps the newest record and an
unwritten `session_started`, even if they exceed the limit.

On recovery the writer appends an ignorable `log_gap` record after the durable
head. It carries `droppedRecords`, `firstDroppedSeq` and `lastDroppedSeq` for
the discarded range in the in-memory chain. The writer then assigns consecutive
sequence numbers and new predecessor pointers to the surviving records. Pointers
returned while degraded are provisional and can change when a gap is recorded.
Strict and tolerant reads both yield the marker as a regular entry with an
intact chain, and a new writer can claim the log. Strict reads still reject an
actual chain break.

A body that cannot be spilled to `tool-results/` for the
same reason is replaced in its record by the preview and a note that the rest
could not be saved. Any other write error (`EACCES`, `EIO`, a writer conflict)
is thrown as before and fails the record.

Two live events report it, both ephemeral (never recorded, because the log is what
cannot be written): `session_log_degraded` (SSE `session_log.degraded`: `cause`,
`bufferedRecords`, `bufferedBytes`, and `dropping` on the one extra event sent
when the buffer first overflowed) when it begins, and `session_log_recovered`
(SSE `session_log.recovered`: `flushedRecords`, `droppedRecords`) when the
buffer has been written. Each is sent once per change, not once per record. A
log offers `onWriteHealth(listener)` for the same two changes.

What is not saved while degraded is lost if the process exits first: a restart
resumes from the last record that reached the disk. The lease release at the end
of a turn tries one more write. Checkpoint documents are not buffered; a pause
that cannot write its checkpoint still fails.

## A writer that stops

A turn holds its session's lease while it runs, renewed at half-life (the
`TurnRecorder` default time-to-live is five minutes). The query prelude confirms the
lease before each side effect; while more than half of it is left that is a read of
the fence (a takeover is still found), and only past half-life is it a renewal, a
durable rewrite of two files. The one renewal it always makes is when it hands the
lease to the turn recorder, which starts its own heartbeat with a full lifetime. A process that exits
without releasing it leaves the session refusing every other writer until the
lease expires, although nothing is writing.

`releaseHeldSessionLeases({ timeoutMs? })` is for a process on its way out. It
releases every lease any log in the process holds, each in that log's write
order (after the append in flight, never under a half-written record), and
resolves `{ released, unfinished }` without throwing. A running turn is left
**interrupted**: nothing is appended for it, because the process cannot know
how far it got, and the next writer closes it explicitly (`abandonTurn`,
`resumeSession`, or `beginTurn` with `abandonInterrupted`). From the first call
on, every claim in the process is refused with `SessionLeasesReleasedError`, so
a turn still unwinding cannot renew or retake the lease it just gave up, and a
queued prompt cannot start a new one.

The CLI calls it on SIGTERM, SIGHUP and SIGINT in the TUI and in `namzu exec`,
in either mode (see
[Exit codes of `namzu exec`](../cli/exec-exit-codes.md#an-invocation-stopped-by-a-signal)).
The standalone binary also calls it immediately before a normal or reported-error
process exit after a turn-capable command. This includes `/exit` and keyboard
exit from the TUI when its bounded session cleanup returned before a query
finished unwinding. Embedded `runCli` calls do not mark the host process as
exiting. Utility-only invocations do not load the kernel solely for this cleanup.

A process killed with SIGKILL, or one that crashes outright, runs no code, and
its lease is freed by expiry unless a reader can prove the holder is gone. A
turn names its holder `namzu:<pid>:<turnId>@<place>` (built by `turnHolder`,
read by `parseTurnHolder`; `currentPlace()` is this process's place). The place
is the first 12 hex characters of a SHA-256 over the machine's host name and,
on Linux, the target of `/proc/self/ns/pid` and the machine's own identity
(`/etc/machine-id`, else `/var/lib/dbus/machine-id`); each part that cannot be
read is left out, so where neither can be read the host name alone is used. The
token is a hash, so it shows neither the host name nor the identity. It is
computed once per process. Two machines that share a host name and cannot read a
machine identity (no `/etc/machine-id`, as in some minimal images) share a
place, as do two sandboxes that read nothing but the same host name.

A process id is valid only where it was issued, so "the holder's pid is gone"
is proof only for a reader in the same place: the holder carries a place, it
equals the reader's, the pid is not the reader's own, and no process has the
pid. A holder with no place (written before the place existed), and a holder
from another place (a container or a second system mounting the same home
folder, a folder on a network share), are never proof: their lease is freed by
expiry, as before. The place does not separate a cloned VM (it copies the machine identity too) or a restored
container checkpoint that keeps the host name and the namespace; the fence
would still refuse that writer's appends, but its turn would be broken while it
ran. The CLI applies this rule when it is asked whether a conversation can go
on (see [Agent Client Protocol](agent-client-protocol.md)), both for a turn the
host left unfinished and for a lease a killed host kept after its last record,
which it takes as of its own expiry and gives straight back so the next message
is not refused as "leased by another writer".

## The answer, and the fold

`turn_completed.result` is the authoritative answer, after guardrail, review,
outstanding-work and structured-output overrides. When it differs from the
text of the turn's last assistant message, the writer first appends
`message_replaced` for that message, with the answer as its content and the
override as its reason, and `settlement.resultSource` names the same override.

The context a session carries into its next request — and what a transcript
or a protocol snapshot shows — is the **fold** of its log:

1. the latest `compaction` record's summary;
2. then its kept messages;
3. then every `message` after its `replacesSeqRange`;
4. with every `message_replaced` and `message_edited` applied.

So every reader sees the redacted or rewritten answer, and the raw text stays
in the log for audit only. A checkpoint's context is the fold of the log up to
its `throughSeq`, which equals the session's fold at that point because no
other turn can interleave.

### A compaction edit

A compaction pass that keeps a message but changes its text (the salience
pass cuts a long narration to its first sentence; it and the stale-result
pass clear a large tool result) writes one `message_edited` record for it: its
own id as `targetMessageId`, the new text as `content`. The fold applies it in
place, as it does `message_replaced`, so a reader folds the same context it
did when the pass recorded the whole tail again. It appends O(edited messages)
small records; it used to append a `compaction` record and a `message` record
for every message after the first edited one, which in a 200-turn session held
at its soft target was about 930 `message` records, about 800 KB, per turn
(73% of a 75 MB log). The original text stays where it was written, in the
`message` record, and `compaction_shed` still holds what a pass removed.

The recorder takes a live message that is not one it recorded, carries the id
of a recorded message that has left the context, and is the only claimant of
that id, to be that message edited. Anything else (a summary, a message with no
id, two copies of one id) is recorded as before.

An older release skips the record (it is flagged `ignorable`) and so folds the
message with its original text: the same conversation in the same order under
the same ids, before the pass. It reads the log and the next compaction pass
cuts the text down again. `reason` is free text and the record is not a new
`reason` of `message_replaced`, whose list an older release validates strictly.
A host that cached history before a pass and sends it back with its ids is
accepted: any text an edited message held before an edit counts as a match, the
first text and the text between two edits, as well as the latest. A
`message_replaced` for the id forgets the texts before it (a guardrail's
replacement is the settled answer), so a host that resends the text from before
the replacement is still refused as `stale_cached_history`. The match is
answered from the reduction of the log a turn already keeps, with no read of the
log of its own, so it costs the same for one edited message as for a hundred.
A pass that swaps a message for a copy with the same text records nothing; the
recorder adopts the copy (a message mutated in place and then replaced by a copy
of itself is adopted too, and the fold keeps the text it recorded).

A resumed turn restores a context in which some messages have no id: a compaction
summary, the working-memory slot, a message the host added. The runtime marks the
restored history (`pushMessage(message, { restored: true })`), and while the
resume's re-base is pending a restored message with no id is held and nothing is
written. The first message that is not restored, any record, or the turn pausing
or settling, then re-bases once on the whole restored context: one `compaction`
that keeps the recorded ids, so the recorded messages after an id-less one stay
in the fold. After a resume from a checkpoint older than an edit, the recorder
writes one more `message_edited` for each kept message whose restored text
differs from what the log folds to, so the fold shows the context the turn
runs with; this holds when the fold also holds a summary. A message whose edited
text was spilled is not compared and is not put back, and a `message_replaced` is
never undone.

## What a turn reads back from a long log

A log only grows, and a turn should not cost more because the session is old.
This removes the repeated whole-log reads; it does not make a turn's cost flat.
Measured against an instant model, 3 `bash` calls and a 300-token reply per
prompt: CPU per turn was about 0.4 s at turns 1-10, 0.7 s at 91-100, 1.7 s at
121-150 and 2.6 s at 151-200 (3 s worst turn), and the heap after a full
collection rose from 45 to 57 MB over the first 100 turns. Before this change
turns 91-100 cost about 2.5 s. What still grows is the writer, which reads and
hashes the whole log each time a turn takes the log (now without parsing what
it already verified, see below), and compaction scoring once the history is
long. The reads a turn makes of the whole log (the folded context, every message ever
recorded, the turn ids, which checkpoints were committed and which are named by
an open decision) are kept as reductions in
`packages/sdk/src/store/session-log/incremental.ts`. A reduction remembers the
last record it folded. The next ask resumes with `read({ after })`, which checks
that record against the file byte for byte, and folds only what was appended.
If the log no longer holds that record (replaced, truncated, rewritten there)
the reduction starts again from byte 0 and behaves as before: a strict read
refuses a broken chain, a tolerant one stops at the break. The first ask of a
process always reads from byte 0 and verifies the whole chain.

What a resumed read does not do is verify the records before the one it resumes
after again; they were verified when this process first folded them. The writer
still reads and verifies the whole chain each time a turn takes the log
(`claim`), so a log altered between turns is refused at the start of the next
turn as before. A byte changed in the middle of the log during a turn, with the
last record left alone, is noticed at that next start rather than by the turn's
own reads. A fresh process always starts from byte 0. The reductions
are kept for the four most recently used sessions, and what a caller receives
from them is its own copy. Evidence recall keeps the same kind of memory for its
check that no turn is open, and the disk checkpoint store remembers which turn
each checkpoint document belongs to, so listing one turn's checkpoints does not
read the documents of the others again. The reduction of every message ever recorded
keeps superseded and compacted messages too, so it grows with the log rather
than with the live context, and a read copies all of them. A turn's own context is left to the
turn: its abort listener on the session's signal holds the turn only weakly, so a
finished turn is released rather than kept for the life of the session.

### What a later claim re-checks

The writer's claim (and every other first read of a log by a fresh
`DiskSessionLog`) used to parse, schema-check and hash every record of the log
each time. A process now remembers what it has verified of each log it has
read or written (`packages/sdk/src/store/session-log/verified-prefix.ts`,
the sixteen most recently used logs): for each record, the byte length of its
line and the SHA-256 of those bytes, plus the head pointer, the `gen`, the
session id and the turn state at the head, 36 bytes per record. Only a record
that passed `SessionLogChain.accept` in full is remembered, and only when it
continues what is remembered (the next seq, its `prev` the remembered head).

A later claim in the same process still reads every byte of the log. It splits
the prefix into lines and hashes each one; a line is accepted as already
verified when its length and SHA-256 equal the remembered ones, which makes it
byte-identical to a line that passed every rule (schema, hash chain, seq,
`gen`, text links), so none of them is run again and nothing is parsed or
kept. The bytes after the remembered head, such as records another writer
appended, are verified in full as before. A byte changed anywhere before them
is refused at that claim: the changed line no longer hashes to what was
remembered, the log is verified in full from byte 0, and the break is reported
with the same `SessionLogIntegrityError` (`prev-mismatch` at the next record,
or `not-a-record`) a process that had never read the log gets.

Nothing is skipped on trust. The file's identity (device, inode and path,
`LogMedium.identity`) only decides whether a remembered prefix is worth
comparing; the comparison is of content. A shorter file, a replaced file, a
line that splits differently or a log of another session discards what is
remembered and verifies from byte 0. The first claim of a log in a process
verifies everything, as before. A last record altered in place with every
other byte kept is accepted by a claim as it is by a process that never read
the log, because no later record names its hash; a checkpoint's anchor or an
index row is what covers the tail. An in-memory log has no identity and is
verified in full each time.

`ReadSessionLogOptions.reverify`, with `after`, in `strict` mode, gives a
resumed read the same re-check: it hashes the bytes before its cursor against
what was remembered (or verifies from byte 0 when nothing matches), then
reads on from the cursor. `foldSessionLog` and its `IncrementalFold` are
exported from the SDK; a reduction that sets `reverify` refuses a log altered
anywhere, as a read from byte 0 does, and parses only what it has not folded.

The terminal and the desktop host read a conversation's facts (first record,
latest title, archive flag, open turn, last timestamp, and the few records the
desktop host searches for: a turn's model, its latest pause, its open decisions,
the latest dispatch model, an account binding, a linked pull request) with one
streaming reduction that keeps those answers and no record
(`packages/cli/src/integrations/sessions/conversation-facts.ts`). A strict read
of a log this process has read before resumes through `foldSessionLog` with
`reverify`, so a log altered anywhere is still refused at every read, not only
the first; a tolerant read makes one pass and remembers nothing. A caller that
folds messages or a transcript from the records asks `readConversationRecords`,
which keeps the whole log as before.

## A host's cached messages

Every message `query()` folds from the log, or records fresh, carries
`Message.id`: the `message` record's own id, or a `message_replaced` record's
`targetMessageId` when an override rewrote it in place (§ above). It appears
on `Turn.messages`, on the messages `onConversationMessages` reports, and on a
checkpoint's restored messages — everywhere a host is handed messages back. A
message a host constructs itself (a fresh prompt) has no id; the kernel is the
only writer of this field, never a caller.

A host is free to cache what it is given and pass it back as `query()`'s next
`messages`, in whole or in part — this is how an interactive session and a
resumed one both work. A message carrying an id reconciles against the log
directly:

- **a known id, unedited** — already durable; dropped, because the fold
  supplies it from wherever a compaction has since put it. A message before a
  compaction that summarized it away is still known this way: the log
  remembers every id it ever gave out, not only the current fold.
- **a known id, edited** — refused with `stale_cached_history`
  (`details.kind: 'edited'`): a message read from history must not be
  mutated before it is sent back.
- **an id this log never recorded** — refused with `stale_cached_history`
  (`details.kind: 'foreign'`): a host must never mint its own id, only
  replay one the kernel gave it in this same session. A host need not be
  all-or-nothing about ids for this to matter: a protocol adapter that can
  only ever attach one to a message it produced itself, never to one its own
  client authored, still reconciles correctly — an id an id-carrying message
  already claimed this way is set aside for the rest of this list too, so it
  cannot also be matched by value below.

Every remaining message with no id — new input a host just wrote, one from a
caller that never adopted `Message.id` at all, or one a protocol adapter
could never attach one to — is reconciled by an ANCHORED rule against what
remains of the log's own fold once the kinds a caller cannot usefully cache
(below) and any id already claimed above are set aside from both sides. This
replaced an earlier design that searched for some aligned position by value;
that could not tell a host echoing old content from a host writing new
content that happened to match it, in either direction, and so either
duplicated or dropped depending on which way the coincidence ran. The
anchored rule only ever recognizes ONE shape as "my cache, trimmed to a
prefix of the fold":

- **the cache's own no-id messages start with an exact, in-order match of
  every one of the fold's remaining messages** — the host resent the whole
  fold and, usually, something after it. That matched block is dropped as
  already durable; anything after it is new, unconditionally — never
  compared to anything else, so a message repeating older text as a host's
  newest addition (a user saying "hello" again) is never mistaken for an
  echo. This needs the cache to have MORE messages than the fold, unless an
  id elsewhere in the same call already anchors it as part of a larger,
  structured resend (a protocol adapter's own reply, or a wholesale history
  replacement such as a compaction or the provider-rejected-image repair,
  both of which record their result as one bulk, no-id segment) — then a
  cache exactly as long as the fold, matching it completely, is recognized
  too: "everything, nothing new yet".
- **anything else is `'new'`, in full, with no value matching attempted at
  all**: a cache with no more messages than the fold has left (a host that
  trims part of its cache, keeping fewer messages than remain), or one that
  diverges from the fold's very first message. A host without ids must
  therefore send either its WHOLE cache (recognized and trimmed) or ONLY
  new messages (all kept, nothing checked) to reconcile by value; a
  genuinely partial cache — trimmed from the front, the middle, or anywhere
  a full match does not cover — is not reconciled by value at all and MAY
  duplicate what the fold already holds. A host that needs a partial cache
  to reconcile correctly must adopt `Message.id`.
- **refused, rather than guessed at**: a cache longer than the fold (or, per
  the id-anchored exception above, exactly as long) whose first message
  matches the fold's first, but which diverges somewhere after that — an
  attempted full resend of a fold this log does not actually hold (edited,
  reordered, or from elsewhere). `stale_cached_history`
  (`details.kind: 'unaligned'`) names it, rather than duplicating or
  dropping content nobody can prove is redundant.

Two kinds of message never join that reconciliation, on either side outside
`continuationMode`, because the kernel does not trust a cached copy of them
to begin with: the per-turn system prompt (rebuilt fresh every turn, and
never durably recorded at all) and a project-instruction snapshot (durably
recorded once per turn that had one, but collapsed to only the LATEST in
what a host is ever handed back). A host using `continuationMode` — asking
`query()` not to rebuild or filter its input at all — is the exception:
there, a message of either kind is ordinary content like any other, since
there is no "the kernel discards this anyway" to lean on.

Every `stale_cached_history` refusal names what it can (the message id, for
`'edited'`/`'foreign'`; the role, for `'unaligned'`) and fails the turn
before any provider call — retrying with the same cache cannot help. The way
out is to pass only new messages, or to re-read history from the session
instead of reusing a stale copy. Nothing here concatenates a caller's cache
after the log's own fold — a durable message is always dropped, never
appended a second time — which is what makes replaying a whole cached
conversation safe.

## Documents beside the log

Each has `v` and `kind`, and an unknown version is refused, never migrated.

- **Checkpoint** (`kind: 'checkpoint'`, `parseCheckpoint`): `checkpointId`,
  `sessionId`, `turnId`, `iteration`, `throughSeq`, `throughSha256`, usage and
  cost, the budget reference, the iteration and elapsed-time guards, the review
  attempts already consumed (`review.structuredAttempts`, `answerAttempts`,
  `nativeStructuredAttempts` and optional `toolStructuredAttempts`; see
  [structured corrections](structured-output-review.md#tool-mode-schema-corrections)),
  `latestUserMessageId?`, the compaction working
  state, the trace to continue, `turnCreatedAt` and `createdAt`. It holds no
  messages. A restore refuses it when its hash differs from its
  `checkpoint_written` record's `docSha256`, or when the record at
  `throughSeq` does not hash to `throughSha256`. A checkpoint from the older
  layout is refused by name. A child session's checkpoints are in its own
  directory, `<parent-session-dir>/subagents/<child-id>/checkpoints/`. A
  checkpoint scope names only the session, so `DiskSessionCheckpointStore`
  takes the session's place in the tree as its `session` option, and a
  `DiskSessionLog` reports that place as `locator`: the one
  `DiskSessionLog.at` was given, or, for a log built from a file path such as
  the index's `logPath`, the one the path spells out
  (`…/<parent-id>/subagents/<child-id>.jsonl`). A log whose file is not named
  `<session-id>.jsonl` has no `locator`. The path does not say which project
  the file is in, so `resolveSessionStorage` uses a log's `locator` only when
  its `paths` put that locator's log at this very file. Any other log (no
  `locator`, or a `<session-id>.jsonl` kept outside the layout) it places like
  a child named only by `parentSessionId`, with no log: under wherever its
  parent's log is found.
- **Child-session meta** (`kind: 'child-session'`): identity, parent, root,
  depth, the spawning tool call, agent type, description and status. A
  convenience; the child's log wins on any disagreement.
- **Lease** (`kind: 'lease'`): `holder`, `fence`, `expiresAt`.
- **Token budget** (`kind: 'token-budget'`, version 2,
  `<root-session-id>/budgets/<root-turn-id>.json`): the ledger of one root
  turn and every child session it spawned. A version 1 snapshot is refused.
  See [Token budgets](token-budgets.md).
- **Project** (`kind: 'project'`): as above.

## From the per-run layout

Up to `@namzu/sdk` 43, a disk-backed invocation of the kernel (43.x called it
a run) wrote one directory,
`<root>/projects/<projectId>/sessions/<sessionId>/runs/<run-id>/`, holding
`run.json`, `transcript.jsonl`, `audit.jsonl`, `messages.json`, `report.md`,
`token-budget.json`, `checkpoints/` and a `history/` log the checkpoints
referenced. That layout is gone: the model is session → turn → message, and
each session is the one log this page describes. Each old file went here:

| Old file | Now |
|---|---|
| `transcript.jsonl` (every event, hash-chained) | The session log itself, `projects/<slug>/<session-id>.jsonl`: every persisted event is a record, chained by `prev` |
| `audit.jsonl` | `audit` records in the same log |
| `run.json` (status, counters) | Derived from `turn_started` and `turn_completed`/`turn_failed` (`settlement`); listed by `SessionIndex.listTurns` |
| `messages.json`, `history/messages.<g>.jsonl`, `history/edits.<g>.jsonl` | `message` and `message_replaced` records, each message stored once; read with `foldSessionMessages` |
| `report.md` (the final answer) | `turn_completed.result` |
| `checkpoints/<id>.json` | `<session-id>/checkpoints/<id>.json`, committed by a `checkpoint_written` record. A checkpoint holds no messages: its context is the fold of the log through `throughSeq`. |
| `token-budget.json` | `<root-session-id>/budgets/<root-turn-id>.json` (snapshot v2), one ledger per root turn |
| `emergency/<run-id>.json` crash dumps | Nothing. The log is written as the turn goes and a checkpoint is taken every iteration, so there is nothing left for a dump to hold. |
| `children/<child-run-id>/` | A child session: `<session-id>/subagents/<child-id>.jsonl` and `<child-id>.meta.json` |
| `<runs>/index.json`, `state/sessions.sqlite` | `$NAMZU_HOME/index.sqlite`, rebuilt from the logs |

`<root>` is no longer chosen by a `pathBuilder` or by `defaultStateRoot()`:
everything is under `NAMZU_HOME` (default `~/.namzu`), in the working
directory's `projects/<slug>/`, and never under the working directory itself.
`DefaultPathBuilder`, `PathBuilder`, `defaultStateRoot`, `NAMZU_STATE_DIR` and
`projectIdForDirectory` are removed; `SessionPaths` and `ensureProject`
replace them.

The new version reads none of these files. There is no migration.

- Resolve or abandon every parked turn with `drainRuns` or `resumeRun` on
  43.x before upgrading (43.x called it a run); one parked when you upgrade
  cannot be resumed.
- A checkpoint or run state from 43.x (its per-run record), a token-ledger snapshot v1 or a
  checkpoint of kind `run-checkpoint` handed to the new version is refused by
  name, never misread.
- Keep or delete the old directories as you see fit. The CLI's `namzu state`
  lists them as `legacy` and never touches them.

## Fixtures

`packages/sdk/src/__fixtures__/session-log/` holds one log per case: `valid`,
`torn-tail`, `repaired`, `broken-chain`, `compaction`, `paused-then-resumed`,
`abandoned`, `guardrail-replaced`, `child-sessions` (a parent, its child
under `subagents/`, and the meta file), `batch-annotated` (one child ends in
its turn, one after it) and `origin-external-refs`. `build.ts` beside them generates every byte, and
`session-log-fixtures.test.ts` requires the committed files to equal its
output, every complete line to round-trip through `SessionRecordSchema`, and
the chain to hold everywhere except where a case breaks it on purpose.
