---
type: Reference
title: Delegation events
description: What the kernel says when a turn delegates to a child session — the fields agent_pending carries, which of them a host may act on, which are captions for a screen, and what the parent and child logs keep.
resource: packages/sdk/src/types/session/events.ts, packages/sdk/src/prompt/coding-agent-doctrine.ts
tags: [sdk, agents, events, bridge, sessions]
status: stable
generated: { by: human:bahadirarda, at: 2026-09-16T00:00:00Z }
---

# Delegation events

A turn that delegates work reports each delegation on its own listener. A
delegated agent runs in a **child session** of its own.

`agent_pending` arrives first, when the child has been created and QUEUED —
before admission, which is what its name and the absent start mean. A child
announced this way has not begun: it waits for a slot under the delegation
capacity limit, for as long as that takes, which is why the CLI shows it as
`Queued` until the child's own `turn_started` arrives. Exactly one of
`agent_completed`, `agent_failed` or `agent_canceled` follows when it settles.

`child_session_spawned` reaches the same listener when the child is admitted
and given its session — immediately after `agent_pending` for a child that
never had to wait. A parent's listener also receives the child's own session
events. Each carries the child's `sessionId` and a `lineage` whose `depth` is
above zero, and each is numbered in the child's own log, so a consumer keeps
one cursor per `sessionId` and can filter children out by `lineage.depth`.

`agent_pending` is the only delegation event that carries identity beyond the
task, and it arrives before the child has produced anything — before it has
started at all. Everything a host wants to know about *where a child belongs*
therefore rides that event.

## What `agent_pending` carries

| Field | Always | Means |
| --- | --- | --- |
| `sessionId`, `turnId` | yes | the PARENT session and the turn that delegated, which is whose listener this arrived on |
| `taskId` | yes | the delegated task, the id every later `agent_*` event repeats |
| `parentAgentId`, `childAgentId` | yes | who delegated, and to which agent definition |
| `depth` | yes | how far below the root session this child sits |
| `planId`, `planStepId` | when the delegation came from an approved plan step | correlation a host **may act on**: the plan edge that authorised this work |
| `workflow`, `phase`, `phaseDetail`, `phaseOrder` | when the delegating host supplied them | display grouping: **captions**, see below |

## Display labels are captions

`workflow`, `phase`, `phaseDetail` and `phaseOrder` are supplied by the host
that called for the delegation, and are the labels it wants the operator to see
the child grouped under. They are display annotations only; they do not create
dependencies, barriers, or serial execution.

Nothing in the kernel reads them back. Admission, capacity, ordering and
concurrency are decided by the scheduler; a child naming the same `phase` as
another child is not thereby sequenced after it, made to wait for it, or joined
to it in any way a turn can observe. `phaseOrder` orders a list on a screen and
orders nothing that runs.

`planId` and `planStepId` are the opposite kind of field and sit beside them for
the contrast: those name an approved plan edge, and a host that acts on them is
acting on something the kernel also knows about.

The labels ride the event rather than staying in the delegating process for one
thing a process-local label cannot buy: **reach**. A consumer watching the event
stream from elsewhere — another listener, or an SSE client — rebuilds the same
grouping instead of seeing an undifferentiated list of children. A label held in
the delegating process's memory is visible to that process and to nothing else.

Every field is optional and absent by default. A host that groups nothing sends
nothing, and a consumer written before these fields existed reads exactly the
event it read before.

## Worker completion and linked planning records

`create_task` returns the delegated worker's `task_id` and, when a
`TaskStore` is supplied, its separate `plan_task_id`. The first identifies
one worker invocation; the second identifies the planning record that can
carry an owner and dependencies. `plan_step_id` names a step in the
approved, turn-scoped `PlanManager`. These identities keep their existing
scopes; a completion does not turn them into one record.

Both foreground and background launches settle the linked planning task and
approved plan step from the same worker outcome. A completed worker with a
completed turn succeeds; a failed, canceled, rejected or partial outcome
fails the planning record. A scheduler launch that rejects before returning a
handle records delegation admission failure and retains the original error;
this does not establish whether the worker was dispatched or permit a replay.
A tracking-write failure while recording that admission failure reports both
errors. Legacy worker results without a turn status retain
the existing completed-worker contract. An inline wait timing out or being
abandoned does not cancel this settlement. The launch retains the original
plan manager and plan id; a newer plan with the same step id is not updated.

