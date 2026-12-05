---
type: Reference
title: Plan mode in the CLI
description: What plan mode lets the model write, how it presents a plan and what the approval box offers, which mode each answer switches to, the hidden reminders that restate the rules and nudge the task list, and how to approve a plan in Desktop.
resource: packages/cli/src/plan/exit-plan-mode-tool.ts
tags: [cli, plan-mode, permissions, reminders]
status: stable
generated: { by: process:claude-code, at: 2026-10-19T00:00:00Z }
---

# Plan mode in the CLI

Plan mode (`‖ plan mode on`, reached with Shift+Tab or `/permissions plan`) lets the model read, search and think but not change anything. Since 2026-10-19 it also has a way out that does not depend on you typing "go ahead": the model writes its plan to a file, presents it, and you approve it. Reading the session's own plan file back in plan mode is not asked about, although the file lives outside the working folder; any other read outside the roots still asks. The labels are in our own words. [Terminal design](terminal-design.md) and [Slash commands](slash-commands.md#permissions) describe the rest of the mode.

## Proposing plan mode

The model can propose planning before a change that is not small (a new feature, several reasonable approaches, an edit across several files or one that alters existing behaviour, an architectural choice, a task whose scope has to be explored first) by calling `enter_plan_mode`. The tool is deferred: it costs one line in the deferred list and is loaded only when the model looks for it. It takes no arguments and asks you "Enter plan mode?" with two rows, "Yes, plan first" and "No, go ahead". Only a yes switches the session, through the same change Shift+Tab makes, and the transcript says `Permissions: Plan (read-only) for this conversation.` The model then reads that plan mode is on, where the plan file is, and that it ends by presenting the plan with `exit_plan_mode`. Any other answer (no, Esc, a closed question) leaves the mode alone and tells the model to carry on directly.

It does not ask when the answer cannot matter: in Auto mode (you chose not to be consulted per step) it switches straight away, and in plan mode it only says plan mode is already on. Every other mode asks, bypass included, and the question is the tool's own screen, so no second "do you want to run" box opens in front of it. When nobody can be asked (a headless run, a scheduled run), it does not switch; the model is told to carry on. Delegated agents and `namzu exec` do not have the tool.

## The plan file

Plan mode keeps one plan file per session, inside the session's own directory:

| | Namzu |
|---|---|
| Where | `~/.namzu/projects/<slug>/<session-id>/plans/plan.md` (`SessionPaths.planFile`) |
| Who may write it | the model, in plan mode, with the write and edit tools |
| A directory setting | none |
| Sub-agents | none: delegated agents in plan mode only read |

In `plan` every other change is still refused with the plan-mode feedback (in a session that has the plan file the text tells the model to write the plan to the file and call `exit_plan_mode`, not to present it as its reply), shell commands that only read (`ls`, `cat`, `git status`, `sed -n '1,40p' file`, a `cd` before them; see [the bash tool](../sdk/bash-tool.md)) run without a refusal, a `deny` rule still wins, and a rule that asks to review a write to the plan file still has its question asked. With the sandbox on, the host gives the file tools access to the session’s plan file so they can save and revise it before approval. Shell commands still use the sandbox’s own filesystem boundary. The check is the call's resolved path, so only exactly that file passes: a sibling, a prefix or another tool does not. The file is not removed when the plan is approved; it is part of the session and `/resume` finds it with the conversation.

## Presenting the plan

The model finishes planning by calling `exit_plan_mode`, which takes no arguments and reads the plan from the file, so what you approve is what is on disk. It refuses, with a reason the model can act on, when the mode is not `plan`, when the file is missing or blank, and when nobody can answer (a headless run: the model is told to end its reply with the plan and say which mode to switch to). The terminal and Desktop can present a plan for approval. Delegated agents and `namzu exec` run without this tool. Its schema rides every request of a session that has it, even under deferred tool loading, so the model never has to search for it first (`enter_plan_mode` stays deferred).

The approval box shows the plan as formatted text, the way the transcript draws a reply (headings, bold, inline code, lists, tables, code blocks), not as markdown source. The pager counts the rows as drawn, so `rows 1-12/48` is what is on the screen. Then:

1. **Yes, and use auto mode**: shown first, only when the session can enter auto mode now (a model to check each call, and not switched off by `permissions.disableAutoMode`); leaves plan mode for `auto`. The rows are numbered in the order shown, so without it the rest start at 1.
2. **Yes, and auto-accept edits**: leaves plan mode for `accept-edits`. When the session may run without asking (`--dangerously-skip-permissions`, `--permission-mode bypass`, `--allow-dangerously-skip-permissions`, or `permissions.defaultMode: bypass`), this row is **Yes, and run every tool without asking** and leaves for `bypass`.
3. **Yes, and ask before each edit**: leaves plan mode for `prompt`.
4. **No, keep planning**: a text row. Type what to change and press Enter; the words go to the model as the reason the plan was not approved, and the mode stays `plan`. Enter on an empty text row does nothing.
5. **Start a new session with this plan**: choose the permission mode on the next screen. The terminal stops the planning reply and starts implementation in a fresh conversation in the same project. Bypass is offered here when it is available and you have already acknowledged it. Esc on the permission screen returns to plan review.

