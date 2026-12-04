# @namzu/ag-ui

## 6.0.0

### Major Changes

- d2d9d50: The `zod` peer range is now `^4.6.6`; it was `^4.1.0`. The advisory GHSA-mrhx-c7xc-m3w5 (zod can exhaust memory validating oversized constrained collections) is fixed only from 4.6.6, so zod 4.1.0 through 4.6.5 no longer satisfies the peer. If your project resolves one of those, upgrade zod to 4.6.6 or later (`pnpm add zod@^4.6.6`); nothing else changes.

## 5.0.1

### Patch Changes

- 861c1f9: Command output no longer shows terminal escape codes in Desktop or to an AG-UI client. Since the kernel started passing a command's output on as it was printed, Desktop's live tool row and the adapter's `TOOL_CALL_RESULT` (and `fromNamzuMessages` for stored results) carried colour, cursor and link codes as text, and a progress bar as every one of its redraws. Both now show plain text with a bar at its last frame. `@namzu/sdk` adds the export `plainTerminalText(text)` they use; a host of your own that shows output can call it too. Only the results of `bash`, `job`, `wait_for_job` and `run_code` are read as terminal output; any other tool's result is sent as it is. `@namzu/ag-ui` now needs `@namzu/sdk` 70.1.0 or later (its peer range is `>=70.1.0`), because it imports this export: with an older SDK the adapter fails to load, so update both together. A bash progress line cut to its last 160 characters no longer starts inside an escape sequence.

## 5.0.0

### Major Changes

- 02fbb14: `@namzu/ag-ui` now speaks AG-UI protocol 1.0 (`@ag-ui/core`, `@ag-ui/encoder` and `@ag-ui/client` 1.0.4, which use the `zod` you install instead of bundling a zod 3 copy). Upgrade if you want zod 3 out of your dependency tree; stay on 4.0.0 if a client you control still sends protocol 0.x content.

  What breaks:

  - A message with a 0.x `binary` content part (`{ type: "binary", mimeType, data }`) is no longer accepted. The HTTP endpoint answers 422 `Invalid AG-UI RunAgentInput.`, and `toNamzuMessages` throws `AGUIRequestError` (422, `INVALID_MESSAGE_HISTORY`) naming the replacement. Clients on `@ag-ui/client` 0.x that attach files must upgrade to 1.x, or send an `image` or `document` part with `source: { type: "data", value: <base64>, mimeType }`.
  - The `AGUIMessage` and `RunAgentInput` types are `@ag-ui/core` 1.0's: user content parts are `text | image | audio | video | document` (no `binary`; sources are `data | url | file`), a `tool` message's content is `string | parts`, and `tools` and `context` are required on the type though a request may omit them. TypeScript code that switches on `part.type === "binary"` or assumes a tool message's content is a string no longer compiles.
  - A frontend tool result sent as media parts is refused with `AGUI_RESUME_INVALID`; text, or text-only parts, still reach the tool as text.
  - `input` handed to your `createQuery` keeps fields the protocol does not define on the request, its messages, tools and context (they used to be dropped); read only the fields you know.
  - If your application also depends on `@ag-ui/client` or `@ag-ui/core` directly, move them to 1.0.4 as well; 0.x and 1.x should not be mixed in one application. The `zod` peer range of this package (`^4.1.0`) is unchanged.

  `toNamzuMessages` also now carries a tool message's inline image and document parts into the SDK's tool result blocks (it refused every parts-shaped tool message before); URL and file-handle sources and audio/video are still refused. Nothing else in the exported API changed.

  New request limits, and one new refusal. A request inside `maxRequestBytes` used to be able to make validation allocate over 1 GB (one issue object per element of a body like `[1,1,1,...]`) before your `createQuery` ran. The adapter now counts each collection first and answers 422 with code `REQUEST_LIMIT_EXCEEDED` (message names the collection and the option, no request data) when one is over its limit, and validates messages one at a time. New `AGUIAdapterOptions`, all positive integers:

  | Option                   | Default |
  | ------------------------ | ------- |
  | `maxMessages`            | 20,000  |
  | `maxPartsPerMessage`     | 1,000   |
  | `maxToolCallsPerMessage` | 1,000   |
  | `maxTools`               | 2,000   |
  | `maxContextEntries`      | 1,000   |
  | `maxResumeEntries`       | 1,000   |

  A client that legitimately sends more than a default (for example a history of over 20,000 messages) now gets 422 where it got through before; pass a higher value for that option to accept it. A limit option passed as `null` (a JavaScript caller; the types already forbid it) used to be read as unset and is now refused at construction with a `RangeError`, for the new options and for `maxRequestBytes`, `maxEventBytes`, `maxPendingEvents` and `interrupts.ttlMs` alike. A request within the limits reaches your `createQuery` with exactly the same `input` as before.

