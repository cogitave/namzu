---
type: Reference
title: Tool execution ordering
description: Opt-in batch barriers, concurrency, cancellation, nested dispatch ordering and what a narrowed step may call.
resource: packages/sdk/src/runtime/query/executor.ts
tags: [sdk, tools, execution]
status: stable
---

# Tool execution ordering

## Classifying an operation

`DefineToolOptions.readOnly` accepts either a boolean or a typed input predicate,
matching `ToolDefinition.isReadOnly(input)`. Invocation preparation validates and
normalizes arguments before authorization and execution. Return true only for
explicitly recognized observation operations; metadata consumers may probe an
empty input, which must remain conservative for a mixed-purpose tool.

The built-in `job` tool classifies `read` and `list` as observations, while `kill`
remains mutating and destructive. Its static `shell_execute` permission describes
the complete capability. Per-call review, read-only authorization and plan-mode
execution use the operation predicate; provenance checks remain unchanged.

## Preparing asynchronous input

Direct calls, nested `dispatchTool` calls and `ToolManager.execute` await schema
validation, including asynchronous refinements and transforms. The normalized
JSON-safe value is retained once and supplies the frozen pre-tool hook and review
projection, authorization and execution. Execution retries reuse it. An actual
hook or reviewer rewrite, or a repaired call, needs a new preparation. The
advanced synchronous `prepareExecution` API remains available; see
[the preparation API](toolsets.md#the-execution-pipeline).

An abort before or during preparation prevents later hook, gate, human-review
and execution admission. A validator that resolves or rejects after cancellation
cannot revive the call. Its underlying host work may continue if it ignores
cancellation. Validation runs before transformed-input authorization, so a
denied call is not proof that its validator performed no external effect.
Keep validators free of external effects or cooperative with host cancellation.

Pending-batch recovery validates calls still requiring execution against their
recorded reviewed input. Changed normalization cannot reuse an old approval.
Already completed and denied calls retain their existing recovery behavior and
do not rerun input validation. Only actual schema mismatches carry trusted
`inputFailure: 'schema_validation'`; cancellation and thrown validator failures
are not schema correction evidence.

A schema mismatch reaches the model as `Validation failed for "<tool>": <sentences>. Required: ...`, where each
issue is one plain sentence naming the field the way the call wrote it (`edits[0].old_string`), not zod's own wording:
an empty string is `"x" must not be empty; send the text itself`, a short list says how many entries it needs and
that the field may be left out, a missing field says how to send it, a wrong type says what it was, and an unknown
field is named with the fix to remove it. An issue of another kind keeps its own message. A tool's own refinement may
write its message to name the next call to send (`edit` does, for a call with both shapes).

The fourth identical schema validation failure for a tool ends the turn after
the current batch settles. The limit counts matching errors even when the
arguments change or other calls occur between failures. Namzu reports the
tool and the validation error in the turn failure. Each new turn starts with
a fresh count. Structured output
uses its own correction allowance.

## Observing background output

`BackgroundJobRegistry.waitForOutput(id, options)` observes a literal condition
on an existing job. `bindOwner` exposes the same method after verifying the job's
owner; a foreign id remains unknown. It never starts another process, writes to
stdin, approves input, stops a job, or requests that a turn remain open until exit.
Tool hosts implementing `BackgroundJobRegistryRef` directly can add the optional
method; a readiness request is explicitly refused when it is absent.

```ts
import type { BackgroundJobRegistryRef } from '@namzu/sdk'

async function observeServer(jobs: BackgroundJobRegistryRef, id: string) {
  if (!jobs.waitForOutput) throw new Error('Output observation is unavailable')
  return jobs.waitForOutput(id, {
    literal: 'Listening on',
    stream: 'stdout',
    timeoutMs: 30_000,
    idleTimeoutMs: 10_000,
  })
}
```

`literal` is non-empty valid UTF-8, at most 4096 bytes. Regular expression syntax
has no special meaning. `stream` defaults to `either`: stdout and stderr are
matched independently, including markers spanning chunks or split UTF-8 input.
Output interleaved from the other pipe cannot complete a marker. `timeoutMs` is
required, from 1 millisecond through one hour. The optional `idleTimeoutMs` has
the same bounds and resets on new output from either pipe, even when matching
only one. Aborting `signal` cancels this observation and leaves the process alone.

`fromOffset` is the combined output byte cursor used by `read`, not a line or
per-pipe position. It defaults to zero and may not be ahead of produced output.
Matching includes only retained bytes at or after that cursor and future output;
a marker starting before the cursor does not count. A cursor bisecting a UTF-8
code point skips its remaining bytes and reports the gap. The method checks
retained history and attaches to live output in one synchronous operation, so
a marker printed before the call is observed without a read/subscribe race.

`BackgroundJobOutputWaitResult.kind` is `matched`, `exited`, `stopped`, `timeout`,
or `aborted`. A retained match takes priority over a job's terminal state; `status`
and optional `exitCode` still report that state. `matchedStream` names the pipe
which contained the marker. `stopped` means a stop was requested and shutdown may
still be completing. A `timeout` names `cause` (`wall` or `idle`) and `elapsedMs`.
An observed marker is output evidence; verify service health or successful
completion separately when needed.

Every result carries mixed output, `nextOffset`, `droppedBytes`, `unsearchedBytes`
and `omittedOutputBytes`. The result retains at most 32 KiB, independently of the
job's output cap. `droppedBytes` reports unavailable earlier output. Channel
history uses the job's byte cap and at most 4096 chunks; when this metadata cap
discards history still present in the mixed output tail, `unsearchedBytes`
reports bytes that could not be examined for the condition. A missing marker
does not establish that it never appeared in discarded history. Active
observers still examine each incoming chunk before losing it to retention.
`omittedOutputBytes` reports earlier observed output excluded from result text.
No truncation is treated as a successful match.

`BackgroundJobRegistryConfig.maxOutputWaitersPerOwner` defaults to 32 and
`maxOutputWaiters` to 256. Both are positive safe integers; reaching either bound
throws `BackgroundJobOutputWaitLimitError` instead of queuing the observation.
Each concurrent observer has its own condition, suffix and cursor. All terminal,
timeout, cancellation and matched outcomes remove its subscription and timers.

The built-in `wait_for_job` selects this mode with `output_contains` and optional
`output_stream`. It applies its usual default wall and silence bounds, returns
the actual outcome and byte cursor, and never calls `markAwaited`. Omitting
`output_contains` preserves the default exit wait, including its explicit
wait-until-exit intent. Selecting `output_stream` without a literal is refused.
A session-owned server can therefore print its marker, continue running and
allow the parent turn to finish; a host still stops its owned jobs on session
close. This is a one-shot observation, not a persistent source subscription or
automatic model wakeup.

## Live execution events

The query stream forwards `tool_executing`, progress and completed-call events
while an approved batch is running. Durable events enter the log before being
offered to the consumer; progress retains its existing ephemeral and bounded
queue semantics. A long command or output wait therefore has a live tool row
before it finishes. Observation is event driven and does not poll a timer.

Live events do not admit another provider request between partial tool results.
The batch still settles and records every required result before inference
continues, with the original result order. Closing the query iterator during
execution cancels the batch's signal and awaits its executor settlement before
releasing the recorder and borrowed resources. A tool which ignores cancellation
can outlive its abandoned execution; cooperative cancellation remains a tool
implementation responsibility.

## Skipped calls and terminal answers

A `pre_tool_use` hook returning `action: 'skip'` deliberately prevents that
tool body from running. The executor still emits the existing
`tool_executing` → `tool_completed` pair and returns the hook's explanation as
a non-error tool receipt. Its completion carries optional `skipped: true`
alongside `isError: false`, with no `inputFailure`. Denials, hook errors,
cancellation and invalid host rewrites do not receive this marker.

This is executor-owned metadata. Raw `ToolResult` properties, provider input
metadata and skip-looking output text cannot set it. A skipped nested call
marks its own completion; it does not mark an enclosing tool that actually
ran. `CompletedToolRecord` and recovered batch outcomes retain the recorded
marker without executing the call again. Strict record validation and
completion collection reject a marker other than `true`, an error marked as
skipped, or a skip combined with `inputFailure`. Legacy records omit the
field and retain their original bytes and hashes; recovery does not infer
it from their text.

`StepToolResult.skipped` preserves the same optional marker in
`StepResult.toolResults`, including `Turn.steps`, `onStepFinish` and
`stopWhen` observations. A non-error receipt therefore does not by itself
prove the tool executed.

A tool declared `terminal: true` settles the turn only when it was the sole
requested call and produced a non-error, unskipped result. A skipped terminal
call returns its receipt to the model instead of publishing it as the answer.
The same rule applies to the built-in structured output tool: a skip is no
candidate and consumes no schema correction. Existing turn limits, including
`maxIterations`, still bound repeated skips. See
[structured output review](structured-output-review.md#tool-mode-schema-corrections).

## Ordering a batch

`ToolDefinition.executionBarrier` and `defineTool({ executionBarrier: true, ... })`
opt a tool into ordering within a direct model tool-call batch. All earlier calls
settle before the barrier starts, and later calls wait for the barrier to settle.
Results remain in the model's original call order. For `[read, read, write,
read, read]`, making `write` a barrier lets each pair of reads overlap while
ensuring the second pair sees a successful completed write.

The default is absent/false. `concurrencySafe: false` still serializes a tool
against other unsafe calls; concurrency-safe calls may overlap that chain.
`concurrencySafe: true` still permits bounded parallel execution between barriers.
A barrier takes precedence over either concurrency setting. SDK builtins keep
their existing defaults; hosts can register `{ ...tool, executionBarrier: true }`
to opt selected mutation tools into ordered verification. Toolset wrappers
must retain this metadata.

A barrier orders settlement, not success. Failed, denied and recovered calls
retain the boundary; subsequent calls can inspect unchanged or partial state.
Unexpected executor/host rejection prevents dependent execution. Cancellation
before a queued call starts prevents its tool body from running. Each execution's
deadline starts when it executes, excluding time waiting behind a barrier.
Existing deadline abandonment still applies: a tool ignoring its abort signal
may continue external effects after its timeout result. Barriers provide no
rollback or guarantee that an uncooperative operation has stopped.

The scope is one direct batch, not a global lock across turns. Nested dispatches,
including `run_code` calls, belong to the enclosing execution and are not queued
on the enclosing batch's barriers. The enclosing executor closes and drains
admitted nested dispatches before reporting settlement. Mark the enclosing tool
as a barrier to isolate it from direct siblings. Inside a program, explicitly
`await` a mutation before dispatching dependent reads; a nested tool's barrier
metadata does not turn `Promise.all` into a sequential program.

## What a narrowed step may call

`QueryParams.allowedTools` narrows a turn and `prepareStep`'s `activeTools`
narrows one step; the step's list wins where it has one. The executor refuses a
call outside it, including a call to a tool the model was not shown, with
`Tool "X" is not available on this step. Available: …`. A call to a name the
`ToolManager` does not hold is answered `Unknown tool "X". Available: …`.

Both lists name the same tools: the ones the current step can call, meaning
present in the manager now, `active`, and on the step's list when there is one,
in toolset order. `(none)` means the step can call nothing. The step's list is
taken when the request is built. A name on it may since have been removed by a
live source or become deferred; neither answer offers such a name. The
unknown-tool answer does not list the whole roster, because on a narrowed
step most of it would be refused. A model
that called whatever it was told was available used to be sent back and forth
between the two answers until the run was stopped.

The same answer covers a batch run without review preparation and a call a tool
makes through `ToolContext.dispatchTool`, such as a `run_code` program's. A
`repairToolCall` hook sees the new wording in `ToolCallRepairContext.message`;
its `availableTools` is still every name the manager holds.

## Presenting observations

A generic `ToolCallView` may set `activity: 'exploration'` alongside `presentation: 'activity'`. This is an optional host presentation hint for observations, not an authorization or execution policy. Namzu CLI groups successful annotated calls and keeps their output expandable; errors use the normal failure view. The built-in read, grep and glob tools publish this hint. Custom tools without it retain their existing presentation.

A generic result view may set `outcome: 'cancelled'` when the person declined on the tool's own screen: the call did not succeed, and nothing failed. `save_skill` and the `schedule` tool's `create`, `resume` and `delete` return it for a cancelled confirmation (the `schedule` tool marks the result `data.cancelled`), with a label that says what did not happen (`Cancelled — nothing was saved`, `Cancelled — no job was created`). The CLI draws it as a muted `○` row with that label, not as `✗ … failed:`, and its `tool-end` event carries `cancelled: true`. The model still receives the refusal text.

The planning tools `task_create`, `task_update` and `task_list` present
themselves in words (`packages/sdk/src/tools/task/present.ts`): an activity
label such as `Add task · <subject>`, `Start task`, `Complete task` or `Check
tasks`, a hidden result view on success, and for `task_list` a `Current-turn
task view · N/M done` label or `No open or current-turn tasks`. No view carries
a task id, an owner or the JSON arguments; the
model-facing `output` still names the id it needs for `task_update`, and a
failure reads `No task has that id` rather than echoing it. The `data` of
`task_create` and `task_update` now also carries the task's `subject`. The
list output uses a correct plural (`Current-turn view: 1 task: …`) and names
earlier completed or failed tasks retained in storage but omitted from the
view. Its counts describe open work plus tasks created or closed in this turn,
not all durable session history.

A task removed with `task_update` status `deleted` reaches the stream as
`task_updated` with `deleted: true` (and the SSE `task.updated` event as
`deleted: true`), carrying the subject and status it had when it went. Every
other update omits the field, so a host can drop the task from its list rather
than read the removal as an update that changed nothing.

Built-in grep accepts a single regular-file path as a one-entry search. The local and guest file walkers match the root file's basename against the include pattern and never enumerate its siblings. The same cancellation, symlink and size checks remain in effect.

## What a call did, as fields

`ToolResult.output` is written for the model, and its wording (`STDOUT:` and `STDERR:` labels, the note about
credential variables that were withheld, "Edited /path: 1 replacement(s)", "Found 2 match(es)") is the model's
interface and does not change. A person is shown something else, and reading their screen out of that prose
is how those labels reached it. So a tool also reports `ToolResult.facts`, a closed union (`ToolFacts`) of what it
knew:

| `kind` | Fields |
| --- | --- |
| `command` | `command`, `exitCode`, `exitNote`, `timedOut`, `signal`, `stdout` and `stderr` as `ToolTextWindow`, `binary: { bytes }`, `background` |
| `read` | `path`, `binary`, `bytes`, `totalLines`, `returnedLines`, `partial` |
| `questions` (`ask_user_question`) | `outcome` (`answered` or `discussed`), `questions[]` of `{ question, header, options, picked, freeText, answered }`: the answers as the person gave them, never to be read back out of `output` |
| `search` (grep) | `pattern`, `path`, `matches`, `filesMatched`, `filesSearched`, `truncated` |
| `list` (glob) | `pattern`, `path`, `count`, `truncated` |
| `edit` | `path`, `replacements`, `added`, `removed`, `hunks`, `hunksTruncated` |
| `write` | `path`, `operation` (`created`, `updated`, `unchanged`, `wrote` when the earlier state is unknown), `bytes`, `added`, `removed`, `hunks`, `hunksTruncated` |
| `failure` | `reason` (`not_found`, `permission_denied`, `not_a_file`, `already_exists`, `blocked`, `needs_administrator`, `unknown_tool`, `timed_out`, `invalid_input`, `not_read`, `changed_on_disk`, `text_not_found`, `not_unique`, `invalid_arguments`), `subject`, `note` (a refused call's reason as one plain line the kernel wrote: the policy's rule, or the command guard's reason; absent when none was recorded) |

#### Exit status as an answer

`bash` does not read every non-zero exit as a failure. When the last command of the line is `grep`, `rg`, `egrep`, `fgrep`, `find`, `diff`, `test`, `[`, `git diff` or `git grep`, exit 1 is that command's answer: the result has `success: true`, no `error`, `data.exitCode` and `facts.exitCode` of 1, and `data.exitNote` / `facts.exitNote` with a short plain sentence (`No matches found`, `Some directories were inaccessible`, `Files differ`, `Condition is false`). Exit 2 and above, and every other command, still fail on any non-zero status. The model's text is unchanged (the output, or `(no output)`); the note is for hosts. The last command is the one after the final `|`, `;`, `||` or `&&`, and when it follows `&&` the status may have come from an earlier step (`cd missing && grep x f`), so that line keeps the plain rule, as does a line with a subshell, a here-document or an open quote. The `exitNote` fact is optional; a host that ignores it sees a command whose exit code is non-zero and whose result succeeded.

A `ToolTextWindow` is the first 80 lines of a stream, its last 40 and the number of lines left out between them
(`omittedLines`), with `totalLines` and `totalBytes`; neither half is longer than 6,000 characters. A stream that
is not text (a NUL, or more than 2% control and replacement characters in its first 8,000) is reported as
`binary` and its bytes are not in `stdout`. A file read is marked `binary` the same way, and the model still gets
its numbered rendering.

The executor puts `facts` on `tool_completed` and the ACP bridge on the `tool_call` update, except when a
`post_tool_use` hook replaced the output: a structured copy would undo a redaction. It also sets `failure` where
the runtime refuses a call without running it: `unknown_tool` for a name the registry does not hold, `blocked` for a
refusal by policy, and `needs_administrator` when the call's own `command` argument runs `sudo` or `doas` (read
from the argument, never from the refusal's wording). A tool that throws a filesystem error gets `not_found`,
`permission_denied`, `not_a_file` or `already_exists` from the error's `code`, with its `path` as the subject. A
person's own No is unchanged: it keeps the `declined` presentation and carries no `facts`.

The call side uses the same shapes. A generic `ToolCallView` may carry `facts` for what the call is about (`read` with a
`path`, `search` with a `pattern`, `command` with the command line) so a host headlines the row before any result
exists. `bash`, `read`, `grep` and `glob` do; their labels are unchanged for hosts that ignore the field.

`added` and `removed` on `edit` and `write` come from one real line diff of the whole file (the `diff` package's
`structuredPatch`, three lines of context, abandoned for a coarse count after 5 seconds), so a batch, an
insertion and `replace_all` are counted by what changed, two edits far apart are two lines and not the stretch
between them, and a change to the final newline only is `+1 -1` (a final newline terminates a line). `hunks` are
`ToolDiffHunk`s (`oldStart`, `oldLines`, `newStart`, `newLines`, and `lines`, each a space, `+` or `-` followed
by the line without its newline) with the context; a created file is one hunk of added lines. At most 400 rows
are carried and each is cut at 500 characters; `hunksTruncated` says rows were left out, and the counts still
cover all of the change. The model-facing receipts use the same counts: `Updated a (+2 -2) · 120 bytes` for `write`,
`Edited a: 4 replacement(s) (+4 -4)` for `edit`, each followed by one sentence saying the file on disk is now exactly this.

The `search` and `list` facts may include a `sample` of up to 20 project-relative
matches. Each entry has a path, with an optional one-based line number and up
to 160 characters of matching text. The sample is limited to 2 KiB in JSON.
The counts still describe the search, and the model receives its regular result.

A saved conversation keeps `facts` in the `tool_completed` record. `admitToolFacts(value)` reads one back into the
closed shape (any other field is dropped, and the text of a command's streams is not kept), which is what the
Desktop host does when it restores history. `execHostShell` also returns `stdoutBytes` and `stderrBytes`.

## File write receipts

The built-in `write` reports the operation observed during execution in
`ToolResult.data.fileChange`: `operation` is `create`, `replace`, `unchanged`,
or `write` when the sandbox could not establish the previous state. `unchanged`
means unchanged content; the write may still update file metadata. It includes
UTF-8 `bytes` and a full `sha256` of the submitted body; the existing `size`
field remains a JavaScript character count. These describe a successful write,
not an independent read-back verification or a cross-process transaction.

When previous state is known, `added`, `removed` and `newlineChanged` come from a real
line diff of the whole file (see the `edit` and `write` rows of `ToolFacts` above for the
counting rules and the `hunks` it carries), and `preview` holds the old and the new side of
those hunks, context included. A final newline terminates a line, so changing only the final
newline is `+1 -1`; an actual extra blank line is counted.
A generic result view may carry `declined: { note? }` when a person said No to the call at review, so it never ran. The runtime sets it on the recorded `tool_completed` of a call refused through a review answer that marked itself as the person's (see [Review policy](review-policy.md)); `label` names the call's target (its path or command, taken from the tool's `presentCall`, or the tool name) and `note` is what they said, up to 4,000 characters. A tool does not set it, and a refusal by policy never carries it: such a call keeps no presentation, exactly as before. Hosts that do not know the field draw the call as a failure with its label.

The optional `ToolCallView` diff `label` supplies an operation summary while
`path` retains the file path. CLI renders completed write receipts as diffs.

Before execution, `write` does not claim the target is new: its call view names
the path, and the CLI approval shows the full proposed replacement body with
an overwrite notice. Permission policy remains conservative: writes can replace
content and keep their destructive classification. Existing read-before-write,
freshness, containment and mutation-lock checks are unchanged. A sandbox read
failure without a typed ENOENT remains unknown rather than being reported as a
new file. This release does not add an atomic prepare/review/commit protocol
across sandbox backends or guard against external writers after admission.


`tool_completed.presentation` optionally carries the executor-produced diff to
hosts, including nested dispatches. The executor omits it on failed, truncated
or post-hook-overridden direct results and when its serialized size exceeds
`maxToolOutputChars`. Presentation failure never changes the mutation result.
Hosts can fall back to the retained result text when the view is absent.

## A tool's own output cap

A tool can set a tighter model-visible cap for its own results with `maxOutputChars` on its definition
(`defineTool({ maxOutputChars })`). The turn's `maxToolOutputChars` still applies and the smaller of the two wins,
including when a host turned the turn cap off with `0`; a value that is not a positive finite number is ignored. A
result over the tool's cap is saved in the session's `tool-results` folder and shown as a head-and-tail preview that
names the file, exactly as any other oversized result is. The same cap applies to the tool's result when another tool
calls it (`dispatchTool`) and to model text that differs from the host text. A tool that declares `selfLimitingOutput` is still
bound by its own `maxOutputChars`.

`tool_completed.savedPresentation` is the journal-only counterpart for every other
call: one label line of at most 200 characters (the call's own `presentCall` label,
or the generic label from its arguments), or, for a command, its first line as a
`terminal` view with empty output. It never holds output and is absent when there
is no label to keep (a call whose only label would be a dump of its arguments).
Live hosts keep drawing the real result and ignore it; a host that replays history
reads `presentation ?? savedPresentation`. Failed calls carry it too, except the
cancelled and declined shapes above, which are unchanged. Engine-run tools get the
same field from a name map in the harness session.

## Reusing available evidence

When a tool result is shortened, its retained-output path identifies the saved
observation, not the original input. The SDK directs recovery through available
host-authorized tools without assuming that workspace `read`/`grep` tools can
access internal storage. A fresh observation cannot recover earlier contents.
Hosts with conversation search supply their specific recovery route. The notice
does not grant access, guarantee recovery, or replay the original action; it
shares the existing preview cap and may be shortened at very small limits.
Previously recorded previews keep their original text.

The coding-agent doctrine distinguishes successful tool observations from
intentions, failures and unverified reports. A successful write's exact input
is usable prior content on a later turn; the doctrine no longer demands an
unconditional read before every edit. Missing, partial or invalidated evidence,
external changes, freshness-sensitive actions and project/tool requirements
still call for a targeted observation. Exact-match edit failures require
inspection and replanning rather than forcing stale content onto the file.
Source selection also follows the question's time: an earlier observation or
its retained original can answer a historical question, while a fresh read of
a changed file cannot establish its past contents. Missing historical details
must be reported as unavailable rather than replaced with current values.
This generic rule does not assume that a host provides a history search tool;
capability-specific retrieval instructions belong to hosts that mount one.
Reported identifiers must keep their exact spelling, including case and
diacritics, rather than being translated or normalized with surrounding prose.
This is provider-independent model guidance, not a cache, permission grant or
promise that the model will never choose an extra read. Conversation replay
continues to carry complete tool arguments and results when not compacted.


## File changes between observation and edit

`edit` compares an available content fingerprint before applying any operation,
even when the requested anchor still matches. A difference refuses the edit
without writing and asks the model to read the current file before replanning.
This applies to both host files and sandbox files. Successful sandbox edits,
like host edits and writes, advance the observation to their resulting content.
An unchanged byte count does not bypass the content-hash comparison.

SDK hosts can pass a `createFileReadTracker()` instance as `query`'s
`fileReadTracker` option across multiple turns. Without it, the executor creates
a turn-local tracker. Keep instances isolated by conversation and filesystem;
do not share observations between independent agents or unrelated sandbox roots.
The tracker retains hashes and path membership, plus the body of up to 128 files
whose latest observation was the whole file (a full read, a full write or an
edit's result; none over 512 KiB, none after a windowed read), which a host can
read through the optional `fullBody(key)` and `fullBodyPaths()` to show what
changed under the model; `recordFullBody(key, content)` moves both the
fingerprint and the kept body to a new whole-file observation. It is not
an inventory of what the model currently sees. A missing fingerprint remains
unknown; custom boolean-only trackers retain their earlier behavior.

A successful built-in full-body write calls `recordRead(key, content, toolUseId)`.
The optional third argument records the execution witness returned by the
optional `FileReadTracker.writeCallId(key)` method. Transparent tool wrappers
can preserve this evidence by forwarding the original `ToolContext`; a name
or a successful result alone cannot supply it. An identical later observation
preserves the witness; a changed or unknown observation clears it. Custom
trackers may omit this method and retain their existing mutation checks.

A successful built-in edit calls the optional `recordEdit(key, content, toolUseId)`
instead, and `recordRead(key, content)` where the tracker does not implement it
or the call has no id. `recordEdit` advances the observation the same way, and
additionally appends the call to the path's chain — but only where the ledger
already held a fingerprint for the content this edit ran against and a write
witness beneath it; otherwise the chain is cleared and the observation stands
alone. `editChain(key)` reports that chain as `{ rootWriteCallId, editCallIds }`
and is defined exactly when `writeCallId(key)` is not, because an edited body is
no longer the write call's body. A full-body write starts a fresh chain, and a
later observation that clears the witness clears the chain with it.

A successful built-in `read` that returned the file WHOLE calls the optional
`recordFullRead(key, content, toolUseId, renderedFingerprint)`, and
`recordRead(key, content)` where the tracker does not implement it or the call
has no id. It advances the observation exactly as `recordRead(key, content)`
does — always with the whole file, never the window — and additionally records
that the body is visible in that call's receipt. `renderedFingerprint` is of the
tool's own `output` string, not of the body: the body survives only as the
line-numbered rendering the receipt carries, so a consumer checks the receipt it
can see against this before referencing it. `readWitness(key)` reports
`{ callId, renderedFingerprint }`. A windowed read never calls this — a window
proves nothing about the rest of the file — and the witness is recorded only
where no write witness or chain survives the observation, because a write-rooted
body is one the model composed and the chain can be replayed onto. It is cleared
by exactly what clears a write witness, and additionally by any `recordEdit`: a
read roots no chain, so there is nothing to carry the body forward through an
edit. Trackers may omit both methods and keep their existing behavior.

A mutation refused for drift — `edit` on either branch, and `write`'s
fresh-overwrite check — calls the optional `recordDriftObserved(key)` before it
returns the refusal. That branch has just read the real file, so it is the one
place the disagreement is known for free; it records no body, because writing
what it read would re-baseline the very comparison that refused. The flag leaves
`fingerprint`, `hasRead`, `writeCallId`, `editChain` and `readWitness` exactly as
they were, so the next mutation is refused on the same comparison, and any later
observation clears it. `driftObserved(key)` reports the flag, which is how the
[derived work context](step-context.md#derived-work-context) stops referencing a
body it has been told is behind disk without a filesystem check of its own.
Trackers may omit both methods and keep their existing behavior.

A later `recordRead(key)` without content clears the old fingerprint and witness while
retaining path membership. Unknown newer content cannot establish that an older
body is still the latest observation. The runtime's [derived work context](step-context.md#derived-work-context)
can reference a successful write's visible body when it matches this ledger;
that reference does not skip mutation-time disk checks.

The CLI shares a tracker between ordinary turns for each conversation within a
live agent session, and seeds it from that conversation's own messages the
first time a turn asks for it. A resumed conversation, a `--resume` or
`--continue` turn, and a fork all arrive as a conversation the process has not
served before, so each is seeded from the history it was given and never from
another conversation's. The ledger itself is still not persisted: nothing is
written to a session store, and a restarted CLI rebuilds what it can by
replaying the transcript rather than by reading a ledger back.

`seedObservationLedger(messages, tracker, { workingDirectory, additionalDirectories, sandboxed })`
is that replay, exported for a host that keeps a tracker per conversation and
has just restored one. It walks the history under the same visibility rules and the
same bounds the [derived work context](step-context.md#derived-work-context)
applies — one implementation, so a path one of them establishes is a path the
other admits. A `write` whose call and successful receipt are both intact
restores its body and its witness, and the `edit` calls above it are replayed
hop by hop to restore the chain. A `read` never supplies a body: the line
numbering is not undone to recover one. It can only settle a body already
reconstructed, by rendering that body forward through the read tool's own
renderer and comparing the whole rendering against the receipt — so a read
showing exactly that body keeps the witness, and a read that was windowed, that
shows something else, or whose receipt compaction cleared withdraws it. On the
mutation side a cleared receipt, a hop that no longer applies, a body past the
bounds and a call whose arguments run past what a replay reads as evidence each
withdraw whatever the pass was holding for that path, and so do the two cases
where the transcript settles no outcome at all. A call it never answered —
including the unknown-outcome result the runtime's own repair writes for one —
may have landed with the file half written, and nobody can say. A mutation it
refused is a tool's own report about that path, a drift refusal above all, made
after reading the disk and finding the body this ledger holds is not the body
there; restoring that fingerprint would undo a safety observation the transcript
is still carrying in words. A call a `pre_tool_use` hook SKIPPED withdraws the
path too, and is the one refusal that does not arrive as an error: the hook
declined the call, so nothing failed and the receipt is an ordinary success. It
is recognised by the sentence the runtime writes for a skip, through the same
function that writes it, because a skipped `write` read as a successful one
would restore a body that never reached the disk and have the next edit refused
for a drift the ledger itself invented. Each of those costs the path it names
and no other.

Replay reads no file's CONTENT; every body it restores is one the visible calls
rebuild exactly. The one thing it does touch the filesystem for is the key each
entry is filed under. A ledger entry identifies a file, not a spelling, so
`read`, `write` and `edit` all key on the path canonicalized through its
symlinks — and a seed has to file its entries where those tools will come
looking, or the fingerprint it restores is one no mutation ever checks and no
drift refusal can ever withdraw. So the paths named in the history are resolved
the way the tools resolve them, before the walk; a path that no longer resolves
inside the directories this turn may reach is left unkeyed, and the mutation that
named it stops the pass rather than being filed somewhere approximate. Under a
sandbox the keys are the paths as written, as they are for the tools, and no
host path is consulted. That flag describes the turn doing the seeding rather
than each turn in the history: a conversation whose earlier turns ran without a
sandbox and is resumed into one is keyed in the space its current tools use, so
the fingerprints it restores describe the other filesystem's files, and the
first mutation of each path is where that is caught.

A fingerprint restored this way is a claim derived from history, and the
mutation checks above still compare it with the real file before anything is
written: a file changed while the session was closed is refused there, and that
refusal's drift flag withdraws the path from the projection.

Content-backed observations, and only those. A path whose body could not be
reconstructed is left OUT of the ledger rather than entered without a
fingerprint: `hasRead` is the read-before-overwrite refusal, and granting it with
no body to compare would admit a full overwrite of a file that may have changed
while the session was closed. A seeded ledger is therefore never weaker than the
empty one a resume starts from — every path it does not restore behaves exactly
as it does with no seeding at all. A path the conversation only ever READ
establishes nothing either, because a window proves nothing about the rest of
the file.

Hosts can call `replayFileComparisonBodies(messages, context)` to get bounded comparison baselines from visible full writes, complete numbered reads and edits that can be replayed over them. A body recovered from a numbered read has an ambiguous final newline. Use these bodies to decide whether to request a fresh read. The helper reads no file content and leaves the mutation ledger untouched.

Three things seed nothing at all, each leaving the conversation the empty ledger
it has always had. A history naming more than 1,024 distinct path spellings —
the ones only `read` names included, and two spellings of one file counting
twice — which is resolved whole or not at all rather than in a prefix that
cannot say what a mutation replaced. A tool call id claimed by two calls or
answered by two receipts — `read` included, because the receipt that was hidden
could be the observation that withdrew a claim. And a mutation no path can be
recovered from, whatever the transcript says came back to it: one declaring no
`path`, one whose path no longer resolves inside the directories this turn may
reach — a refused write to a path outside them is one of these, since a key is
what withdrawing one path rather than the whole pass takes — or one whose streamed
arguments could not be read (cut off or malformed; see
[Unreadable tool input](unreadable-tool-input.md)), which are recorded as `{}`
with the raw buffer kept only as `metadata.partialArguments`, what the model
was saying rather than what ran. A merely LARGE call is none of these: the argument bound
governs what may be believed, not what may be attributed, so an oversize `write`
withdraws its own path's body and leaves every other witness in the conversation
standing. Attribution is not unbounded, though — it is reading JSON, and for a
`write` the string being read is a whole file body. Each call's path is read at
most once per seeding and never at all past about a megabyte of arguments, some
thirty times the evidence bound: an oversize-but-ordinary write stays
attributable and the pathological one is a mutation that can be placed nowhere,
which is the third case above.

`resumeSession` and `query`'s checkpoint path do the same for a turn, from the
history as repaired rather than as checkpointed, so the ledger describes what
the model is about to be shown — plus whatever of an owned resume turn already
ran. That turn is held out of the repaired history because the resume plan still
owns it, and it is put back at the end; but the plan does not merely re-append
it, it EXECUTES the calls in it that never started, and those tools read this
ledger. So the seeding cannot wait for the turn to be re-appended — it would
refuse the very write the resume exists to carry out — and folds in instead
exactly the calls a completed scan recovered an outcome for. A recovered `write`
restores what it put there; the unknown-outcome result written for an
interrupted one withdraws the path; and a call the scan proved never started is
left out, because the file it names is untouched and it is about to run. A
seeding that fails does not fail the resume: the turn continues with the empty
ledger it would have had, and says so at debug. Shell writes and third-party
tools that do not record observations are outside this contract.
The runtime checks the body read at admission, under its own mutation lock; an
external writer can still race after that read. This is not filesystem-level
compare-and-swap or continuous file watching.

`runtime/query/__tests__/file-observations-cross-turn.test.ts` exercises a
successful write, a same-size external change, refusal on a subsequent query,
and successful recovery after reading current contents. The builtin stale-file
suite also covers sandbox drift, matching anchors and successive own edits.

## Recovery after an interrupted effect

`resumeSession` distinguishes a tool that completed from one that merely started.
If a command changed external state but the process died before recording its
result, its outcome is unknown. The runtime answers that checkpointed call with
an explicit unknown-outcome result and does not automatically execute it again.
Completed results are reused; calls proven not to have started can continue.
A model may then inspect current state before deciding on further work. This is
not an exactly-once guarantee for arbitrary external systems.

On resume the runtime reads the turn's `tool_executing` and `tool_completed`
records from the session log as a `ToolExecutionSnapshot`: `complete` and
selected `records`, keyed by call ID.
Each `ToolExecutionRecord` has `status: 'started'` or `status: 'completed'`;
a completion includes its result/error fields. A later start supersedes an
older completion, so an interrupted retry is not mistaken for its earlier
attempt. IDs must identify calls uniquely within the turn. The runtime checks
the requested ID and tool name before reusing a record.

`tool_completed.inputFailure?` and `CompletedToolRecord.inputFailure?` carry a
trusted admission category: `invalid_json`, `schema_validation` or
`input_truncated`. They describe unrepaired model arguments, rather than every
error result. Policy refusals, cancellation, host-modified input and unsafe
prepared-value cloning omit the field. Recovery retains verified classifications
without parsing error text or rerunning validation. Legacy records remain
field-free. [Tool-mode structured corrections](structured-output-review.md#tool-mode-schema-corrections)
use this evidence to account a pending batch after all its results are restored.

`tool_completed.skipped?` and `CompletedToolRecord.skipped?` separately retain
a verified pre-tool hook skip. A recorded skip remains non-error and
unexecuted on recovery; the runtime neither replays it nor upgrades its
explanation into a terminal or structured answer. An interrupted start with
no trustworthy completion remains unknown rather than being classified as
skipped.

Disk recovery scans only the JSONL metadata, without loading retained outputs
or compaction attachments: 64 KiB reads, at most 256 MiB per log, 4 MiB per
record and 4,096 selected IDs. It validates turn ownership, sequence, UTF-8 and
source stability. An incomplete final fragment makes the snapshot incomplete;
other malformed records, exceeded bounds and unavailable sources are refused.
Retrieval does not repair the log. Normal execution-store initialization retains
its existing torn-tail repair behavior when resuming a writer.

For stores without the optional method, the runtime validates a strict
`readEvents` result. That fallback inherits the custom store's read/allocation
costs; it does not provide the disk scanner's I/O bounds. Missing, incomplete or
contradictory execution evidence yields unknown outcomes rather than permission
to repeat calls. Cancellation propagates.

An explicit answer to a validated durable question owns re-entry of that
question's tool, even if its event store is unavailable. It does not authorize
re-entry of interrupted siblings. Tools using `requestPause` must make their
own pre-pause work safe to re-enter; a question answer cannot undo an external
effect. An ordinary tool approval does not override a recorded unknown outcome.

## Repeat-call advisory

`RepeatCallTracker` (`runtime/query/repeat-call.ts`) watches every tool call by
`(name, stableStringify(input))` and is enabled by default (opt out with
`repeatCallAdvisory: false`). At `notifyAfter` identical calls (default 3) it
attaches a mild note; at `escalateAfter` (default 5) the wording escalates.
Neither ever refuses: polling for a long-running job to finish is the same
call by design, so a repeat that keeps succeeding is only ever noticed. A
repeat that keeps FAILING identically is different — after
`refuseFailedAfter` consecutive identical failures (default 4) the next
identical call is refused instead of run. The streak compares hashes of actual
error, output and rich content; different failures restart it. A successful
execution resets its own streak. A successful call that is not trusted read-only
also resets prior streaks, allowing a new check after a possible repair. Denials,
recovered receipts, failed repairs and unrelated reads do not reset them. This
permits another experiment, not proof of progress; turn budgets still apply.

The batch is reviewed before execution. A repair and an already refused check
emitted together do not establish a dependency: the model should wait for the
repair result and check in the next batch. Concurrent reads retain their normal
execution semantics.

Delivery rides the last `tool_result` of the settled batch, appending the advisory text to that result's content —
when that content is a plain string. A structured result (an image, a
document, an MCP resource block) has no string slot to append to, so the
advisory instead arrives as its own message immediately after the complete
tool-result batch, carrying `runtime-context` provenance
(`{ type: 'runtime-context', kind: 'repeat-call' }`) rather than an empty
`source`, so it is never mistaken for operator input on export, resume or in
a previous-prompt editor.