`wait_for_task` uses that same lifecycle-versus-turn outcome rule. It retains
the actual turn status and failure explanation, including an empty answer
with a recorded error, rather than reporting success solely because the
scheduler finished. Only tasks launched by the current coordinator can be
waited on.
Blocking `create_task` and linked planning/plan failure notes use the same
result-text rule: empty answers retain recorded errors, and a legacy completed
handle without a result is described as completed. Failure notes prioritize
the diagnosis before partial answer text within their existing display bound.

Completion delivery waits for the planning write before claiming or announcing
the result. A rejected tracking write is reported as an error, with the
completion retained, rather than announcing success over an unchanged plan.
The tracking promise and inbox belong to the live turn; they do not reconstruct
worker execution or replay interrupted writes after a process restart.

`new CompletionInbox(log, { holdsTurnOpen: false })` lets a turn end while the
tasks it launched are still running. By default (`true`) a turn about to end waits
at its settle point for them, so their results enter the same turn. With `false`
it does not wait and does not report them as abandoned (`abandonedTaskIds` stays
absent); the host owns them from then on and must keep them alive and tell the
model when they end. A completion that has already arrived is delivered either
way. The terminal uses this so that it can end a turn over background agents and
wake the model when they finish.

Hosts composing `CompletionInbox` can register an owned task's persistence
promise with `deferDelivery(taskId, settlement)` immediately after
`launched(taskId)`. This accepts only an owned, undelivered task; it does not
hand a callback another turn's worker output. `drainAsync(signal?)` waits for tracking
of already queued results and delivers each once. It never waits for a worker
still running. The synchronous `drain()` remains available: pending gates stay
queued, and a rejected gate throws without consuming results. A known queued
tracking failure is reported even if another result's write is still pending.
Aborting an
asynchronous drain returns no results and leaves the tracking promise and
completion queued for a later consumer. Both drains keep
existing claim and foreign-task filtering rules. Closing the inbox releases
its delivery state, without cancelling the independent tracking write.
`query()` awaits tracking at its normal notification points within the
caller's cancellation signal and existing turn deadline. Its outstanding-work
hold delivers only ready tracking at the end of the existing arrival, grace or
inbound-input race; persistence does not extend the hold or delay steering.
Its terminal exit
uses the synchronous drain, so pending persistence cannot hold a cancelled or
finished turn open; a rejected tracking write does not replace an existing
caller cancellation. Hosts using the synchronous drain with deferred delivery must call it
again after persistence settles.

## Continuing a child conversation

`LocalTaskScheduler.createTask({ resumeSessionId, ... })` and the corresponding
`AgentManager.sendMessage` option admit a new task in an existing child
conversation. The admitted `TaskHandle.childSessionId` identifies the
conversation independently of a custom agent's result. A pending capacity
queue has no child session id until admission.

Continuation creates a fresh task id, budget reservation, abort controller,
configuration and delegation edge under the current parent turn. It runs the
current `beforeStart` admission check and configuration builder; current
parent review policy and tool denies still apply. The completed task and its
original delegation edge stay unchanged. Query-backed children load their
folded conversation history from the same session log.

The manager requires its own retained conversation capability, the same
parent session, tenant, project, topic, registered agent definition and
working directory. It refuses an overlapping or still-settling invocation,
an archived or transferred child, and isolated workspaces whose resource
leases cannot be reacquired through this API. A history file is replay data,
not continuation authority. The capability lasts only in the manager that
admitted the child, is cleared on disposal and is bounded at 1,000 retained
conversations; older idle entries may be forgotten. A host retaining fewer
children can impose a smaller bound. Hosts must keep the child's registered
definition available and revalidate their own authority at admission.

The child's `session_started` and metadata retain its original parent turn,
tool call and creation time. Follow-up `child_session_spawned` and
`child_session_idled` events identify the current invoking parent turn and
the same child session. Consumers distinguish the new task from its existing
conversation; they do not treat the old terminal task as running again.

An existing builder may supply an application-managed log addressed to another
session. Its first invocation retains that established behavior. The manager
does not retain continuation authority for a log whose `sessionId` differs
from the admitted child; a later `resumeSessionId` request is refused rather
than replaying unrelated history.