The box is sized from the screen: the plan page gets every row left after the box's own rows (the title, the question, the answers, the key line) and the two rows the conversation keeps above it, so the question and all the answers stay on screen from 18 rows up with four answers (one row more with the auto-mode row or when the plan sits outside the session folder), and the plan scrolls by page instead of the box overflowing.

Keys: ↑/↓ or a digit pick a row, Enter takes it, PgUp/PgDn page a long plan, typing anywhere starts the text row, Esc keeps planning without words, Shift+Tab approves the first row with whatever is typed ("Yes, and use auto mode" when the session offers it, otherwise accept edits), Ctrl+C stops the reply. Approving waits out the same settle window every consent screen waits out, so a key already in flight cannot approve a plan you have not read; refusing never waits.

Approving in the current conversation applies the mode through `applyPermissionMode`, the change Shift+Tab makes, before the tool answers, so the turn's next decision is already made under it and the footer says `accept edits on` (or nothing, for `prompt`). The model reads the approved plan, where it is saved and any words you typed with Shift+Tab. The plan file is named "the plan" wherever the screen mentions it (`Write(the plan)`, `Wrote 12 lines to the plan`, `Saved as the plan`), never by its folder, even when the path is long enough to be shortened in the row; only a path inside the Namzu home's `projects/` folder, or one with a session id before `plans/`, is read as the plan, so a project's own `plans/plan.md` is shown as a path; the transcript gets `✓ Plan approved · <mode>` with the plan under it (collapsed, `ctrl+o` expands); words typed to keep planning appear as `Changes asked for · …`.

The new session starts with a message naming its copy of the approved plan file, listing open todos and carrying a short handover of files, decisions and constraints. The terminal saves the approved text in the planning conversation too. It copies pending and in-progress todos and dependencies between them. The handover uses the configured small-model route with a three-second deadline and falls back to a plain note pointing to the plan. The planning conversation has a one-line note with the new session ID when reopened with `/resume`.

## Approving a plan in Desktop

Choose **Plan only** in the permission picker. When the model presents the plan, **Review the plan** opens above the message box with the formatted plan and the permission modes available in that conversation.

- **Yes, and auto-accept edits** lets ordinary edits begin right away. If Full access is available, the card offers **Yes, and run every tool without asking** in its place.
- **Yes, and ask before each edit** switches to Ask first.
- **Yes, and use auto mode** appears when Auto can check tool calls.
- Enter what should change and choose **No, keep planning** to give the model your feedback and stay in Plan only.

Approval changes the picker and applies to the next tool call in the same reply. If the plan file changes while the card is open, review and approve the new version before work can start. Approval buttons become available after the card settles.

## Reminders

A turn in the terminal is fed hidden reminders through the SDK's [reminder channel](../sdk/reminders.md): user-role runtime messages that are part of the history but never drawn in the transcript (a resumed conversation does not show them, an export labels them `Reminder`). Each opens with a tag line (`<system-reminder kind="…">`) that a later request reads to know what was already said.

**Plan mode.** Reminder cadence:

- Nothing is sent unless the mode is `plan` or has just stopped being it.
- The first reminder of a stretch is sent at once (the first request after the mode is entered, even mid-reply). After that, one is sent only when 5 operator messages have gone by since the last; model requests inside one reply do not count.
- The 1st, 6th, 11th … reminder of a stretch carries the full rules; the ones between are one line naming the plan file and the two ways a turn may end.
- Re-entering plan mode after leaving it, with a plan file already there, adds a note: read the old plan first, start over if the task is different, revise it if it is the same, and edit the file before presenting.
- Leaving plan mode, by an approval or by Shift+Tab, sends one note that the mode is off and where the plan is.

The full text: change nothing except the plan file, understand the request and look for code to reuse, settle on one approach, write context, approach, files, reuse and verification, and end the turn only by asking the user a question or by calling `exit_plan_mode`, never by asking in plain text whether the plan is fine.

**Task-list nudge.** After 25 model turns (assistant messages) without `task_create` or `task_update`, and at most once per 25 model turns, the model is reminded that the task tools exist and shown the current list (`#<id>. [<status>] <subject>`). The nudge speaks only while the current request has run three or more tool steps, because a list is for work of that size; a long conversation of short requests is not nudged. It is a hidden reminder for the model alone: the transcript, `/export`, a resumed conversation and the history a host reads never show it, and its text tells the model to keep it out of its replies. The counts come from the conversation, so they survive a resume and start again when compaction shed the history they were counting.

## What this does not do, and what is open

- **No plan editing in the box.** The plan is read-only in the box (the file can be edited on disk before answering, and the next `exit_plan_mode` reads it again).
- **No cloud refinement row** and no `plansDirectory`.
- **No `ultraplan` and no phased exploration prompt**; the full reminder says to use read-only explore agents for wide questions. The `Agent` tool also offers a read-only `plan` type that returns a step plan; see [Delegated work](delegated-work.md#built-in-agent-types).
- **An empty plan.** The tool answers the model that there is nothing to approve.
- **Esc with no words** keeps planning.
- **Starting a new session with the plan** is a terminal approval choice.