## 4.0.0

### Major Changes

- 7d27644: The `zod` peer range moves from `^3.23.0` to `^4.1.0`, to match `@namzu/sdk`, which now builds and describes tool input with Zod 4. A frontend tool schema you pass in must be built with Zod 4 (`z.record(z.string(), value)` takes two arguments there). Upgrade `zod` in your project to keep using this package.

## 3.1.1

### Patch Changes

- 320881f: A client that disconnects or cancels mid-run now always stops the turn. Before, `adapter.handle(request)` let go of the `Request` once it had read the body, and the platform ties a request's `signal` to the caller's signal through a weak reference; if a garbage collection ran between the first streamed token and the cancel, the cancel never reached the provider stream and the run kept going until the model finished. The adapter now keeps the `Request` for as long as the run lasts. Nothing to change on your side; a host that passes its own `Request` and drops it is covered too.

## 3.1.0

### Minor Changes

- 5258c05: A batch of questions from `ask_user_question` is one `input_required` interrupt. Its `message`, `selected`/`text` schema and `metadata.namzu` options still describe the first question, so a client that knows one question shows and answers it; `metadata.namzu.questions` lists every question (with option `preview`s when the model gave them), and a resume payload may carry `answers: [{ questionId, selected?, text? }]`, one per question answered. Each entry is checked against what its own question offered, and a question with no entry is reported to the model as not answered. Clients that send only `selected`/`text` keep working and answer the first question.

### Patch Changes

- 5258c05: Three safety floors now stop a turn in `auto` (`--yolo`) and ask, where it used to run silently. No exported name, option or default value changes; `ToolCallEscalation` gains two optional fields (`protectedPaths`, `dangerousRemoval`).

  What changes for you:

  - **Writes to protected paths are asked every time, in every mode.** `write`, `edit`, a shell redirection (`>`, `>>`, `tee`) and the operands of `cp`, `mv`, `touch`, `mkdir`, `rm`, `rmdir` and `sed -i` are asked about when they land in `.git`, `.vscode`, `.idea`, `.husky`, `.cargo`, `.devcontainer`, `.yarn`, `.mvn`, `.config/git`, `.namzu`, or on a shell startup file, `.gitconfig`, `.envrc`, `.npmrc`, `namzu.config.json` and the other names in `authorization/protected-paths.ts`. A rule that allows the tool, `auto`, and an earlier "approve all" do not cover it. With nobody to ask (`namzu exec`, a drained turn, a scheduled run) the batch is refused. To make a change there, make it yourself, or answer the prompt.
  - **A catastrophic `rm` or `rmdir` is asked every time.** The check reads the targets whatever the flags (`-fr`, `-r -f`, `--recursive --force`): `/`, a top-level directory, `~`, `$HOME`, `..`, the working directory or a parent of it, a glob across directories, `"$VAR/"` (empty means `/`). The old `rm -rf /` pattern in the dangerous-command floor is kept, so that spelling is still denied outright rather than asked.
  - **A shell command's own paths are checked against the working directory.** On a turn that reviews outside paths (the CLI does), `cat /etc/passwd`, `ls ~/.ssh` and `echo x > ~/.profile` are now the same approval request a `read` outside the project is, instead of passing because `bash` declares no path argument.

  If you embed the SDK with your own resume handler, read `ToolCallSummary.escalation.protectedPaths` and `.dangerousRemoval` the way you read `outsidePaths`; `createReviewHandler` does it for you. If your turn runs `bash` with no one to ask and relies on `auto`, expect those calls to be refused with a reason the model can act on.

## 3.0.1

### Patch Changes

