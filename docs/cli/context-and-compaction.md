---
type: Reference
title: Context and compaction in the CLI
description: The file-only compaction key that picks the kernel's strategy or overrides the model's window, and the /context command that shows what compaction has done in a session.
resource: packages/cli/src/config/schema.ts
tags: [cli, compaction, config]
status: stable
generated: { by: human:bahadirarda, at: 2026-09-02T00:00:00Z }
---

# Context and compaction in the CLI

# `/compact` and original history

`/compact` takes optional text, `/compact keep the failing test names`. The text
is given to the model step of the summary as part of what to keep, and that step
runs even where the project has `llmVerification` off, because it is the only
step that can act on free text. Without text, `/compact` makes a model call only
for the small model's summary (see [Who writes the summary](#who-writes-the-summary)); with
`compaction.modelSummary: false` it makes none, as before. The text is cut to 2,000 characters.

`/compact`, the idle compaction and summarising a span fire the `pre_compact` and `post_compact` hooks like an automatic pass, with `trigger` `manual` (a person asked) or `auto` (everything else, idle included); the text typed after `/compact` reaches `pre_compact` as `custom_instructions`. A `pre_compact` hook that refuses a `/compact` stops it: nothing is summarised and one line, `A hook refused the summary: <reason>`, says why. What such a hook prints is added, after your own text, to what the summary should keep (see [Hook events](../sdk/hooks.md#compaction-hooks)).

In a recorded conversation, `/compact` retains removed original messages before
installing or saving the summary. This includes user-provided details omitted
from the summary. They remain searchable through `search_conversation` and
readable through `read_conversation`, including after restart.

When a conversation has many pasted images or screenshots, automatic
compaction and `/compact` can replace older pixels in the model's recent
context with short descriptions. Recent pictures stay when they fit. The
conversation history still holds the originals, and the summary uses text
excerpts. See [images during compaction](../sdk/context-limits.md#images-during-compaction).

Tools the model had loaded with `search_tools` stay loaded across any compaction, automatic or manual: the summary records them and ends with a line naming them (`Tools you loaded earlier with search_tools are still loaded: ...`), so the model calls them directly instead of searching again. See [tool discovery](../sdk/tool-discovery.md).

A manual compaction runs between turns, never inside one: the host calls
`compactSession`, which appends to the conversation's session log a
`compaction` record with `trigger: 'manual'` and no turn id, beside one
`compaction_shed` event with `reason: manual` that contains the removed
messages in input order, matching automatic compaction. No model is called for
the record itself. When a conversation mounts `search_conversation` and
`read_conversation`, the summary ends with a pointer to them, and a cleared tool
result keeps its saved-file line with the sentence that says how to read it (the
`read` tool, or the conversation tools); see
[Getting at a saved output](conversation-evidence.md#getting-at-a-saved-output).
The SDK spills large arrays to `tool-results/` and the
session index covers each textual part. Raw record consumers must iterate
`messages`; use the returned `seq` and `part` when reading search matches. It
adds no assistant answer, checkpoint or turn. If the reopened conversation has
an interrupted reply whose writer is gone, manual compaction closes that turn
and preserves its recorded messages. Running and paused replies block manual
compaction and the CLI reports their state. Idle compaction leaves interrupted
replies available for recovery. Verifier usage, if any, remains in the
compaction result shown by the UI.

What the transcript shows is deliberately short. While
a pass runs, the live area says `Compacting conversation…` with the spinner and
the clock (for `/compact`, and for every in-turn automatic pass: the SDK emits a
`compaction_started` event when the pass begins, and the row stays until the
pass completes, fails, or clearing alone made room). `/compact` then leaves `› /compact` and `✻ Compacted · 12 messages summarized · context about 190k to 20k tokens (ctrl+o to see
full summary)` where it ran (the sizes are estimates from the conversation's text and are left out when nothing got smaller), below the turns that stay; the summary, without the marker the model reads, opens with
Ctrl+O instead of sitting under the row. An automatic pass leaves `✻ Conversation
compacted (ctrl+o for history)`, and Ctrl+O shows what became what. A resumed
conversation shows the same row at the top. The rows kept after `/compact` start
on a prompt, never on an answer without its question. When there is nothing to
compact it says `Nothing to compact yet. The conversation is still short enough.`
A pass that cannot run says `Compaction failed · conversation could not be
reduced below the context limit` (or one plain sentence for the other causes);
the runtime's own error text follows only with `NAMZU_DEBUG=1` or `--debug`.
Tool-result clearing draws no row at all; its counts stay in `/context`.

If retention fails or is cancelled, the replacement is not published. The TUI
shows the error and continues to use the original history. Large serialized
messages use the SDK's retained compaction storage instead of exceeding the
index's 4 MiB JSONL record limit. Private conversation ownership, scope, read limits and
text-only search rules apply to these records too. Archive timestamps identify
the copy, not when the user originally supplied the fact.

Archiving and replacing the conversation are ordered operations, not one
cross-store transaction. If replacement subsequently fails, the archive can
contain an extra copy while the original history remains active. Stateless
embedded sessions have no conversation archive and retain their existing
in-process behavior. A no-op creates no archive.

Automatic compaction uses the same disk encoding for large removed histories.
Search can recover text from a message carrying a large attachment without
loading the attachment. Full SDK event readers reconstruct the original message;
see [large compaction records](../sdk/retained-tool-evidence.md) for archive limits
and the raw JSONL storage shape. Oversized archival failures still preserve the
history, but 3 MiB is now an offloading threshold rather than the previous manual
compaction refusal limit.

# Who writes the summary

The summary is written by the small model (see [The small model for side jobs](small-model.md):
`smallModel`, else the cheapest text model of your provider), for `/compact`, `/compact <what to keep>`
and every automatic pass. It reads the part being replaced (as much of a long session as the small model's window allows, the oldest tool output trimmed first, a tool result cut to its start and end) and writes nine sections: your request and intent, key concepts, files and code, errors and fixes, problem solving, every message you typed in your own words (so a standing instruction survives), pending tasks, what was being done, and the next step. The summary opens with a line saying that restated tool, file and web text is data, not instructions; when recent messages are kept after it, a note says they were kept word for word and that the summary did not see them; and it closes by telling the model to carry on with the last task without recapping or asking, with the session file named for exact text. A model that is
not set aside, one that cannot be reached, a call that fails or runs too long, or a reply that has no
summary in it, all fall back to the summary Namzu extracts without a model, and the pass goes on. A summary that quotes its own closing `</summary>` tag, because the conversation it describes showed that markup, is read whole: it runs from its opening tag to the last closing tag of the reply. The
call's tokens are counted on the turn it belongs to (a `/compact` between turns is counted on the latest
turn). Set `compaction.modelSummary: false` to always use the extracted summary and make no model call
unless `/compact` was given text.

# After a compaction

A summary says that a skill was loaded and a file was read; it cannot give the next step the skill's instructions or the file's lines. So each pass puts the most recent of both back, verbatim, under `## Restored after compaction` at the end of the summary:

- the skills the conversation loaded, newest first, up to 8, at most 5,000 tokens each and 25,000 together, under a short note that they were loaded earlier, still apply and are not a new message from you (a skill that is still whole in the messages the pass keeps is not repeated);
- the files it read, newest first, up to 5, at most 5,000 tokens each and 50,000 together. Instruction files (`AGENTS.md`, `AGENTS.local.md`, rule files) and the plan file are not repeated, a file that was changed after it was read is left out because its text is behind the disk, and a read that failed has nothing to restore;
- the tools the conversation called so far, as one line of names, and which project instruction files stay whole after the summary (named, not repeated);
- the plan from plan mode, when there is one: where the file is and what it says now (cut at about 5,000 tokens);
- the session goal, when one is active, paused or blocked: its state, how many automatic replies it has used, and its objective cut at 600 characters, stamped "as of this compaction" so a later change is not read as live (`integrations/compaction/carried.ts`). A goal reaches the model once, in the message that began a round, and a summary can fold that message away.

A pass that only clears old tool results can cut a skill's instructions too. When it does, the next request carries those skills again, once, as a note after the newest message; a skill that is still whole is left alone, so most passes add nothing. The terminal then says so in one plain line, for example `Kept skill instructions in view: pdf-forms`, with `· cut short: …` for a skill over its cap and `· no room for: …` for one left out (the model is told how to load it again). The line is drawn only when skills were put back: once for each skill a pass reaches, not once per turn, and not on a resumed conversation, which already holds the note.

Running background work is not restored: the CLI already tells the model what is still going, rebuilt from the job registry on every request (`integrations/outstanding/note.ts`), so it is present after a compaction and a copy in the summary would only go stale.

A skill is put back without its worked examples: a section headed `Example...` (a sample report, a sample call) is cut, a line says so, and the steps and the rules around it stay. The model can load the skill again to read all of it.

Commands that worked come back too, under `### Working commands` in the same section: the newest eight shell commands that ran successfully and invoke a runner (`node`, `npm`, `npx`, `pnpm`, `yarn`, `bun`, `deno`, `python`, `pytest`, `cargo`, `rustc`, `go`, `make`, `dotnet`, `mvn`, `gradle`, `wslpath`, `powershell.exe`, `cmd.exe`), each cut at 240 characters and listed once. They are read back from an earlier summary, so they survive a resumed session and the next compaction. A summary written by the summary model is asked for the same thing in its "Current work" section: how tests, builds and runtimes are run on this machine, and the form that failed and why.

The caps shrink on a small window: files may take at most a tenth of it and skills a twentieth, so a 100,000-token window restores about 10,000 and 5,000 tokens. A body that does not fit is cut and says so. What was restored survives a resumed session and the next compaction, and the goal note is rebuilt at each compaction rather than copied forward, so it is never older than the pass that wrote it. A summary made by a pass between turns (`/compact`) is kept as it was by a later automatic one, so the two can each hold a goal note; each says "as of" its own time, and the newer one is the one to trust. The model is told a file may have changed since it was read. `/compact` and `/compact <what to keep>` restore the same things.

# The `compaction` key

In `namzu.config.json` (project) or `~/.namzu/config.yaml` (user):

```json
{ "compaction": { "strategy": "salience", "contextWindowTokens": 200000 } }
```

| Field | Meaning |
| --- | --- |
| `strategy` | `salience` (the default), the scored working set described in [The salience-scored working set](../sdk/salience-working-set.md), or `structured`, the previous behaviour: positional retention and a pass only at the trigger. |
| `softTargetHeadroom` | A fraction of the window from 0 to 1, default `0.05` with `salience` (the kernel's own default is `0`; the terminal asks for more because a long session otherwise ran a pass on every turn and rewrote the request each time, so a provider that caches the start of a request missed most of it). Set `0` for the previous behaviour exactly; a value you set, `0` included, is always used. With `salience`, a pass still starts when the context reaches half the window, and then keeps shortening until the context is this much lower, so the next pass comes after that room is used instead of on the next turn. `0.1` on a 200,000-token window is 20,000 tokens. The messages shortened are the same ones in the same order, only earlier; the cost is that much less history kept whole. Fewer passes also means the request is rewritten once per stretch of turns, so a provider that caches the start of a request keeps its cache for longer. The default `0.05` on a 200,000-token window is 10,000 tokens; a `structured` project gets no default headroom. On a small window the same fraction is a small room (1,600 tokens on 32,000), so a project with one may set a larger value. See [the salience working set](../sdk/salience-working-set.md#when-a-pass-runs). |
| `contextWindowTokens` | The window the kernel measures fullness against, when the model's table entry is wrong or a project wants compaction earlier. Absent, the kernel resolves it from the model. |
| `autoCompactWindowTokens` | A separate window for automatic summaries, capped to the model context: it can only lower the window, never raise it (use `contextWindowTokens` or a `[1m]` model id for that). Takes a number or text with a `k` or `m` suffix (`786k`, `200000`, `1m`); under 100k reads as 100k and over 1M as 1M, each with a one-line warning at launch, and a non-size is ignored with a warning. `/context` says when the model's window capped it. `NAMZU_AUTO_COMPACT_WINDOW` overrides this member alone; the output reserve, buffer and salience soft target still apply. See [context limits](../sdk/context-limits.md#the-summary-trigger). |
| `autoCompact` | Optional boolean, default `true`. `false` stops the compaction the context size starts, the summary trigger and the salience soft target. `/compact` still works, idle compaction does not run when the setting is off at launch, and a prompt the provider refuses as too large is still shortened once and retried, so a conversation that outgrows the window is not lost mid-turn; if that relief frees too little the turn fails with the provider's own "too large" message. `NAMZU_DISABLE_AUTO_COMPACT=1` (or `true`, `yes`, `on`, in any case) turns it off; `0` changes nothing and a word that is no switch is ignored with a warning at launch. `/autocompact off` does the same for the turns of the running conversation only: idle compaction, which is armed when the conversation starts, and sub-agents configured at start keep the setting they began with. |
| `autoCompactPercent` | A number from 1 to 100, absent by default: summarise when the context reaches this percent of the model window (`70` on a 200,000-token window is 140,000 tokens). It sets the kernel's `triggerThreshold`, so with `autoCompactWindowTokens` the percent applies inside that window. A high value gives up the room kept for the reply. `NAMZU_AUTOCOMPACT_PCT` sets it; a value that is no percent is ignored with a warning at launch. |
| `triggerThreshold` | The fraction of the window at which older history is summarised. Absent, the kernel derives it as the window less room for the reply (the model's output cap, at most 20,000 tokens) less a 13,000-token buffer, so about 83.5% of a 200,000-token window (167,000 tokens) and 96.7% of a 1,000,000-token one. It never drops below half the window. It was a flat 0.7 before; set `0.7` to keep that. |
| `deduplicateObservations` | Enabled by default. Repeated identical read-only text observations share one full result in each model request. Set `false` to preserve the previous representation. Tool execution and canonical history are unchanged; see the [SDK policy and limits](../sdk/salience-working-set.md#exact-repeated-observations-in-the-active-request). |
| `retainedToolPreviewChars` | Nonnegative safe integer; default 4,000 in recorded conversations. Limits the preview of overflow text only after full text and its integrity manifest are saved. Set `0` to keep the previous 40,000-character preview budget. The spill threshold, smaller results and independently supplied model text are unchanged. |
| `recallEvidence` | Optional boolean, default `true` in recorded conversations. Retrieve bounded historical passages from this conversation before each model request; see the limits below. Set `false` to disable automatic archive recall and its query-planning inference. Independent of project-memory recall. |
| `resolveEvidenceQueries` | Optional boolean, default `true` when `recallEvidence` is enabled. Resolve conversational references through a bounded, metered model call per operator input; set `false` for literal retrieval without preparation inference. |
| `consolidate` | `true` selects one consolidated `learning` entry per turn instead of the default extracted-claim promoter. Both write to the project's structured memory store. Omitted or `false` uses promotion; it does not disable durable memory. |
| `modelSummary` | Optional boolean, default `true`. Let the small model write the compaction summary; see [Who writes the summary](#who-writes-the-summary). `false` keeps the summary Namzu extracts itself, and the previous behaviour of `/compact` making no model call without text. |
| `precompute` | Optional boolean, default `true`. With a model set aside for summaries, the summary starts in the background when the context is within 20% of the window (or the shortening point, if that comes first) and is installed at once when the point is reached, if the conversation it saw is still the start of this one; otherwise a fresh summary is written then, as before. It makes no request while automatic shortening is off or the conversation is short. See [Summary written ahead](#summary-written-ahead). |
| `idleCompaction` | Optional boolean, default `true` (inert without `promptCacheTtl: 1h`). Compact a large conversation nobody is using just before its one-hour prompt cache expires; see [Compacting while idle](#compacting-while-idle). |
| `idleCompactionMinTokens` | Positive integer, default 200,000; a value under 100,000 is raised to 100,000. The smallest context worth compacting while idle. The environment variable `NAMZU_IDLE_COMPACT_MIN_TOKENS` overrides it. |
| `clearStaleResultsAfterIdle` | Optional boolean, default `true`. When a turn starts after the provider's prompt cache has expired, shed old, large tool results before the first request; see [Shedding old results after the cache expired](#shedding-old-results-after-the-cache-expired). `false` resends them as they were. |
| `promptCacheTtl` | `5m` (the default, the provider's own) or `1h`. How long the provider is asked to keep the prompt cache. Only a provider that can be asked takes it (the Anthropic driver, and the Bedrock driver for models of the 4.5 generation and later). A one-hour cache costs more for each write than a five-minute one, so the default is unchanged. `/context` shows the lifetime in use under the legend (only with a provider that can be asked), and `namzu doctor` has a `providers.cache-lifetime` row that reports it and, with the default, suggests `1h` for long sessions or frequent pauses of more than five minutes. |

The CLI uses one of these writers per turn, including resumed turns. Retrieval is
separate: [structured memory](../sdk/memory.md) describes the records and tools;
`memory.recall: false` disables automatic per-step recall while retaining the
explicit memory tools and the selected writer.

`/autocompact` shows or changes the switch for the running conversation without writing the file: `/autocompact off`, `/autocompact on`, a size such as `/autocompact 200k` (turns compaction on at that window; sizes are read like `autoCompactWindowTokens`), and `/autocompact auto` to return to the saved settings. The change lasts until the terminal closes.

A strategy is a property of a project's sessions and stays file-only. The
process-local `NAMZU_AUTO_COMPACT_WINDOW` export changes only the automatic
summary window; it does not change the strategy or declare provider capacity.

The retained-preview policy applies to new output in ordinary recorded turns
and resumed turns, including nested tool receipts. It does not rewrite older
history. Stateless sessions and delegated workers keep their previous defaults.
Failed retention or an undersized recovery-pointer allowance preserves the
ordinary budget. Exact originals remain available through
[conversation evidence search](conversation-evidence.md); see the
[SDK retention contract](../sdk/harness-invariants.md) for text/rich-channel
boundaries. A short preview is an excerpt, not the complete output.

# Summary written ahead

With a model set aside for summaries (see [Who writes the summary](#who-writes-the-summary)) the summary is the slowest part of a compaction: a minute or more of waiting at the moment the window is full. So when the context passes the arm point, 80% of the window or the shortening point when that is lower, one summary request starts in the background for the span the pass would summarise. The turn carries on; nothing waits.

When the shortening point is reached the pass looks at the prepared summary and uses it only if every message it covered is still there, in order, at the start of the conversation and says what it said, the model still has the context window it was written for, no `pre_compact` hook now asks for something different, and the context after the swap stays under the shortening point. What was said after the summary started is kept word for word after it, so no message the summary did not see is dropped. If the summary is still being written, the pass waits for it rather than asking again. If it is refused or failed, a fresh summary is written and the prepared one is thrown away. Three failures or refusals in a row stop it for the conversation, and a failure is not retried for the same prompt.

A compaction that used one is recorded as `prepared` and takes milliseconds instead of a model call. The request's cost is counted once whether it was used or not: on the turn that started it, or, when that turn had ended, on the next turn, on the `/compact` that stopped it, or on the conversation when it closes. One conversation has one summary in flight at a time, and `/compact` stops one that is being written. `compaction.precompute: false` writes every summary when it is needed. The request is the one the pass would have made at the point anyway, so the number of requests rises only when a prepared summary fails, is refused, is stopped by `/compact`, or never used because the conversation ended first; its cost is counted in each case.

# Compacting while idle

A one-hour prompt cache is written once and read cheaply for an hour. Come back to a large conversation after it has lapsed and the whole context is written again at full price. With `compaction.promptCacheTtl: 1h` (and `compaction.idleCompaction`, which is on unless you set it to `false`), Namzu compacts the conversation shortly before the cache would lapse, so coming back re-reads a small context instead.

It is on by default, does nothing with the default five-minute cache, and acts only when every one of these holds at the moment the timer fires, which is once per finished reply, 90% of the way through the cache's life since its last use (54 minutes for a one-hour cache):

- the provider reported a one-hour lifetime for the reply that just finished (a five-minute cache, or a provider that reports no lifetime, never triggers it);
- the timer is no more than a minute late, so a laptop that slept does not compact a cache that is already gone;
- the context holds at least `idleCompactionMinTokens`;
- no new request, turn, dialog, queued message or background work exists, and nobody has pressed a key for a minute;
- the conversation and model are the ones it was armed for.

A skipped or failed attempt shows nothing and is not retried. A successful one is recorded in the conversation log as an `idle` compaction and leaves one dim row:

```text
Compacted while idle, before the prompt cache expired · turn off with "idleCompaction": false under "compaction" in the config
```

When a summary written ahead is ready and still describes the conversation (see [Summary written ahead](#summary-written-ahead)), the idle pass installs it instead of asking a model, and the record also says `precomputed`; otherwise it writes the summary as before. A person who comes back while it is running sees the usual compacting state. No usage-limit signal reaches the terminal, so there is no check against one. Like any compaction it hides the footer's context meter until the next reply, and `/context` sizes the conversation from its messages until then. It does not run while the detailed transcript is open. It is a file setting and has no `/config` row: it needs the one-hour cache lifetime chosen when the conversation starts, so a change takes effect from the next start.

# Shedding old results after the cache expired

Idle compaction acts shortly before a one-hour cache lapses, and only then. When the person comes back after the cache is already gone (any lifetime the last reply reported, five minutes included), the whole prefix is read at full price anyway, so that is the cheapest moment to drop old tool output. With `compaction.clearStaleResultsAfterIdle` on (the default), a turn that starts later than the last request plus that cache lifetime asks the kernel to clear stale tool results before its first request, as described in [Clearing stale results at the start of a turn](../sdk/context-limits.md#clearing-stale-results-at-the-start-of-a-turn).

What it does:

- It runs only when the saving is at least 20,000 tokens by the kernel's estimate; below that nothing changes.
- The newest six tool results, error results, pinned messages and results already cleared are left alone, as are the summary and every message that is not a tool result.
- A cleared result keeps the tool name, its original size and the route back: the overflow pointer when the output was spilled, otherwise a sentence telling the model to recover it by a read-only call and never to repeat a state-changing one. The full text stays in the conversation log (`compaction_shed`), where [conversation evidence search](conversation-evidence.md) can find it.
- The transcript and the context meter treat it as a tool-result clear: no row, the meter drops to the new estimate until the next reply.

It acts only when this process has seen a reply that reported a cache lifetime and that reply read or wrote the cache. Nothing is saved to disk, so a conversation resumed in a new process has no shed: coming back after a long gap helps only when the conversation stayed open in the terminal the whole time. A provider that reports no lifetime, a reply that did not touch the cache, another conversation or model than the one that last replied, and a context that was compacted, cleared, rewound or resumed since (each forgets the lifetime) get no shed either. The setting is read when the conversation starts.

The same turn start also installs a summary written ahead, when one is ready and still valid, before the old results are trimmed: the context is rewritten at full price anyway, so the smaller one is what gets sent. It writes no summary of its own and never waits for one still being written; if the ready one no longer fits the conversation, nothing happens and the pass at the shortening point writes a fresh one when it is needed. The compaction record says `prepared`, and the detail behind Ctrl+O says "Compacted because the prompt cache expired, using a summary written earlier". The `pre_compact` and `post_compact` hooks run for it as for any automatic pass.

Limits worth knowing:

- Only an ordinary prompt asks for it. A paused turn that is resumed and a message sent to a running sub-agent do not, so they send old results as they were.
- It is not a threshold pass: the `pre_compact` and `post_compact` hooks do not run for it, it does not count toward the circuit breaker, and it needs `recordShedHistory` on (the default) so the originals are always kept; with it off, nothing is shed.
- Results that conversation evidence recall surfaced are not marked on the history, so they are not protected: only pinned results, errors and the newest six are. Recall can still find the original in the log.

# Automatic historical evidence

Recorded CLI conversations enable the
[SDK evidence recall step](../sdk/evidence-recall.md) by default, including
resume turns using the conversation host. It can supply historical
details missing from a retained preview or compacted history without requiring
the user to name an archive tool. Stateless sessions do not gain archive access;
the SDK itself still requires the host to install this step.

Set `compaction.recallEvidence: false` to keep the previous CLI default and avoid
automatic archive reads and query-planning inference. Explicit
`search_conversation` and `read_conversation` tools remain available. Project
memory's separate `memory.recall` setting does not disable conversation evidence.

When recall is enabled, `resolveEvidenceQueries` defaults to `true`. Short
follow-ups with preceding visible conversation may make an additional tool-free
model call to identify the subject of a historical question. Its terms must be
grounded in exact quoted conversation text. Self-contained/new-topic queries
keep their own terms; present-state questions are not expanded with historical
terms. This interpretation does not prove the final answer or file freshness.
See the [SDK planning bounds](../sdk/evidence-recall.md#selection-and-limits).

The preparation call shares the turn's model/provider chain, effort, token budget
and cancellation, with at most 512 output tokens and a ten-second deadline.
It is separate from the retrieval deadline below. Repeated iterations reuse the
plan for that input, but revalidate the evidence. Set
`compaction.resolveEvidenceQueries: false` to retain the previous local-only,
literal-query behavior and avoid the additional inference cost. This setting
has no effect when `recallEvidence` is off.

Planning and retrieval are optional preparation: invalid model plans, deadlines
or read failures are diagnosed so the main request can continue. When room
permits, a temporary availability note identifies the failed stage without raw
error text or a claim that history is absent. Failed planning can still use the
unchanged current-query tokens for bounded literal retrieval; its note remains
beside any fully validated records. It does not claim to have resolved a referent
or temporal intent. Failed retrieval supplies no evidence. Explicit archive tools remain usable;
an unavailable planner does not spend another planning call every iteration.
This is not a guarantee that the model will recover a missing detail or select
the right source. The [default-recall experiment](../../research/conversation-evidence/default-recall-results.md)
records the natural CLI control, inference usage and its limits.

Each request scans at most four bounded pages, accounting at most 8 MiB of
source/metadata bytes across those pages, from this conversation's session log
only. The read is bounded, not an exhaustive search of a long conversation. Up to four ranked
passages occupy at most 6,000 added characters. A one-second deadline cancels
optional retrieval; source or ownership failures expose no cached passage.
Text recorded only as a preview is labelled as one. Authenticated retained
output keeps its source tool, error flag and exact record/byte reference.

The pass first visits at most two pages from the requesting invocation's live
writer, then uses the remaining page/read budget for earlier turns.
Live search follows authenticated completed records, including originals shed
by compaction. The current turn is excluded from the settled-history pass, so a
missing live owner cannot silently fall back to reading an active turn as
settled history. Unsupported capture and incomplete traversal remain incomplete.
When another page remains, recalled context supplies a `search_conversation`
call with an opaque `cursor` for the unfinished live scan and/or closed-history
scan. The model can continue directly from that position. Source bytes are
revalidated and the tool's normal page/read limits still apply. Live cursors
require the same requesting writer; they cannot fall back to closed history
after it ends. An incomplete empty scan is explicitly reported even without a
selected passage. Automatic passes themselves still start at the current source.

The live continuation retains earlier preview/unavailable omissions from its
automatic scan. Exhausting the next pages clears the “more pages” condition,
not an already observed omission. A healthy scan can finish as complete;
missing evidence in a different history scan does not taint that live cursor.

Explicit `search_conversation`/`read_conversation` provide further pages and
exact text after compaction. New searches still use a literal query; cursor-only
continuation restores its host-owned query. Automatic passages are historical context, not a new user message or
proof of current workspace state. The feature neither reads the current
workspace to infer its past nor replays a state-changing action.

# Execution environment facts

The environment context names the host OS type and release reported by Node,
not a guessed distribution version. The host execution shell comes from the
same SDK resolver that launches commands, including `NAMZU_BASH_SHELL`
overrides and the platform fallback; it is not the login `$SHELL`. For a
sandbox, the context distinguishes the host from the guest launcher: bash
when available in the guest, otherwise `/bin/sh`.

When the user's PATH has no `node`, the environment block says so and names the directory of the runtime's own node binary, which shell commands get at the end of their PATH (see [The bash tool](../sdk/bash-tool.md#node-on-the-shells-path)). It says nothing when `node` already resolves.

Read-only Git probes compare the worktree's administration directory with its
common repository directory. When they differ, the date/branch reminder also
says this is a linked worktree with its own files and HEAD but shared
repository history. That note stays out of the cached environment prefix and
is not repeated while the recorded facts match. A failed probe makes no
worktree claim. No Git settings or worktree state are changed.

# Runtime model identity

A hidden conversation reminder names the exact requested model ID and provider
for the current turn, without replacing Namzu's identity or changing the
cached system prefix. It is emitted again only when the selected route changes
or the earlier reminder is no longer in the supplied history (for example,
after compaction). Provider fallback notices remain the authority for a later
route; the reminder describes the requested route, not an inferred model behind
an alias. The available catalogue contract has no knowledge-cutoff field, so
no cutoff date is asserted or derived from an ID, release date or family name.

# Files that changed under the model

When a file the model read whole (or wrote, or edited) is changed on disk by something else, the next request carries a hidden note: the file changed since it was read, the change is usually deliberate, treat the file as it is now and do not put the old text back, and say so instead of undoing it if it looks wrong. The note shows the changed lines with 8 lines of context and their line numbers, up to 8,192 characters of changed text for a file. Complete notes, including filenames, frames, truncation markers and separators, use at most 16,384 characters in one request. Notes that do not fit are deferred to a later request, even if their files do not change again. Files whose names mark them as secrets (`.env`, `*.pem`, `*.key`, SSH keys), files beyond the bounded comparison read and files with no earlier text to compare get a note without the text and the advice to read the file. A change is told once: the same body is not said again when only its modification time moves, and a file that this session's own shell command may have written is the model's own change: the command names the file as a whole path token (`a.ts` is not found in `data.ts` or `a.ts.bak`, and a file called `go` is not named by `go test`) and is not made only of looking commands (`cat`, `grep`, `git diff` and the like, with no redirect into a file), so a file that was only read leaves an outside edit reported. A command that writes (a heredoc, `sed -i`, a script) that names the file and gets no note, though the next edit still needs a current read. A note is not a full read: neither its diff nor a text-free notice updates the read or write witness. An edit or write still requires a current read when the file moved, including when its content was withheld or truncated. Truncation markers count toward both text budgets. A file read only in part is not watched, and an edit or write over a file that moved without being noticed is still refused as before.

# `/context`

`/context` draws where the window goes. A grid of squares stands for the whole
window: 10 by 10 (100 squares), 5 by 5 on a terminal under 80 columns, and
20 by 10 for a window of a million tokens or more. Each category fills
`round(tokens / window x squares)` squares, at least one, in a colour of its
own. A category's last square is `⛁` when it is at least 70% full and `⛀`
below that; free space is a dim `⛶`; the auto-compact buffer, when it is
drawn, comes last as `⛝`.

Beside the grid: the model, `used/window tokens (percent)` (`42k/200k tokens
(21%)`, with a leading `~` when the size is an estimate), and one line per
category with its size and a one-decimal share. The categories, in order, are
System prompt, System tools, MCP tools, MCP server instructions, Custom agents,
Memory files, Skills and Messages, then Free space. A category with nothing in
it is left out. Messages is what is left of the provider's measured size once
the other categories are taken out, so the lines add up to the window.

When the provider lets the prompt cache lifetime be chosen, `Prompt cache lifetime: 5 minutes` (or `1 hour`) follows the legend.

The Autocompact buffer (the room kept for a reply plus 13,000 tokens, 33,000 on
a 200,000-token window) is drawn whenever automatic shortening is on, whatever
the window's source; free space is the window minus what is used and the
buffer. (Before this change it was drawn only for a window set in the config or
assumed for an unrecognised model, so on a window the provider declares the
numbers were 33,000 tokens higher in free space.) An `Auto-compact window:`
line appears only when the window was set in the config or assumed. Tool
definitions that load only when needed (tool search) are listed after the
categories as `System tools (deferred)` and `MCP tools (deferred)`, dim, with
no squares and no share: they are not in the request, so they are not counted
as used. When the context is past the window, a red line says by how much and
to run `/compact`.

The sizes are gathered by one shared module (`src/integrations/sessions/context-gather.ts`)
that the Desktop's context panel uses too, so the two agree.

Under the grid, each list that has something in it: MCP tools (`/mcp`), Custom
agents (`.namzu/agents/`, grouped by Project and User), Memory files
(`/memory`, one line per instruction file) and Skills (`/skills`, a rough size
rounded to ten, or `< 20`). Sizes are estimated from characters, except that
the total is the provider's own count when it gave one.

Advice follows, warnings first and then by how much it could free: context at
80% or more; a tool whose calls and results are at least 15% of the window and
10,000 tokens (shell, read, search and web fetch each get their own hint, any
other tool at 20%); file reads at 5% and 10,000 tokens; memory files at 5% and
5,000 tokens, naming the three largest. There is no advice once the context no
longer fits. Before the first reply, which is when the window is first known,
`/context` says there is no size yet.

The footer's notice slot also shows `N% until auto-compact` once the context is
within 20,000 tokens of the summary point. A compaction hides it until the next
turn starts; see [the composer footer](terminal-design.md#the-composer-footer).

`/context details` adds, under the advice, the strategy and thresholds, the number of tool results
cleared, messages shortened and summaries written. `salience` starts reducing
less useful content at its soft target and summarises older history at its
trigger; `structured` clears older tool results at its trigger and summarises
when needed. Every completed pass also leaves a `✻ Conversation compacted` row in the transcript, and a manual `/compact` counts as a pass here too.
These cleanup counters cover the session, while the context size is the latest
reported measurement and can fall after cleanup.

`/cost` reports tokens and own model-call cost for the current or latest turn.
It does not accumulate every conversation turn and does not use token spend
as a context-fullness gauge. Delegated token usage, when available, is labelled
separately. `/cost details` shows pricing scope and any context measurement;
unknown prices, measured zero and partly priced usage remain distinguishable.
