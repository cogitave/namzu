---
type: Reference
title: Token budgets
description: Shared token accounting for a root turn, the child sessions it delegates to, and durable recovery — one ledger per (rootSessionId, rootTurnId).
resource: packages/sdk/src/store/budget/ledger.ts
tags: [sdk, runtime, budgets, persistence]
status: stable
---

# Token budgets

`SessionTokenBudget` is the token authority for one root turn and every child
session it delegates to. Its ledger is keyed by `(rootSessionId, rootTurnId)`:
each new turn of a root session opens a ledger of its own, with its own limit,
so a limit changed between turns is never a conflict. `query` opens a durable
root account by default. A child session receives its reserved account through
`QueryParams.budget` or `BaseAgentConfig.budget`, and binds it to its own turn
with `bindTurn(sessionId, turnId)`; a scheduler
exposes the same account as `TaskScheduler.budget`. `AgentTaskContext.budget`
replaces the mutable `{total, remaining}` tracker. An injected scheduler without
an account is refused instead of creating a second independent allowance.

## Accounting

Prompt tokens include fresh input, cache reads and cache writes. Total tokens
add completion tokens. Cache reads and writes remain available separately for
pricing. `ownTokens` counts the turn’s calls and `treeTokens` includes
descendants. Existing saved figures retain the counts recorded at the time.

A root limit of `0` means unlimited. Every child reservation is a positive,
finite safe integer. Reservations are synchronous, so two concurrent launches
cannot both claim the same available tokens. They are persisted before the
child starts. A smaller effective child cap narrows its reservation; a builder
cannot remove or widen the inherited cap.

For a finite account with limit `L`, measured subtree usage `U`, and open child
allowances `A_i` with subtree usage `U_i`, its unreserved allowance is:

```text
L - U - sum(max(0, A_i - U_i))
```

Only children whose execution has settled, including their descendants and
requests, release the unused portion. An overshoot remains measured usage even
when it exceeds the reserved amount. Ancestor debt constrains every branch.
Canceling a task signals it; its pending execution still owns its reservation.
An invocation that throws without returning its usage keeps its unspent grant
reserved. A failed task is not evidence that its provider spent zero tokens.

At the turn's warning threshold, the kernel may request closing prose while
allowance remains. That response preserves the triggering guard's stop reason,
such as `token_budget`, instead of reporting normal completion. The text remains
available, but prose answer review is bypassed on this path; it is not a verified
answer. The warning is not proof that measured spend reached the hard ceiling.
The closing instruction asks for supported findings, attributed unverified
claims and unresolved evidence or work. This is model guidance, not a factual
verifier; applications must still interpret the stop reason and their own
acceptance checks. The same guidance applies to empty-completion recovery and
is request-local, so it does not become a permanent instruction on resume.

`beginRequest()` persists an outstanding request before contacting the provider.
`finishRequest(id, usage)` records the response and resolves the request together.
Usage frames within one response merge by their component high-water marks;
separate responses accumulate. Repeating a completed receipt does not charge
again. `recordUsage` reconciles the turn's own cumulative counter, while
`settle(ownTotalTokens)` closes an account without charging the result twice.

`query` borrows its supplied account and does not settle it when the query
returns. The reservation owner decides whether the same turn will resume from a
checkpoint. Agent managers and composite agents settle their child executions;
a host invoking `query` directly must call `settle()` once it decides that
execution is over, then await `flush()` for durable settlement. A pause or an
iteration limit alone does not refund the remaining reservation.

The SDK wraps each main-loop, advisory, compaction, router and pipeline provider
attempt. Retry and fallback consult the same admission policy before scheduling
another attempt; they cannot clear unresolved spend. Hosts composing provider
wrappers can supply `WithProviderRetryOptions.canRetry` and
`WithProviderFallbackOptions.canFallback` for additional live admission checks.
Model-requested consultations serialize within the turn, sharing its allowance
and consultation quota. Custom agents and pipeline callbacks must use the
supplied account/provider and reserve a child account before invoking another agent. Calls to an unrelated
provider client cannot be intercepted by the kernel. Foreign delegation without
the metering contract is refused when a budget is bound.

## Queued delegation