- 6194bda: Keep questions and frontend tool calls answerable when live tool-start,
  progress or question-park events arrive around the interrupt boundary. The
  adapter now expires a wait on evidence that its own call or turn ended,
  rather than on any unread native event. Buffered events retain their order on
  resume, and existing client-answer deadlines and cancellation remain in effect.

## 3.0.0

### Major Changes

- 567ada8: The AG-UI adapter now reads tools and review metadata from the query's
  `toolsets`, preserving review exemptions and per-tool timeouts after the
  `ToolRegistry` removal. Hosts must return `QueryParams.toolsets` from
  `createQuery` instead of passing a `ToolRegistry` as `tools`. Wrap definitions
  with `toolset(source, definitions)` and require `@namzu/sdk >=48.0.0`; use
  `@namzu/ag-ui` 2.x with SDK 45.1–47. MCP resource tools likewise rely on their
  owning toolset for source trust instead of a removed per-tool provenance field.

### Patch Changes

- 567ada8: Exercise repeated AG-UI runs with one stable native session owner and verify that a host resolving the same session under another tenant is refused before its history reaches a model. This updates the integration checks for the SDK's stricter session attribution; the adapter API is unchanged.

## 2.0.0

### Major Changes

- 73dee65: A paused turn now ends its AG-UI run as an interrupt the client can answer, and `RunAgentInput.resume` continues it.

  **What breaks.**

  - A native pause (`turn_paused`) used to end the run with a `CUSTOM` event named `namzu.turn.paused`, carrying the checkpoint id, followed by `RUN_ERROR` code `NAMZU_TURN_PAUSED`. It now ends with `RUN_FINISHED` whose `outcome` is `{ type: 'interrupt', interrupts }`, and the `CUSTOM` event is gone. A client that waited for `NAMZU_TURN_PAUSED` reads `outcome.type === 'interrupt'` instead; a host that resumed the checkpoint itself from the `CUSTOM` event's `checkpointId` sends the interrupt's answer in `resume` instead.
  - `AGUIEventMapper.map` no longer emits anything for `turn_paused`: it sets `paused`, and the run ends with the new `interrupt(interrupts)`, or `finish()` reports `RUN_ERROR` code `NAMZU_TURN_PAUSED` as before, without the `CUSTOM` event.
  - A request with `resume` is served instead of refused with HTTP 422 `UNSUPPORTED_RESUME`. A resume the adapter cannot apply (unknown, from another thread, already answered, expired, incomplete, malformed, stale, refused by the kernel) ends with `RUN_ERROR` and an `AGUI_*` code. New input on a thread with open interrupts runs nothing and ends with the same interrupts again, where a paused turn used to make it end with `NAMZU_TURN_IN_PROGRESS`.
  - Peer dependencies: `@namzu/sdk` `>=45.1.0` (was `>=44.0.0`), for the `handoff` on `turn_paused`; and `zod` `^3.23.0`, already the SDK's peer, because the adapter now builds tool definitions.
  - `context.signal` in `createQuery` is the signal of the turn the request starts. It still aborts when the request is cancelled while a run reads the turn; it no longer aborts when a request whose run ended with an interrupt closes afterwards.

  **What is new.** `context.interrupts.resumeHandler` and `context.interrupts.prompt` send reviews, questions and plan approvals to the client: a tool review becomes `tool_call` interrupts (answered `{ approved, editedArgs?, reason? }`), `ask_user_question` and `ToolContext.requestPause` become `input_required` interrupts, `ToolResult.handoff` a `namzu:handoff` interrupt, and any other resumable pause `namzu:paused`. Interrupt ids are minted by the adapter and recorded against the native session, turn and checkpoint in an `AGUIInterruptStore` (`interrupts.store`, in memory by default; `interrupts.ttlMs`); an answer applies once. The `frontendTools` option admits tools a client declares in `RunAgentInput.tools` as `context.frontendTools`; a request declaring tools without it is still refused with 422. See the AG-UI guide for payloads, codes and the limits of a question's wait.

### Minor Changes