Successful follow-up invocations seal independent immutable summaries with
`SessionSummaryRef.turnRef`. `SessionSummaryMaterializer.materialize` accepts
an optional `turnId`, and `SessionStore.getSummary(sessionId, tenantId,
turnId)` reads that exact invocation. Each new delegation edge points to its
own summary. Calls without a turn id keep the original conversation-summary
contract and never return a newer invocation in its place. Built-in memory
and disk stores support this distinction; custom stores supporting
continuation must declare `supportsInvocationSummaries: true` and preserve
the same key and immutability contract. They must also declare
`supportsOwnerVersionCas: true` and enforce the optional owner-version check
on both `updateSession` and `recordSummary`; without either capability the
manager refuses continuation. Admission and failed-admission rollback pass the
original child ownership version, check current ownership again before invoking
the agent, and pass that version as `materialize({ expectedOwnerVersion })` during
summary settlement. A takeover during any of these waits cannot be overwritten
or idled by the old invocation. `recordSummary(summary, tenantId,
expectedOwnerVersion)` refuses a stale version before persisting or flipping
status; callers omitting the version retain the previous behavior.

The built-in disk store serializes versioned writes and summary settlement
across instances addressing the same root within a process. This is not a
cross-process ownership lease; a host sharing storage across processes must
provide that boundary. On disk,
invocation summaries live in `turn-summaries/<turn-id>.json` beside the
unchanged legacy `summary.json`. `recover(sessionId, tenantId, turnId)` can
replay the status transition of the specified sealed invocation.

### Continuing a child after the process ended

A child that finished in an earlier process can be continued from its saved
files. At launch the host passes `continuationProfile` to `createTask`: at most
16 string entries (keys up to 64 characters, values up to 256) naming what it
needs to rebuild the child, such as which agent and which model. The manager
writes it, with the child's filesystem policy, to the `continuation` field of
`<child-id>.meta.json`. Never put a secret in it; it lands on disk. A child
launched without a profile, or one that ran in an isolated workspace, cannot be
continued from disk.

In a later process, `LocalTaskScheduler.restoreChild({ childSessionId,
workingDirectory, agentFor })` reads the meta document and the child's log under
the invoking parent, calls `agentFor(profile)` for the registered agent to
continue as, and re-creates the session, delegation edge and retained
conversation that `resumeSessionId` needs. It runs nothing and grants nothing
beyond that: the host then calls `createTask({ resumeSessionId })` with the
invoking turn's own `beforeStart`, limits and review handler, exactly as for a
child that finished in this process. A store that survived the process (the disk
store) keeps its child session and edge, and those are reused.

The result is `{ status: 'restored', agentId, profile, description }` or
`{ status: 'refused', reason }`, where the reason is one of `no-layout` (no
project layout, so nothing is saved), `not-saved`, `foreign` (another parent
session, project or topic), `not-resumable` (no profile, an isolated workspace,
or `agentFor` returned nothing registered), `unsettled` (the log never recorded
the end of a turn, so the child died mid-turn), `stopped` (the child was
cancelled), `running` or `full`. The child's log wins over its meta document on
any disagreement. `restoreChild` is optional on `TaskScheduler`, and
`restoreChildConversation` is optional on `AgentManagerContract`; only managers
that read saved children offer them.

## What the logs keep

The durable record of a delegation is in the [session logs](session-log.md),
not in the listener's stream.

- **The parent's log** records `child_session_spawned` when the child is
  admitted: the child's session id, the tool call that spawned it, its kind and
  description, the relative path of its log, and — when the host supplied a
  workflow — a `batch` of `{ batchId, name, phase? }`. It records
  `child_session_ended` when the child settles: its status, stop reason, usage,
  cost and the id of its answer message. So the workflow and phase **do**
  survive a restart; `phaseDetail` and `phaseOrder`, which are hints for one
  screen, do not.
- **The child's own log** is `<parent-session-id>/subagents/<child-id>.jsonl`,
  beside `<child-id>.meta.json`, which names the parent session, the parent
  turn, the root session, depth, the spawning tool call, agent type,
  description and status. A child's own children nest the same way. The meta
  file is a convenience: the child's log wins on any disagreement. The agent
  manager writes the child's `session_started` before the child runs, with
  `parent: { sessionId, turnId, toolCallId, rootSessionId, depth, kind }`.
  The layout is the parent's: a parent on disk hands its `SessionPaths` down
  (`AgentTaskContext.childStorage` of kind `disk`) — the `paths` it named or,
  with none, the default layout for its working directory — so the tree nests
  even when neither the host nor the agent manager names a layout. A parent
  held in memory gives its children in-memory logs instead.

The parent's records are written by the parent turn itself. `query()` reads
them from its task scheduler's optional `onChildSessionEvent(callback)`, which
`LocalTaskScheduler` implements; a host scheduler that leaves it out still
delegates, and its parent log names no children. The spawn is recorded only
inside the turn that spawned the child. The ended record is read from the
child's own last `turn_completed` or `turn_failed`, and carries the spawning
turn's id only while that turn is still open.

