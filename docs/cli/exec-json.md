---
type: Reference
title: namzu exec --json
description: The headless one-shot as a stream for host UIs — one NDJSON event per line on stdout, the session and turn ids it reports, how --session binds history, the one-active-turn refusal, and what each exit code means.
resource: packages/cli/src/commands/exec-json.ts
tags: [cli, headless, streaming, ndjson, sessions]
status: stable
generated: { by: process:claude-code, at: 2026-09-21T00:00:00Z }
---

# `namzu exec --json`

`namzu exec --json` runs one prompt as one turn, exactly as `namzu exec` does,
but instead of printing the final text it writes one JSON object per line to
stdout as the turn unfolds. A host process — a desktop app embedding namzu, an
editor extension — line-scans stdout and renders the turn live. Earlier
releases called this command `namzu run-stream`; the events and their fields
are unchanged.

```bash
namzu exec --json --session my-window-7 "refactor the parser" \
  | jq -c 'select(.kind == "tool-start" or .kind == "done")'
```

It takes the same options as the default mode (`--provider`, `--model`,
`--account` ([accounts](accounts.md#starting-on-an-account)), `--effort`, `--permission-mode`, `--cwd`, `--skills`, `--gate`, `--trust`,
`--output-schema`, `--mcp-config`, `--add-dir` ([added directories](add-dir.md#headless-runs)), the limit flags, the [per-run flags](run-flags.md) and the `[permissions]` config table),
except `--continue`, `--resume`, `--fork-session` and `--wait-for-provider`, which are refused by
name rather than ignored. With `--output-schema <file>` the settled answer in
`done.text` is JSON bound to that schema; a schema that cannot be loaded is an
`error` event and exit 0, because the caller can fix it. See
[Exit codes of `namzu exec`](exec-exit-codes.md#a-structured-answer---output-schema).

An empty or whitespace-only value for `--permission-mode`, `--output-schema`,
`--resume` (`-r`), `--model`, `--provider`, or `--cwd` emits an `error`
event followed by `done` and exits 64 before starting a model session.

## Settings for unattended runs

`namzu exec` and `namzu -p` accept two settings flags in every output mode.

- `--strict-config` stops with exit status 78 when a loaded settings file contains an unknown key or an invalid value. The diagnostic goes to stderr and names the file, the setting, and how to fix it.
- `--ignore-user-config` skips `$NAMZU_HOME/config.yaml`. Project and local project settings, managed settings, credentials, and saved sign-ins still apply.

Combine the flags to validate the settings used by a run without loading your personal settings. Folder trust still comes from `$NAMZU_HOME/trust.json`. Pass `--trust` to accept the target folder for one run.

## Explicit input and output formats

`namzu exec --print` (or `-p`) explicitly selects headless execution; `exec`
is already headless. `--output-format text` prints the final text,
`--output-format json` prints the native final-result JSON value (the same
formatter as `namzu --format json exec` and `namzu --format json -p`), and `--output-format stream-json`
is an alias for the existing `--json` event stream. Conflicting `--json` and
non-streaming output formats are refused.

If `preferences.json` cannot be loaded, `exec` exits 78 before starting a
turn. Streaming output writes an `error` event naming the file and the
problem, followed by `done`. With `--output-format json`, the diagnostic
is written as JSON to stderr and stdout stays empty.

`--format yaml` prints that same result object as YAML (the way `--format yaml`
prints the object of any other command), also for a partial result after a
failed run; only the default text format prints the bare answer. With `-q`, no
status line reaches stderr in any of these formats (`--output-format text`,
`--output-format json`, `--format yaml`); a warning still does.

The final result (`--output-format json`, `--format json`, `--format yaml`) carries, besides
`text`, `usage`, `budget`, `outcome`, `claimMismatch`, `goalEnding` and
`handedBack`: `sessionId`, the conversation the run was kept in (an id nothing
can open with `--resume` when the run kept no record); `subtype`, how the run
ended (`success`, `max_turns`, `budget`, `timeout`, `refused`, `rejected`,
`cancelled`, `paused`, `provider_error`, `error`, or `stopped` for a stop reason
not listed); `numTurns`, the model calls its turns made, summed (absent when the
kernel reported none); and `durationMs`, wall-clock milliseconds of the run.
If a turn fails or pauses before producing any answer text, these formats
still write a result to stdout with `text: ""`, `sessionId` and `subtype`.
The diagnostic goes to stderr. The exit status is 1 for a failure and 75
for a pause.

The `done` line of the stream carries `iterations` and `durationMs` for its turn. Without these flags, existing
formatting and stdin behavior are unchanged.

When a model refusal ends the run, its explanation, if supplied, is printed in
text output and included as `text` in the final result. The result has
`subtype: "refused"` and the command exits with code 1.

`--input-format text` treats stdin as prompt text, even with streaming
output. Alongside a prompt argument it is appended inside `<stdin>` tags;
without one it supplies the prompt. Without `--input-format`, `--json` keeps
its existing optional JSON `Message[]` history input described below.

`--input-format stream-json` requires `--json` or `--output-format stream-json`
and a pipe on stdin, with no prompt arguments. This is **Namzu's native input
format**, not a compatibility promise for another program's wire protocol:

```json
{"role":"user","content":"Inspect the parser"}
{"role":"user","content":"Now explain the result"}
```

Each nonblank line is a JSON user message with nonempty string `content` and
an optional finite numeric `timestamp`; Namzu assigns the runtime timestamp.
Other fields, roles and runtime provenance are refused. UTF-8 split across
chunks, CRLF, blank lines and a final line without a newline are supported.
One line is limited to 1 MiB. A malformed first line starts no session; a
malformed later line reports an error and closes the session without starting
another turn.

The first complete line starts a turn **before stdin closes**. Further lines
are processed sequentially in the same agent session, after the previous
turn's settled history and any workflow reports. Each input turn emits its
own `done`; `init` is emitted once. EOF closes the session. A paused or busy
turn stops the input run instead of starting another turn over it. Explicit
`--session` uses the same persisted conversation throughout; without it the
whole input run stays in memory, also with `--no-session-persistence`.
The configured/flag dollar budget is shared across turns, not reset per line.

## The stream

Every stdout line is one JSON object with a `kind`. Logs go to stderr as
NDJSON, from the first record the process writes (the start-up records
included, whatever `--log-format` says), so stdout stays a clean protocol
stream and a host can parse every stderr line as JSON.

| `kind` | When |
|---|---|
| `init` | Once, before the turn and after any notices: `cwd`, `provider`, `model`, `permissionMode`, `tools` (names), `mcpServers` (`name` and `status`, `connected` or `failed`), `slashCommands`, and `sessionId` when `--session` bound one. |
| `delta` | Assistant text as it streams. Earlier deltas may include progress, or an answer later rejected by verification. |
| `reasoning` | A reasoning block, when the model exposes one. |
| `tool-start`, `tool-progress`, `tool-end` | Around each tool call, keyed by `toolUseId`. |
| `tool-input-unreadable` | A tool call whose streamed arguments could not be read, before its `tool-start`: `toolUseId`, `turnId`, `inputError` (`reason` is `truncated`, cut off, or `malformed`, not valid JSON; with the other `ToolInputError` fields, see [Unreadable tool input](../sdk/unreadable-tool-input.md#what-a-host-sees)) and `partialArguments`, the first 16 384 characters of what arrived. The call is not run, and its `tool-end` is an error. |
| `usage` | Token and cost totals, and the budget snapshot. Carries `sessionId` and `turnId`. `totalTokens` is the turn's spend so far, input plus output; `outputTokens`, `inputTokens`, `cacheReadTokens` and `cacheWriteTokens` split it, all cumulative for the turn. `inputTokens` is the whole prompt on every driver, fresh input plus cache reads and cache writes, so the same prompt reads the same on Anthropic, Bedrock and Codex; `cacheReadTokens` and `cacheWriteTokens` are the parts of it served from, or written to, the cache and are not added on top. `contextTokens` is the size of the context now, cache included, and not a spend. |
| `task`, `job`, `context` | Task-list changes, background jobs, and compaction. |
| `provider-fallback`, `capability-warning`, `history-repair` | Notices about how the request was served. |
| `notice` | Something the host should show but that is not a failure: a config notice, an MCP policy refusal or discovery change (including a changed definition held at its earlier version), or a turn that ran but could not be saved. MCP refusals are reported before the turn; changes discovered during it are reported before `done`. |
| `paused` | The turn parked with a checkpoint (a provider wait or a decision): `turnId`, `checkpointId`, `reason`, and any retry guidance. |
| `error` | A failure, in band. A refusal to start a turn in a busy session has `code: "turn_in_progress"` and names the active turn. An invocation stopped by SIGTERM, SIGHUP or SIGINT writes one with `code: "terminated"` just before its last `done` (see below). |
| `done` | Always last. `text` is the settled answer — use it, not the concatenated deltas. Carries `sessionId`, `turnId` and `stopReason`, and `outcome` when the turn kept a [record of what it changed and what checked it](../sdk/turn-outcome.md), and `claimMismatch` when the answer says a check passed and that record says otherwise ([the answer against the record](../sdk/turn-outcome.md#the-answer-against-the-record)): `claim`, `said`, `quote`, `record` and `recordSays`. It is absent in every other case, and shadow only. `backgroundWait` (`finished`, `ceiling` or `interrupted`) when the run stayed open for [background work still running after the last turn](background-jobs.md#learning-that-it-ended) (absent when it did not wait; at `ceiling` a `notice` event carries the line saying the work was stopped). `handedBack` (`kind`, `blocker`, `tried`, `needed`) when the model [handed the task back to a person](../sdk/hand-back.md) (only with `--hand-back` or `handBack.enabled`; the process still exits 0 here, and `namzu exec` exits 3). `goalEnding` (`goalId`, `ending`, `sentence`, `refusals`, and `handedBack` when the goal ended because the model handed the round back) when a goal confirmed by the record [ended in the command](goals.md#what-you-see-and-scripts); `exec` sets no goals today, so it is not yet present. |

If a started turn ends with an `error` and supplies no settled answer event,
its final `done` carries `stopReason: "error"` and the error message in `text`.
With `--output-schema`, a failed turn leaves `text` absent. The `error` event
carries the failure details in either case.

## History: `--session`

With `--session <key>`, the turn is bound to a persisted conversation in the
working directory's project. The key is the host's own id for the
conversation — any string — and is recorded as an external reference of the
session, so the same key finds the same session on the next call and survives
an index rebuild. Prior turns are the session's context, and the settled turn
is appended to the session log, where `namzu history --session <key>` reads it
back.

A key that is itself the id of one of this folder's conversations opens that
conversation, so `--session <id>` carries on the very session `namzu exec
--resume <id>` would, with its history. An id that belongs to a conversation in
another folder is refused with a message naming `--resume` and `--cwd`, rather
than keying a new, empty conversation under the same text. Any other string,
including a UUID with no conversation behind it, is a host key and starts one.

To read a text prompt from stdin, pass `--input-format text` and omit the
prompt argument. A lone `-` is refused in streaming output mode with exit 64.

Without `--session`, prior history may be supplied on stdin as one JSON
`Message[]`, and no conversation journal is persisted: the call uses an
in-memory session log without opening a durable conversation store. Explicit
`--no-session-persistence` selects the same mode; combining it with `--session`
is refused rather than silently ignoring the keyed history. This does not
disable other project state or explicitly configured telemetry exports.
A run without `--session` is not kept, so the `sessionId` on its events
(`usage`, `done`) is an id nothing can open with `--resume` or `--continue`.
Every event of such a run that carries a `sessionId` also carries
`resumable: false`; a run bound to a conversation by `--session` omits the
field, and its `sessionId` can be resumed. `sessionId` on a stateless run is
deprecated and will be removed in a future major release. A host should read
`resumable` before storing an id, and pass `--session` when the run has to be
resumable.
Invalid or provider-incomplete tool history is refused before a turn starts.
A tool call's `metadata.inputError` (see
[Unreadable tool input](../sdk/unreadable-tool-input.md#what-a-host-sees)) is
checked too: `reason` must be `truncated` or `malformed`, `length` and
`precedingLength` non-negative integers, `parseError` a string, and the
optional `offset`, `outputTokens` and `reasoningTokens` non-negative integers,
`finishReason` one of the four and `finishDetail` `context_window`, since the
model is told about that call from them.

A message may carry `id` (`BaseMessage.id`, the durable record it came from —
see [Session log](../sdk/session-log.md#a-hosts-cached-messages)); it is
accepted and kept, never stripped or required. This stream's own events do
not yet surface a message's `id` as it happens — a host rebuilding
`Message[]` purely from this stream's `delta`/`tool-start`/`tool-end` events
has none to attach — but a host that instead reads a prior turn back from
`namzu history --session <key>` gets the real id on every message, and can
feed that history into a later stateless call unmodified.

**One turn at a time.** A session has at most one active turn. A call against
a session whose last turn is still running, or is paused, does not start a
second one: it writes an `error` event with `code: "turn_in_progress"` naming
that turn, then `done`, and exits 75. Continue the active turn with
`namzu drain --store <home> --session <id>` (the home and the session id are all
it needs), close it with `--abandon` added to that command, or use another
session.

**A turn interrupted before its first checkpoint is closed for you.** If a
process died (Ctrl+C in the first seconds, a crash, a kill) before the turn's
first checkpoint, nothing can continue that turn and nothing else would ever
close it. The next call on that session writes one `notice` event saying it
closed the turn, records the turn as abandoned in the session log, and starts
the new turn; it does not exit 75. A turn that did reach a checkpoint is left
alone and refused as above.

If the stdout pipe closes and a write detects it, the command cancels any
active turn, releases the session lease, and exits 0. A follow-up invocation
can use the same session immediately.

## Exit codes

Every failure is reported in band first. The exit code then says whether the
caller can reach the turn it asked for by changing what it sends.

| Code | Meaning |
|---|---|
| 0 | A turn started (whatever its outcome — render it), or the caller can fix the request: an unknown option, no prompt, a bad `--cwd`, an unknown permission mode or provider. |
| 1 | Nothing the caller sends changes it: no provider available, a missing credential or driver, a declared tool server that is not there, a conversation that cannot be opened, a command file that will not parse. |
| 64 | A skill named by `--skills` is unknown, disabled, or unreadable (the stream emits an `error` event for each and ends with `done` before the turn starts); or a flag value is missing, the gate retry count is invalid, or a lone `-` was supplied as the prompt. |
| 75 | The session already has an active turn. Try again later, or resume or abandon that turn first. |
| 77 | The folder has not been trusted; only a person can change that. |
| 78 | `preferences.json` could not be loaded. Repair the file named in the `error` event. |
| killed by the signal | Stopped by SIGTERM, SIGHUP or SIGINT. The last two lines are `{"kind":"error","code":"terminated",…}` and the stream's only `done` (when stdout is still there to write to); no event after those two is written. The session's lease was given back first. Mid-turn, the `done` is `{"kind":"done","sessionId":…}` and the turn is left interrupted, so the next call on the session closes it (when it never reached a checkpoint), or `namzu drain` continues it (when it did), at once. After the turn settled, while the session is still closing (a slow `session_end` hook, say), the error's message says the turn ended and is recorded, and the `done` is the turn's own, with its `turnId`, `text` and `stopReason`. |

See [Exit codes of `namzu exec`](exec-exit-codes.md) for the default mode,
which also uses 64 for other argument errors.
