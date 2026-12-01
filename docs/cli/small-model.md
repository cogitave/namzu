---
type: Reference
title: The small model for side jobs
description: The smallModel config key, how a side job picks its model, what it is used for (conversation titles, the answer web_fetch extracts), how its tokens are counted, and why it never blocks or fails a turn.
resource: packages/cli/src/integrations/small-model/side-model.ts
tags: [cli, config, models, titles, web]
status: stable
---

# The small model for side jobs

Some work happens beside a conversation and does not need the conversation's
model: naming the conversation, and answering a question about a web page. Both
are short requests, and on a large model they would cost more than the work is
worth. Namzu runs them on a small model.

## Which model

In this order:

1. **`smallModel`** in your user or managed config, or the process-local
   **`NAMZU_SMALL_MODEL`** export: `provider/model`
   (for example `anthropic/claude-haiku-4-5`), or a bare model id, which means
   that model at the provider the conversation runs on. A model id that itself
   contains a slash (`meta-llama/llama-3-8b`) is read as a bare id unless its
   first segment is a provider this machine has.
2. **The cheapest priced text model the active provider lists.** The listing is
   the one `/model` offers, filtered by the same rule, and a model is priced from
   its own `inputPrice` and `outputPrice` or, when the listing has none, from the
   in-tree [price catalogue](../sdk/model-prices.md). The cheapest is the lowest
   input plus output price; a tie goes to the larger context window. A model
   whose price nobody states is never chosen, because an unknown price is not a
   free one; a negative rate (OpenRouter's `-1` for a router with no fixed
   price, such as `openrouter/auto`) counts as not stated, and a router is never
   chosen, since it answers with whatever model it picks (a five-word title once
   came back from a reasoning model that spent 1,273 tokens on it). Models that
   cannot stream, take no text, or are not chat models (embeddings, speech,
   image, music, video and moderation ids, and `:batch` variants, which are
   queues) are skipped. When ids read `vendor/model` the conversation's own
   vendor is searched first, so a conversation on `anthropic/claude-haiku-5.5`
   gets that vendor's cheapest model and not another vendor's; the whole
   listing is used only when that vendor has no priced model. The listing is
   read once per conversation model and bounded to three seconds.
3. **The conversation's own model**, when no model can be priced or the listing
   does not answer.

`smallModel` is accepted from the user and managed config layers and the explicit
`NAMZU_SMALL_MODEL` export, never from a project's `namzu.config.json`. The export
overrides user config; managed config remains final. See
[process-local model profiles](model-profiles.md) for the complete launch profile.

```yaml
# ~/.namzu/config.yaml
smallModel: anthropic/claude-haiku-4-5
```

Desktop Settings, Models, shows it as a text box that offers the models Desktop knows and accepts any other name; when `NAMZU_SMALL_MODEL` is set in the engine's environment the row says so and that the variable is used instead of the saved value (`namzu config get smallModel` says the same for the shell it runs in).

## What it runs