The CLI uses the manager's `capacityBehavior: 'queue'` policy. Queue entries
hold no child token account until a live slot is available.
`SessionTokenBudget.hasInFlightRequest` reports an outstanding request owned by that
account, independently of descendant requests. If the parent is responding,
queued admission waits for its receipt before reserving another child grant;
it does not turn that temporary contention into a failed task. At admission, the
grant is the smaller of the existing `maxBudgetFraction` ceiling and the
available allowance divided by the remaining live slots plus one parent share.
For an unspent one-million-token root with eight slots, each initial child
receives 111,111 tokens and the parent retains 111,112. Actual parent usage
before admission reduces those amounts. Under unlimited roots, omitted SDK child
allocations retain the 200,000-token fallback; an explicit child limit of `0`
creates an unlimited account. The CLI supplies that explicit zero by default.
The SDK's default rejection policy retains its existing allocation formula.

This parent share permits coordination while children are working; it is not
an additional allowance. Further requests and overruns can still consume it.
A token-budget stop is displayed in the CLI with a `/cost`
command hint, instead of leaving the operator with an unexplained idle screen.

## Own usage and tree usage

`Turn.tokenUsage`, agent-result `usage`, and `token_usage_updated.usage` describe
the turn itself. Router consumers that read combined usage use
`budget.treeTokens`; the delegated result retains the child's usage and cost.
`Turn.budget`, agent-result `budget`, and usage-event `budget` carry the aggregate
snapshot (`SessionTokenBudgetSummary`):

| Field | Meaning |
| --- | --- |
| `limit` | This account's cap; `0` is unlimited. |
| `ownTokens` | Tokens attributed to this turn's requests. |
| `treeTokens` | Own usage plus every descendant's measured usage. |
| `reservedTokens` | Unspent allowance held by unfinished child subtrees. |
| `remainingTokens` | Available admission allowance; `null` is unlimited. |
| `inFlightRequests` | Requests whose final receipts are still outstanding. |
| `unsettledChildren` | Direct child subtrees that still hold execution authority. |
| `poisoned` | Admission for this account is blocked by accounting failure or applicable unresolved spend. |
| `unresolvedRequests` | Requests in this subtree lacking explicit final-receipt reconciliation, including retained completion records. Token totals may be incomplete. |

These are snapshots, not incremental charges. `treeTokens` already includes
`ownTokens`. An ancestor summary already includes its descendants; adding their
summaries would count the same work twice. A returned result is a snapshot at
that instant; a descendant may still be executing. Read the live account for a
later total.

## Persistence and resume

The default record is `<root-session-id>/budgets/<root-turn-id>.json` under the
project's directory in `NAMZU_HOME` (`DiskSessionTokenBudgetStore`, snapshot
version 2, `SESSION_TOKEN_BUDGET_VERSION`). It holds the scope, accounts,
measured usage and request receipts. Child sessions share their root turn's
record rather than creating new roots, and a resumed paused turn reuses its
own. A version 1 snapshot is refused with `SessionTokenBudgetVersionError`.
`SessionTokenBudgetStore` permits another backend; `openSessionTokenBudget`
validates the scope and refuses a different limit when opening an existing
ledger, since a new limit belongs to a new root turn. A host restoring in
another directory or process must supply the same `tokenBudgetStore` as well as
its `checkpointStore`, or resolve both through the same `SessionPaths`. Moving
only the checkpoint does not move the ledger.

With no `tokenBudgetStore`, the ledger lives where the session's checkpoints
live. A session whose `sessionLog` is an `InMemorySessionLog` with no `paths`
keeps both in memory, with the log. A host that passes an
`InMemorySessionCheckpointStore` and later copies its checkpoints into a new
one to resume passes the same `InMemorySessionTokenBudgetStore` to both.
Otherwise the ledger is on disk beside the checkpoints. A resume with the same
stores finds the ledger with the checkpoint. `InMemorySessionTokenBudgetStore`
refuses the same regressions the disk store refuses.