Reading them back needs no directory walk. `SessionIndex.listChildren(parent)`
returns a `ChildSessionSummary` per child — its session, the parent turn and
tool call, kind, description, `batch`, status (`running` until the parent
records the end), stop reason, tokens, cost and times — with the child's own
indexed session once its log has been read. `SessionIndex.batches()` groups
them by `batch`. Both come from the index, which is rebuilt from the logs, so
they are read-only and never create, move or prune anything.

The child's log holds the child's own turns: `turn_started`, every complete
message, tool calls and their results, token usage and `turn_completed` or
`turn_failed`. Streaming deltas never enter any log.

A child session is not a conversation anyone resumes: `listSessions({
rootsOnly: true })` leaves it out, and it is reached through its parent.

## Supplying them

A host names them on the options it already passes when delegating —
`CreateTaskOptions` for a scheduler, `SendMessageOptions` for the agent manager
underneath it — and they arrive on the event the child's `agent_pending`
produces. The CLI's `Agent` tool is one such host; see
[delegated work](../cli/delegated-work.md).

```ts sketch
await scheduler.createTask({
  agentId: 'general-purpose',
  prompt: 'Read the two mappers against this fixture.',
  workingDirectory: cwd,
  workflow: 'Release audit',
  phase: 'Verify',
  phaseOrder: 1,
  phaseDetail: 'Confirm the fix against the failing case.',
})
```

A host is expected to give every child in one phase the same `phaseOrder`. A
consumer that sees two disagree should keep the first rather than resequence:
nothing here is authoritative enough to arbitrate, and a list that reorders
itself while work is running is worse than one that is slightly wrong.

## Starting a child from a conversation

`CreateTaskOptions.inheritedMessages` places messages before `prompt` in the
child's first request, so the prompt arrives as the last user message of a
conversation the child continues. The list must be a valid conversation: every
tool call in it answered. Nothing else is inherited by this field; the system
prompt, model and tools come from the agent's configuration, as for any child.

A host reads the conversation it wants to hand on from
`ToolContext.conversation`, which `query()` sets on every tool call: `messages()`
is the history the model is shown right now, ending with the assistant message
that issued the call, and `systemPrompt()` is the system prompt assembled for
the turn. Both are live reads of the turn's own state, so a tool copies before
it changes anything. A host that runs a tool outside `query()` has no
conversation to offer, and a tool that needs one refuses rather than starting a
child without it. The CLI's fork agent type is built on both; see
[delegated work](../cli/delegated-work.md#forks).

```ts sketch
await scheduler.createTask({
  agentId: 'continues-the-caller',
  prompt: 'Count the build scripts and report the number.',
  inheritedMessages: [...context.conversation.messages(), ...answersToItsOwnCalls],
  workingDirectory: cwd,
})
```

## Tool activity

`Agent` and `create_task` report the latest child activity through
`tool_progress` when the scheduler provides child events. The report can
carry `childSessionId` and `childStatus`. The delegation's result can retain
those fields as `delegate` tool facts along with its short description.
ACP projects the optional child identity and status on tool progress and
completion updates.

## On the bridges

The SSE bridge maps `agent_pending` to the wire event `agent.pending` through an
explicit field allowlist. The labels travel as `workflow`, `phase`,
`phase_detail` and `phase_order`, each present only when the host supplied it —
a key that was always present would tell a consumer that work had been grouped
when it had not.

The A2A bridge maps every delegation event to `null`, and the labels change
nothing about that. A peer asked for one task and models one task lifecycle: how
this runtime divided that work internally is not a fact about the peer's task,
and caption text for an operator's screen is not something a peer has a screen
to put on. A host that wants the grouping reads the SSE wire.

## When the parent delegates

The coding-agent doctrine (`CODING_AGENT_DELEGATION_DOCTRINE`, present only when delegation is mounted) tells the parent to do small or known-target work itself and to delegate work that is independent, large or whose output would flood its context. It never redoes delegated work, keeps the understanding (it passes paths, lines and what is ruled out, never a conclusion to confirm), reads a child's report as a claim beside the kernel's record line and checks one load-bearing claim before building on it, gives parallel writers separate worktrees or disjoint files, and uses `explore` to locate small answers, not to review or audit whole files. Hypermode keeps its own section, which says it overrides the do-it-yourself rule for small independent pieces. The `kernel/delegation` eval is scripted: it measures what the kernel does around a delegation, not whether a model delegates, so it does not measure these rules.