| Side job | When | Request |
| --- | --- | --- |
| [Conversation title](#conversation-titles) | After the first message of a conversation | No tools, 60 tokens |
| [The away recap](#the-away-recap) | After a conversation was left alone for a few minutes with the window out of focus, or on `/recap` | No tools, 120 tokens |
| [A suggested next message](turn-notes.md#prompt-suggestions) | After a reply ends in the terminal app, unless `promptSuggestions` is off | No tools, 60 tokens |
| [Which memories go with a message](memory.md#how-a-memory-is-chosen-for-a-message) | Once per message, when recall found candidates; skipped on the conversation's own model | No tools, 200 tokens, 2 seconds |
| [Curating what turns learn](memory.md#how-what-turns-learn-is-curated) | After a turn ends (idle), when the next turn starts, and when the session closes, for up to eight claim sets at a time; skipped on the conversation's own model | No tools, 1,200 tokens, 25 seconds |
| The answer `web_fetch` extracts ([web tools](../sdk/web-tools.md)) | When a page is fetched with a `prompt` | No tools, 8192 tokens |

The live label of a running background agent is a third side request of the same
kind, but it runs on the agent's own model and is described in
[Delegated work](delegated-work.md).

## It never blocks or fails a turn

A side request is made beside the turn, never in front of it. If it cannot be
made, every caller does what it did before the job existed:

- no credential for the small model's provider, a listing that does not answer, a
  request that errors or is cancelled, an empty reply: the title stays the first
  message, and `web_fetch` returns the page as markdown instead of an answer;
- the turn's token limit has no room for it: the request is not made.

Nothing is shown to the person when a side job fails.

## Its tokens are counted

A side request is spend of the turn it belongs to, so it is charged to that
turn's token ledger, the way a [live label](delegated-work.md) is. A request made
in the turn (the page answer) is admitted against the turn's limit first and
counted with the usage the provider reported. A title is asked at the same time
as the turn's own first request, while the turn's account is busy, so it runs now
and its usage is counted when the turn's request has closed. A session with no
delegation runtime has no ledger to count on and makes no side request.

There is no setting that turns side jobs off. To keep them on a model you
choose, set `smallModel`.

## Conversation titles

`/resume` lists conversations by title. A title taken from the first thing a
person typed reads as a sentence that was never meant to name anything, so the
small model is asked for a name on each message until the conversation has one:

- a noun phrase of two to five words in sentence case, led by the most specific
  thing the message names (a file, component, issue number or error), keeping
  identifiers as written, with no request verbs ("fix", "add", "investigate") and
  no trailing abstract noun ("review", "evaluation");
- written in the language of the message;
- the message is sent as data inside tags, with an instruction not to follow it;
  a message under 10 characters is not named, and one over 2000 is cut to its
  first 1500 characters, a marker, and its end;
- the words are the person's own: the Desktop attachment wrapper and pasted text
  are left out (a message of only attachments is named from the first file's name);
- a greeting, thanks or a message with no subject gets an empty title, so the
  first words stay as the name and a later message with a subject names it. A
  short label such as "Greeting" would stick, since a conversation with a title is
  not asked again.

Terminal and Desktop follow one rule through the same code: one request at a time
per conversation, a request that fails or names nothing lets the next message try
again, and a conversation that has a title is not asked again. The title appears at once in the
[terminal title](terminal-design.md#the-terminal-title) and is saved to the
conversation when no turn is holding its log (at the end of the turn, or when the
queue is empty): a `session_updated` record with `titleSource: derived`.

A name a person chose is never replaced. `/rename` writes a named title, which
wins over the generated one whenever it was written; removing the name falls
back to the first message. `/rename` with no name asks the small model to name
the conversation from what was said so far and saves the result as a name (the
editor opens when there is no small model or nothing to name yet). Desktop lists
the same stored title and shows the generated one through the `namzu/session/title`
notification; its rename to an empty name restores the title from the first
message and does not ask the model.

## The compaction summary

A compaction (`/compact` and every automatic pass) asks the small model to write the summary that
replaces the older part of the conversation; see
[Who writes the summary](context-and-compaction.md#who-writes-the-summary). Unlike a title, it
runs only on a model that was set aside: `smallModel` or the provider's cheapest text model. When the
route falls back to the conversation's own model, or the call fails, the summary Namzu extracts
without a model is used. `compaction.modelSummary: false` turns it off. The part being replaced, including tool output, is sent to that small model, which may belong to another provider than the conversation, so turn the summary off if that part must stay with one provider. The call has a total limit of two minutes (`compaction.modelSummaryTimeoutMs`); past it the extracted summary is used.

## The away recap

When the terminal window loses focus and a finished reply has been left alone for three minutes,
the small model writes a recap of under 40 words that is shown as a row when you come back (see
[Focus and the away recap](terminal-design.md#focus-and-the-away-recap) for when it runs and how it
looks). It needs at least three typed prompts in the conversation and two since the last recap. It sends a bounded digest, never the whole conversation: at most the last 12 typed prompts
and final replies, each cut to 600 characters, 6,000 in all, with tool output left out. The newest
prompt is always in it, so a correction you made last is what the recap reflects. The digest is
wrapped as data, the request has no tools, a failure shows nothing, and a result that arrives after
you came back or switched conversations is dropped. The route is the one every side job takes:
`smallModel`, else the cheapest text model of the provider, else the conversation's model. Switch
it off with `tui.recap: false`, `/config recap off` or `NAMZU_RECAP=0`.