A checkpoint and a turn state carry the budget binding
(`TurnBudgetBinding`) and the account id. The binding selects the canonical
ledger and account; it does not carry a replacement balance. Reading an older message checkpoint therefore
cannot undo later spending or recreate a settled reservation. Missing or
mismatched authority is refused. An account created in memory requires its live
authoritative handle when resuming; a checkpoint alone cannot reconstruct work
that continued after that checkpoint.

A cold reopen retains unfinished child reservations. It does not recreate their
workers or infer that they finished because an in-memory task registry is empty.
An outstanding provider request on cold reopen is marked unresolved. It blocks
any account at or under a finite limit, and any branch sharing a finite ancestor
allowance, because the unknown amount may already exceed that limit. An account
with no finite limit at or above it (`SessionTokenBudget.bounded` is `false`) is
not blocked: its request moves out of flight, keeps the `unresolved` marker as a
retained record, and the same turn may ask again. A late usage frame for such a
request is still added to it. Unknown spend is never recorded as zero, and no
request is admitted past a configured limit because its spend is unknown. Partial usage
already observed remains counted, and a broken stream cannot receive a refund
based on an absent final receipt. A typed rejection before any generation, such
as a context-size rejection or throttling, resolves with zero usage. Unknown
transport failures keep their per-request `unresolved` marker. Automatic recovery
does not clear that uncertainty. `TokenBudgetSummary.unresolvedRequests` counts
these markers in the observed subtree; measured token totals may be incomplete.

If the host later obtains the provider's final usage receipt, it can call
`await account.reconcileRequest(requestId, usage)`. This explicit operation
keeps the larger observed usage, never charges the same receipt twice, and
clears that request’s uncertainty after its receipt is persisted. Other unresolved
requests continue to constrain the finite allowances they share. It does not reopen settled accounts or reset spend.
Ordinary `finishRequest` calls and automatic retries never clear unresolved markers.
Without a reliable final receipt, the request must remain unresolved. Invalid
usage arithmetic, failed ledger writes and legacy `poisoned` snapshots still
block every account, regardless of its limit.

The built-in disk store atomically replaces private files and rejects regressing
usage, grants and receipts. The store contract assumes one active writer for the
root turn and all its descendants. Atomic replacement is not a distributed lease;
hosts must hold the root session's lease (`claimSession`) before moving it to
another process. The session lease fences the session log, not an independent
ledger backend.

## Limits of the guarantee

`TurnConfig.maxIterations: 0` disables the iteration guard, and `timeoutMs: 0`
disables the total turn deadline. These do not disable token accounting or change
omitted defaults: `query` still defaults to 200 iterations, and `runAgent` to 16
iterations, 200,000 tokens and five minutes. To run `runAgent` without those three
caps, explicitly set `tokenBudget`, `maxIterations` and `timeoutMs` to `0`.
Cancellation, per-tool deadlines, provider stream-silence detection and any
configured cost limit remain independent. A resumed unlimited turn retains its
usage and elapsed time without interpreting zero as an immediate timeout.
Optional provider context-window discovery falls back after five seconds when
the turn has no deadline; sandbox acquisition remains cancellable without a turn
timer.

Migration: zero iteration/time values previously stopped progress. Hosts using
them to refuse execution should instead refuse admission or supply an
already-aborted signal. Positive limits keep their existing meaning.

Admission is based on measured tokens. An already admitted response can exceed
its remaining allowance, and multiple admitted sibling requests may finish
after a limit is reached. No further request is admitted once the observed
allowance is exhausted. Driver-internal retries are limited by the driver's
reported usage; an unreported vendor charge cannot be inferred from a transcript.

Each turn’s `costInfo` covers its own calls. A dollar ceiling checks both own
and descendant cost. The ledger keeps the latest measured cost across
checkpoints. Usage without recorded prices contributes unpriced tokens.

## Unlimited child accounts

`reserve(0)` creates an unlimited child only when the parent account has unlimited
remaining allowance. It retains usage, request receipts, persistence and cancellation
ownership. A finite ancestor, including one narrowed after launch, still constrains
all descendants. Restored snapshots may contain zero-limit child accounts.

AgentManager accepts an explicit child `configOverrides.tokenBudget: 0` under an
unlimited parent without substituting 200,000 tokens. Omitted SDK child allocations
keep the 200,000-token fallback; finite parents still allocate finite shares.
