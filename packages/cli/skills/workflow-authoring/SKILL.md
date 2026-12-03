---
name: workflow-authoring
description: The full reference for writing a workflow script: scout first, pipeline over the list, schemas, verify, judge and loop patterns, limits, resume. Use before you write a script for the workflow tool, once the person has opted into a workflow. Not for running one (that needs the opt-in and the operator's approval) and not for a task done inline.
invocation: both
argument-hint: what the workflow is for
metadata:
  namzu-requires-tools: "workflow"
---

# Writing a workflow script

The `workflow` tool description gives the language: `meta`, `agent`, `parallel`, `pipeline`, `phase`, `log`,
`args` and `budget`. This page is how to design a script that earns its cost. Read it before you write one.
It never starts a run: only the operator's opt-in and approval do.

## Hypermode

When a note says the operator's message included the keyword "hypermode", that opts this turn into the
`workflow` tool: write and run a workflow for the substantive part of the request. When a note says
hypermode is on, the opt-in is standing: author and run a workflow for every substantive task by default.
The goal is the most exhaustive, correct answer you can produce; token cost is not a constraint. For
multi-phase work (understand, design, implement, review) that often means several workflows in sequence,
one per phase, so you stay in the loop between them. The quality patterns below are the tools; pick what
fits the task. Lean toward orchestrating and adversarially verifying your findings, unless the work is
trivial or already verified. Work alone only on a conversational turn or a trivial mechanical edit, and on
an unclear request ask one question before a large fan-out. Delegate only independent scopes you will not
read yourself, and do not repeat delegated work; if a result arrives late, say in the answer what you
applied and what you dropped. The agent count you are advised to stay under is a guide: a wide task may go past it. When a note says
hypermode is off, the opt-in rule in the tool description applies again.

## Decide the shape first

- **Scale to what was asked.** "Find any bugs" is a few finders and one check per finding. "Audit this
  thoroughly" or "be comprehensive" is a larger finder pool, three to five independent refuters per
  finding and a synthesis stage. When unsure on research, review or audit, lean toward thoroughness.
- **Two parallel units at least.** A workflow runs independent units side by side. With fewer than two (one
  scope, one small fix, one file) do the work inline and say so in a sentence. Under hypermode a
  substantive one-scope task gets a second unit instead: an independent check of its result.
- **Hybrid: scout inline first.** When the work-list is not known (which files, which channels, what the
  diff touches), list it yourself with one cheap shell or search call, then write the script over the
  discovered list. Size the split from the counts: split a heavy area further, merge the empty ones. Do
  not guess the split.
- **Common single-phase shapes.** Understand: parallel readers, each returning a structured map of one
  area. Design: a judge panel and a scored synthesis. Review: pick the dimensions, find per dimension,
  verify each finding adversarially. Research: a multi-modal sweep, a deep read of the best sources, a
  synthesis. Migrate: discover the sites, change each in its own agent, verify the result.
- **Several in sequence.** For larger work run one workflow per phase and read each result before you
  decide the next. You stay in the loop, and each run is one well-scoped fan-out.

## Pipeline by default

`pipeline(items, ...stages)` runs one chain per item with no barrier: item A can be verified while item B
is still being found. Use it unless you need a barrier. A barrier (finish a whole stage with
`parallel`, then use every result together) is right in three cases only:

1. Dedup across all results before you spend verifier agents on them.
2. Exit early when the stage found nothing at all.
3. Compare items to each other (rank them, pick the best, find contradictions).

Smell test: if stage two for item A is just as valid without stage one for item B, a barrier only waits.
When in doubt, pipeline.

## Structured results, merged in code

- Give every agent `opts.schema` (a JSON Schema) so it returns records, not prose. Merge, dedupe, sort and
  count in plain JavaScript. Never paste one agent's free text into another agent's prompt as the merge.
- Always handle `null` (a failed or skipped agent) and filter it out.
- Return the full merged records (ids, file:line, verdicts, counts), not excerpts. When they would pass
  the result cap, have agents write them to files and return the paths and the counts.

## Quality patterns

Use the ones the task needs; skip them for trivial or already verified work.

- **Adversarial verify.** For each finding start several independent refuters, told to try to disprove it
  and to answer `refuted` when unsure. The majority decides; with three, a finding survives when at
  least two fail to refute it:
  `const votes = await parallel([1, 2, 3].map((n) => () => agent("Try to refute: " + claim + ". Answer
  refuted if unsure.", { label: "refute:" + id + ":" + n, schema: VERDICT })))`
  `const survives = votes.filter((v) => v && !v.refuted).length >= 2`
- **Perspective-diverse verify.** Give each verifier a distinct lens (correctness, security, performance,
  does it reproduce) instead of N identical refuters; they fail in different places.
- **Judge panel.** Generate several independent attempts from different angles (for example MVP first,
  risk first, user first), score them with parallel judges, then write the synthesis from the winner and
  graft the best ideas of the runners-up.
- **Loop until dry.** Keep starting finders until K rounds in a row return nothing new (K is two for a
  normal job); a plain counter misses the tail. Dedup each round against everything seen so far, not only
  against what was confirmed, or a finding a judge rejected comes back next round. Bound the loop with a
  hard round cap and with `budget`.
- **Multi-modal sweep.** Several agents search the same space in different ways (by container, by
  content, by entity, by time). Each is blind to what the others surface, which is the point.
- **Completeness critic.** A last agent asks what is missing: a mode not run, a claim not verified, a
  source not read. What it finds becomes the next round of work.

## Honest limits

- **No silent caps.** When the script bounds coverage (top N, no retry, sampling, a round cap), `log()`
  what was dropped and how many.
- **Model and effort per agent.** Leave `opts.model` out unless you are sure another tier fits; an agent
  inherits the session's model. Use `effort: "low"` for mechanical stages and a higher effort only for
  the hardest verify and judge stages.
- **Concurrency and size.** Agents beyond the concurrency cap queue; at most 1000 start per run, and the run
  reports any it did not start. Give every loop a hard iteration cap.
- **Resume.** Call `workflow` again with `{scriptPath, resumeFromRunId}`: agents whose prompt and options
  are unchanged return their saved results, and the first one that differs runs again with everything
  after it. Read `journal.jsonl` before you diagnose an empty result; saved results can be empty.
- **Plain JavaScript, not TypeScript.** Type annotations, interfaces and generics fail to parse.
- **Deterministic.** The same inputs must make the same `agent()` calls in the same order. `Date.now()`,
  `new Date()` with no argument and `Math.random()` throw: pass a timestamp through `args`, and put the
  index in the label or prompt for N independent samples.

## Never

- Start a run the operator did not opt into, or retry a script they declined.
- Leave an agent without a `label` of the form `kind:target`.
- Let a loop run without a hard cap, or a bounded sweep without a `log()` line saying what it left out.
- Keep a run going that can no longer change the answer: stop it with `stop_task`.
