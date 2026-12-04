---
type: Reference
title: Manual compaction and original-message retention
description: Publishing host-requested compaction only after removed originals have been retained.
resource: packages/sdk/src/compaction/manual.ts
tags: [sdk, compaction, persistence, evidence]
---

# Manual compaction

Both entry points accept `instructions`, the person's words about what the
summary must keep; see [Compaction trigger, circuit breaker and output limits](context-limits.md#compactnow-instructions).

`compactNow` reduces a host-owned history; `compactRegion` reduces a selected
valid span; `compactSessionRange` does the same for a durable session, naming
the span by recorded message ids (see below). Neither mutates the supplied array or owns a running invocation.
The result contains replacement `messages`, the pinned `summary`, net `shed`
count and the `usage` of any model call the pass made (the verifier, or the
model named by `summaryRoute` that writes the summary; see
[A summary written by a model](context-limits.md#a-summary-written-by-a-model)).
`null` means no reduction is available.

Generated summaries carry the optional `SystemMessage.source` value
`{ type: 'compaction-summary' }`. This host provenance distinguishes a derived
summary from ordinary system text, independent of its heading. Automatic
compaction uses the same marker; a replaced summary keeps it when archived.
Manual summaries retain their `retain: true` protection. This addition does not
change the existing leading-summary replacement or retention rules.

Both accept optional `onShed(removedMessages)`. The SDK awaits this callback
before returning a replacement. It receives original messages absent from the
replacement, in input order, including removed system messages. Retained messages
are excluded by object identity. This list is distinct from `result.shed`, which
is the net count after adding a summary. The callback must not mutate its input.

Use the callback to retain originals in a host-owned archive. A rejected write
rejects compaction, leaving the supplied history unchanged. A no-op invokes no
callback. The signal is checked before retention and again afterward. Retention
is awaited to settlement, so a callback doing asynchronous I/O should observe
the same signal through its closure. Cancellation does not roll back already
written archive records. It prevents publication of the replacement.

The hook is optional: without it, these helpers still only return a projection;
they do not promise an archive. Automatic in-turn compaction separately retains
removed messages through `compaction_shed` when `recordShedHistory` is enabled.

`SessionEvent`'s `compaction_shed.reason` and the `SessionQuery` `ShedPass.reason` now
also admit `manual`. Consumers with exhaustive reason handling must add that
case. It identifies a host-requested pass, not a provider rejection or threshold.
Its timestamp dates the archive copy, not the original user's submission.

The [CLI implementation](../cli/context-and-compaction.md) binds the hook to
the current conversation and reuses the SDK's scoped session evidence index. Other
hosts choose their own storage; the SDK does not depend on CLI paths or stores.

The disk store's [large-message encoding](retained-tool-evidence.md) also applies
to manually retained `compaction_shed` events. It keeps original attachments and
metadata outside the bounded transcript line, without changing the public event
returned by full SDK readers.

## Compacting after an interrupted turn

`compactSession` and `compactSessionRange` accept `abandonInterrupted: true` for
a manual pass. Under the writer lease they close an interrupted turn before
attempting compaction, even if the pass has nothing to summarise. Recorded
messages stay available to the pass. Running and paused turns still cause
`TurnInProgressError`. Idle compaction never closes an interrupted turn.

## Summarising one span of a session

`compactSessionRange({ sessionId, locator, provider, config, from?, until?, instructions? })`
is `compactSession` for a span. It reads the session's folded context, summarises
the messages from `from` (a recorded `MessageId`; the start when omitted) up to but
not including `until` (the end when omitted), and appends one
`compaction{ trigger: 'manual' }` record, so the originals stay in the log and a resume
folds the summary. Messages marked `retain` inside the span stay as they are.

It throws `not_found` when `from` or `until` is not in the current context (a
compaction may already have folded it away), `invalid_config` when a boundary would
split a tool call from its result, and `TurnInProgressError` while a turn is
active, subject to the interrupted-turn option above. It returns `null` when the
span holds nothing worth a summary. `CompactSessionRangeParams` extends `CompactSessionParams` with `from` and
`until`.

The summary a manual pass writes ends on the same closing resume paragraph as an in-turn one, after the recovery pointer when there is one; an earlier summary handed to a later pass is stripped of those closing notes first, so the message carries each once. See [how the next step picks the work back up](context-limits.md#how-the-next-step-picks-the-work-back-up).