- 443094a: `fromNamzuMessages` now emits the source namzu message's own `id` (`@namzu/sdk`'s new `BaseMessage.id`) as the converted AG-UI message's id, when it has one — which a message read from a session's fold (`foldSessionMessages`, or `namzu history`'s own read of the log) always does. `options.idPrefix` (default unchanged, `namzu-message-`) now only names the fallback for a message with none. This is display-only: `toNamzuMessages` does not read an inbound AG-UI message's id back onto the converted message, because a live run's own streaming events give a client a different, unrelated correlation id for the same content, and resending it would fail `query()`'s reconciliation as an id its session log never recorded (`stale_cached_history`, `'foreign'`). A caller that compared a `fromNamzuMessages` result's ids against `${idPrefix}${index}` in a fixed sequence sees real ids instead; one that only checked they were present, unique and stable per history is unaffected.
- 49491b9: `TOOL_CALL_END` for a call whose arguments could not be read now says why. `metadata.namzu.inputTruncated` is set for arguments that were cut off and for arguments that were malformed alike, so it was all a host had and it could not tell the two apart. When the runtime recorded the cause, the event also carries `metadata.namzu.inputError`, the `ToolInputError` from `tool_input_completed`: `reason` is `'truncated'` or `'malformed'`, with the rest of that error as the runtime recorded it (`finishReason`, `finishDetail`, `parseError`, `offset`, `length`, `precedingLength`, `outputTokens`, `reasoningTokens`). Nothing changes for a host that reads only `inputTruncated`. An `@namzu/sdk` that records no cause, and arguments only the adapter found unparsable, still carry `inputTruncated` alone.

## 1.0.0

### Major Changes

- 3e7a97b: Requires `@namzu/sdk >=44.0.0` (was `>=36.0.0`), where the kernel's run became
  a turn inside a session. Earlier `@namzu/ag-ui` versions break against SDK 44.

  **What changes on the wire.** The AG-UI ids themselves do not: `RUN_*`
  events still echo the client's `threadId` and `runId` verbatim. Only the
  Namzu-owned names change.

  - Error codes on `RUN_ERROR`: `NAMZU_RUN_ERROR`, `NAMZU_RUN_CANCELED` and
    `NAMZU_RUN_PAUSED` are `NAMZU_TURN_ERROR`, `NAMZU_TURN_CANCELED` and
    `NAMZU_TURN_PAUSED`.
  - New `NAMZU_TURN_IN_PROGRESS`: a second run on a thread whose Namzu session
    already has an active turn is answered with `RUN_ERROR` carrying this code
    instead of starting a parallel one.
  - The pause custom event `namzu.run.paused` is `namzu.turn.paused`.

  **What changes for a host.** A thread maps to a Namzu session and each AG-UI
  run to a new turn in it. The client's `runId` is recorded as the turn's
  `origin.externalTurnId`, never used as a Namzu id. `MESSAGES_SNAPSHOT` is the
  session's folded transcript, so it shows the answer after any guardrail or
  review rewrite, never the raw text.

  **Renamed exports.** `AGUIRunContext`, `AGUIRunOptions`, `AGUIRunUI` and
  `AGUIRunUIOptions` are `AGUITurnContext`, `AGUITurnOptions`, `AGUITurnUI` and
  `AGUITurnUIOptions`, with the same shapes. The AG-UI protocol's own names
  (`RunAgentInput`, `onRunFailed` and the other callbacks) are unchanged.

  **What to do.** Upgrade `@namzu/sdk` and `@namzu/ag-ui` together, rename
  imports of the four types above, and rename any client code that matched the
  old error codes or custom event name.

## 0.1.1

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

## 0.1.0

### Minor Changes

- ddf13ff: Add the optional `@namzu/ag-ui` package for exposing a trusted Namzu query
  configuration through AG-UI typed events or a Fetch-compatible POST/SSE
  endpoint. Hosts resolve authenticated native scope and explicitly admit
  message history; backend tools, request-owned state updates, custom events,
  authoritative final results, usage, cancellation, and bounded payloads are
  supported with the official AG-UI 0.0.59 client.

  Frontend tool definitions and AG-UI resume requests are rejected with HTTP 422. Native pauses report a custom event and a run error; checkpoint
  resumption and durable thread history remain application responsibilities.

- a34d737: Add AGUIRunUI.setInitialMessages for host-authorized display history reconciliation inside createQuery. A validated, detached MESSAGES_SNAPSHOT reaches the client before native query events, subject to existing event byte and queue limits. This does not change model input or automatically trust browser history. Calls after createQuery returns are refused so active message/tool lifecycles cannot be overwritten. Interrupt resumption remains unsupported.
