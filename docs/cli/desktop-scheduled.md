---
type: Guide
title: Scheduled tasks in Desktop
description: The Scheduled page of Namzu Desktop - the sidebar button and its mark, the task list and its cards, the empty state and templates, a task's detail page, the four actions and what they refuse, and what is left to the terminal for now.
resource: packages/desktop/src/renderer/schedule-page.tsx
tags: [cli, desktop, schedule]
status: stable
generated: { by: human:bahadirarda, at: 2026-11-30T00:00:00Z }
---

# Scheduled tasks in Desktop

Desktop shows the tasks that `namzu schedule` keeps and lets you pause, resume, run and delete them.
Tasks run while Namzu is open, including when the window is closed to the tray. If you enable start at
sign-in, scheduling starts when Namzu starts. The optional [schedule service](scheduler-service.md)
also runs tasks while Namzu is closed. Desktop skips starting its scheduler in Safe Start.

Desktop and the service use the same job files, ownership lease and run history. Desktop waits when
a service for the same Namzu home is answering. Restarting Desktop uses the same catch-up rules
and preserves the record of which times have already run.

The Windows installer includes the scheduler in its bundled command line. Run `namzu schedule` commands
from Desktop's terminal even on a machine without a separate Namzu or Node installation. Running
`namzu schedule service install` from that terminal registers the bundled runtime with Windows Task Scheduler.

## The entry

A row named **Scheduled** (a clock) stands in the sidebar's top navigation group, right under **New conversation**
and before the Pals and Projects sections (and a clock button in the collapsed rail). It is drawn only after the
engine has answered the schedule reads, so an older engine or a Pal's window never shows it. A dot on it says a run
waits for you, a task is held, or a task paused itself after failures. It reads the list every 30 seconds and when
the window comes back into focus, and every 5 seconds while the page is open.

The title bar’s **Go back** arrow returns to the previous conversation or project screen. **Go forward**
returns to **Scheduled tasks**.

## The list

The page is a serif title, **Scheduled tasks**, then the tabs **Yours** and **Templates**, the search, filter
and sort buttons and **New task**. Under them a line says when tasks run and offers a command to copy if you want
them to run while Namzu is closed.

- **Search** matches a name or a folder regardless of case or accents. The letters I, İ, ı and i all match
  each other, so `iş`, `RAPORLARI` and `raporlari` each find `İş Raporları`.
- **Filter** offers All tasks, Active, Paused and Needs attention. **Sort** offers Next run
  (the default, with tasks that have no next run last) or Name.
- A **card** shows a tile (a warning or error colour for a run that waits or a task that failed), the name, a
  status chip (Active, Paused by you, Paused after failures, Held, Waiting for confirmation), Namzu's own chips
  (**Waiting for you**, **Script · 0 tokens**, **Script + agent**, **Gate**), the schedule in words with the folder,
  and the next-run and last-run lines. On its right: **Run now**, the switch, edit and delete. A click on the card
  opens its page; the controls do not.
- Completed and expired tasks are left out; the foot says "N completed tasks hidden · Show completed".
- **New task** opens a menu: **Create with Namzu** opens a new conversation with the request in the box, unsent;
  **Set up manually** is for now the terminal text (below).
- With no task the page shows a stopwatch, "No scheduled tasks yet.", **Set up manually**, a dotted rule and six
  templates (Daily briefing, Inbox triage, Meeting prep, Weekly review, Content ideas, Monitor a topic: Namzu's own
  text and schedule each, nothing tied to an account). The **Templates** tab shows the same list.

## A task's page

**Scheduled tasks** goes back. The header has the name, its chips and schedule and next run, and the same four
controls. **Runs** shows the last run (status, times, tokens, calls refused, its summary, **Open session**).
**History** lists runs, skips, missed times and changes to the task, newest first, with **Show more**.
**Instructions** is the prompt (or says it runs a script). **Details**: When, Folder, Permissions (preset, rule
count, what a call no rule covers does, browser sites), Gate, Script, Budget, If it keeps failing, Tell me when,
Model, Made. A held task or one never confirmed has a banner with `namzu schedule confirm <name>` to copy. In a
narrow window Details move above the sections.

**Open session** opens the run's conversation when the task's folder is a project in this window; otherwise it
shows `cd <folder> && namzu resume <id>` to copy, because a conversation is kept with its folder.

## The actions

Each goes through the command line's own lifecycle functions ([Scheduled jobs, four actions](desktop.md#scheduled-jobs-four-actions)),
so the rules are the terminal's:

- The **switch** pauses an active task and resumes a paused one. It is off and says why for a task that is held,
  waiting for its first confirmation or finished: confirm it in the terminal, where the digest is shown.
- **Run now** asks a running scheduler to start the task. It is hidden for a held or unconfirmed task and off while
  a run goes or waits. Desktop normally handles the request. If neither scheduler is answering, a notice gives the terminal command.
- **Delete** asks first ("Delete “name”?"; its run history stays in Sessions). A task with a run going or waiting,
  or a result still being delivered, is left to `namzu schedule remove`, which spells out what `--force` discards.
- A refusal is a notice with one plain line, never a silent failure.

## Asking Namzu to schedule something

In a Desktop conversation the model has the same `schedule` tool as the terminal. Whatever it proposes is drawn as
a **card above the message box**, where an approval is, and nothing is saved until you press **Confirm**:

- The card lists what the task will do, all of it computed by the engine from the job it would save, never from the
  model's words: **Name**, **When** (with the first run), **Folder**, **Runs** (the model, or a fixed script, or a
  script that decides whether the model runs), the **Prompt**, **Script** and **Gate** exactly as they will run,
  **Permissions** (how many rules, what a call no rule covers does, where it runs, whether it reaches the network,
  the rules themselves under "Show the N rules"), **Budget** and **Expires**. Warnings (a time zone the model chose,
  a prompt that looks like an instruction to the scheduler, a folder outside the conversation) are in the warning
  colour. "Show everything Namzu will save" opens the whole confirmation text, with hidden or control characters
  shown as `\u{CODEPOINT}`, nothing cut.
- **Cancel** (Esc) saves nothing and takes the focus when the card opens, so a stray Enter cannot confirm. **Confirm**
  ignores a click that lands just after the card appeared. A change to an existing task (`update`) is the same card
  titled "Save the change to …", with a **What changes** block first (one `-` or `+` line per difference from the task as it stands, computed by the engine as the terminal's change screen does) and a "(changed)" mark on the rows it touches.
- The card is a question the engine asks the person, not a permission request: no permission mode (Auto included), no
  "allow for this conversation" given earlier, and no text from the model or a tool can answer it. Each proposal asks
  again; an earlier Confirm covers nothing. If the turn stops or the wait runs out, the card closes and nothing is saved.
- Deleting or resuming a task at the model's request is a plain two-choice question, not a card; pausing needs none.
- After Confirm the card is replaced by a line, **Scheduled task "name"** with **Open in Scheduled**, which opens the
  task's page. The task is saved by the same code as in the terminal and records `tool-confirmed` as who confirmed it.

Only a conversation that can show the card has the tool: Desktop and the terminal. Desktop names the capability `namzu/schedule-card` at `initialize`; an app that does not (an older Desktop with a newer engine) never gets a model with the tool, because it would show the question as two buttons with none of the job on it. `namzu exec` and `-p`, `drain`, a
scheduled run, another ACP client and a Pal's conversation do not (`HOSTS.*.mountsScheduleTool` in
`config/session-options.ts`). The session loops, timers and wake-up of the terminal are not mounted in Desktop. Like
the terminal, the tool is listed by name and loaded on request (`search_tools`).

## For now, the terminal

Making a task by hand and editing one inside the app comes in a later version, with a form that shows the whole task
and asks you to confirm it again. Until then **Set up manually**, a template and **Edit** (and **Edit instructions**)
open a dialog that says so and shows the command to copy: `namzu schedule add <name> --prompt … --when … --permissions
read-only` (a template fills in its own prompt and cron), or `namzu schedule edit <name> --prompt …`. **Create with
Namzu** starts a conversation, and the model's proposal comes back as the card above.

## Where it is

`renderer/schedule-page.tsx` and `schedule-page.css` draw the page; `schedule-model.ts` holds every rule that is a
plain function (chips, lines, order, which controls a task gets, templates, the detail rows); `schedule-store.ts`
keeps the one snapshot the button and the page share. The card is `renderer/composer-schedule-review.tsx` (its words in `schedule-review-card-model.ts`), the line after Confirm is `schedule-created-card.tsx`; the engine side is `commands/desktop-host-schedule-tool.ts`, `schedule/review-card.ts` and the relay's `scheduleReview` in `commands/acp-desktop-question.ts`, over the terminal's own `createScheduleToolHost`. The pictures in `e2e/scheduled-view.test.mjs` and `e2e/scheduled-tool.test.mjs` come from a home
that `e2e/scheduled-seed.ts` fills through the command line's own job builders.
