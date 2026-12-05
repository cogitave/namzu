---
type: Reference
title: namzu agents and workspaces (preview)
description: The agents screen, opened with the left arrow on an empty message box or by `namzu agents` (`namzu workspaces` opens the same screen): every workspace with its sessions, and under each session the workflows, agents, teammates and background shell tasks it runs, with what each is doing, whether it needs you and how long ago it changed; its header, rows, keys, filter box, shortcuts grid, mouse, the detail line and approval wait a session publishes, and the `tui.workspacesScreen` setting; and the tiled panes it keeps as a second mode (`ctrl+b p`): a sidebar of workspaces and sessions beside a tiling of live Namzu panes in tabs, their keys, mouse, accounts, remembered layout, overlays, colours, the prefix setting, copying text, what happens when a session stops, and what is not done yet.
resource: packages/cli/src/commands/workspaces.ts
tags: [cli, agents, workspaces, terminal, preview]
status: draft
generated:
  by: claude/sonnet-5.5
  at: 2026-10-31
---

# namzu agents and workspaces (preview)

## The agents screen

`namzu agents` (and `namzu workspaces`, the same screen) opens one list of everything that is running: **workspaces** (project folders), the **sessions** in each, and under a session the **agents** it is running: workflows with their agents, plain sub-agents, teammates and background shell tasks. The left arrow on an empty message box opens it from a plain `namzu` as well, with your conversation in the list. Each session is a whole Namzu in its own terminal, started by this host, so the sessions end when you exit (see [What it does not do yet](#what-it-does-not-do-yet)).

From the top:

- A three-row header: the wordmark, `Namzu vX`, `New sessions in <workspace>: <folder>`, and a status line (`1 needs you · 1 working · 1 finished · 1 failed`, or `nothing running`) with `3 workspaces · 5 agents` at the right.
- When you came from a conversation, a dim line: "Your conversation is in the list · enter opens it · esc returns to it · ctrl+c twice exits all".
- One block per workspace: its name in bold, its folder and its branch (`main ↑2 ↓1`) in dim, and `2 sessions · 5 agents` at the right. Workspaces are ordered by urgency; sessions inside one by what wants you first (needs you, working, finished, idle, failed).
- A session row: a fold mark when it has agents (`▾` open, `▸` folded), a state mark, its name, one line of detail and how long ago it changed (`40s`, `4m`, `2h`). A session that needs you or is working starts open; the others start folded and say `2 agents · …`.
- Agent rows under it with `├─ └─ │`, a state mark, a name, a dim kind word (`workflow`, `agent`, `teammate`, `task`), what it is doing and its age. A row shows the worst state of what is under it: a failed agent turns its workflow and its session red-marked, a question or an approval turns them yellow-marked.
- The marks: `◆` needs you, `✻ ✽ ✢` working (a spinner), `✓` finished and not looked at, `∙` idle, `✗` failed, `⏹` stopped. Below 100 columns the kind word, the folder and the long hints are dropped.
- At the bottom, a rule, the box (`describe a task for a new session in <workspace>`), a rule and a hint row that names the keys of the focused row.

| Key | What it does |
| --- | --- |
| `↑` `↓`, `ctrl+p` `ctrl+n` | Move over workspaces, sessions and agents; past the last row comes the box, then the first row again (up from the first goes to the box). |
| `enter` | On a session, or an agent under it, open that session full screen. On a workspace, fold or unfold its sessions. In the box, start a session (below). |
| `→` | Open the session of the focused row. |
| `←` | On an agent, go to its parent (the workflow, else the session). |
| `ctrl+e` | Fold or unfold the agents under the focused session; on a workspace, all of its sessions. |
| `space` | On a session or an agent, open the reply panel (below). Not on a background task, which takes no reply. In the box it is a space. |
| `ctrl+x` | On an agent, workflow, teammate or background task, stop it. On a session, ask first and then stop its current turn (below). |
| `ctrl+t` | Pin the focused session (or the session an agent row hangs under) to the top, in a **Pinned** group; again unpins it. |
| `ctrl+s` | Switch the grouping between workspaces and state bands (**Needs input**, **Working**, **Completed**). |
| `ctrl+f` | With text in the box, move focus to the next row that holds it (sessions, agents and workspaces), wrapping round; with the box empty, go to the box. |
| any character | Goes to the box and filters the rows live: a workspace keeps every session when its name or folder matches, a session stays when it, or an agent under it, matches. No match says `No sessions match "…"`. `ctrl+u` empties the box, `backspace` edits it. |
| `enter` in the box | Starts a new session in the workspace of the focused row (the workspace the cursor last stood on) and gives it what you typed as its first message. It runs in the list: you stay here, and the new row takes focus. |
| `?` | On an empty box, swaps the hint row for a grid of the keys that work here; `?` or `esc` closes it. |
| `esc` | Closes the grid; with text in the box, the first press says so and the second clears it; otherwise returns to the session you came from (or the panes, when you came from there). |
| `ctrl+c` | Twice: asks to end every session (it asks first when one is mid-turn), then leaves. |
| `ctrl+b p` / `ctrl+b a` | Show the tiled panes (below) / come back to this list. `ctrl+b q` asks to quit. |

The mouse: a click on a row focuses it, the wheel scrolls the list.

### Replying and answering

`space` on a session or an agent opens a rounded panel in place of the box, under the list: the row's name and state, what it says (the question it is waiting on or its last words; for a session that is not asking, the last two lines of its screen with secret-shaped text replaced by `…`), the numbered answers when the session is asking one, and a `❯ reply` line. The footer reads `enter send · space close · ctrl+x stop`.

- A paste while the panel is open is one block: line breaks become spaces, control bytes (an Esc among them) are dropped, and it lands in the reply line, never as Enter or Esc and never in the box; with no panel it lands in the box. The screen turns bracketed paste on for this.
- Numbered answers are read only from the live prompt card, the last numbered run with nothing but the terminal's own furniture (rules, the prompt line, a key hint) under it; a numbered list in the transcript above an approval card offers none. A digit is sent only while the session still waits on a question.
- `space` on an agent that has already ended does not open the panel and says so. The `?` grid lists it as `space, 1-9` (to answer).
- A digit `1`-`9` on an empty reply line answers a numbered question: the host presses that number in the session. The numbers are read off the session's own screen, so the session is given the whole terminal's size while the panel is open (the tiled view fits it again when shown).
- `enter` sends what you typed to that session's message box as if you had typed it, then presses Enter. For an agent or a teammate it is addressed to that agent (the session runs `/tell <id> <message>`, which queues the message for it or starts a follow-up, as the cockpit does); for a workflow or anything else it goes to the session with the row named (`About workflow "audit": …`).
- `→` on an empty line opens the session; `space` on an empty line and `esc` close the panel.
- A session that is waiting on an answer or an approval takes only a number from here: a typed line could answer an approval by accident (`y`, `a`), so a reply, and a stop of one of its agents, say so and send nothing. Open the session to type to it. A session that was never started says so.
- What you send is typed into the session's message box, so a draft already in it goes with it.

### Stopping

`ctrl+x` goes through the session's own stop paths; the host never ends a process.

- On an agent, workflow, teammate or background task, at once: the host types `/stop <id>` into the session (the same stops the rail and the Background dialog use: a sub-agent, a workflow run, every agent of a labelled group, a teammate, a shell job). The row reads `⏹ stopped` when the session reports it. An ended row says it already ended.
- On a session, it asks first (`Stop what <name> is doing now? ctrl+x again to stop it · esc to keep it`; for a session waiting on a question, `Dismiss the question and stop <name>? ...`), and a second `ctrl+x` presses Esc in that session, its own interrupt key. The row shows `⏹ Stopped` until the session works again; its agents keep running and keep the mark of what they are doing. A session with no turn running says so.
- `/stop` and `/tell` are typed by the screen and are left out of the command menu and `/help`; the model cannot run them.

### Pinning, grouping and finding

Pinned sessions lead the list in a **Pinned** group, whichever grouping is on, and are saved with the layout (`pinned` on the saved session). `ctrl+s` regroups: by workspace (the default), or by state in the order **Needs input**, **Working**, **Completed**, each row then leading its detail with its workspace (`site · Needs you · …`); empty bands are left out, and a new session still goes to the workspace of the row you stood on. The choice is saved with the layout (`agents.grouping` in `workspaces.json`, written only when it is `state`) and comes back on the next run of this host.

### From a session

Typed in a session of this host (or in a plain terminal after its first left arrow), `/tasks`, `/workflows` and bare `/team` open this screen with focus on the first running row of that kind (a task, a workflow, a teammate; the session's own row when it has none), instead of the Background dialog, the workflow list and the team text. Its rows arrive a second after the screen opens, so focus lands when they do. Outside a host (a plain terminal that has not opened it, `tui.workspacesScreen: "sidebar"`) they keep their own views, and `/team stop <name>` and `/team tasks` always do.

A session opened full screen takes the whole terminal; its `←` on an empty message box (under the usual rules) comes back to the list with that session focused, and Esc then returns to it.

### What a row says about a session

A session writes one line about itself into its live record (`detail`, at most 160 characters after it is made one safe line, never the prompt): the question it is waiting on (`ask_user_question`), else the last line of its latest reply, with anything shaped like a secret (key=value pairs, Bearer and `sk-` strings, long tokens, credentials in an address) replaced by `…`; the reply line is still the model's own words, so keep secrets out of replies. The row shows it after the state word: `Needs you · Run migration 0042 on staging?`. A plain sub-agent whose tool call is waiting on you reads `needs approval · edit db/schema.sql` on its own row (the target is a file or path, the program name of a command, or an address without its query; never the command's text), and the yellow mark bubbles up to its session. A teammate's wait reads the same way.

### Which screen opens

`tui.workspacesScreen` (Settings > Terminal, **Agents screen**; your own config files only) is `agents` by default. `sidebar` keeps the earlier screen, a sidebar beside tiled panes, behind the left arrow and `namzu agents`/`namzu workspaces`; it is on its way out and is removed in the next major release. With it set, `ctrl+b a` does nothing and the arm notice reads "Press ← again to open workspaces".

## The panes

The panes are the agents screen's second mode, reached with `ctrl+b p` (and still the whole screen with `tui.workspacesScreen: "sidebar"`). The rest of this page describes them.

The panes screen is one terminal with a sidebar on the left and the selected workspace on the right.
The sidebar has two sections split by a rule. On top are your **workspaces**, which are project folders: a row is the most urgent state dot and the folder's name in bold, and, when there is something to say, a second line under it with the git branch and `↑` commits ahead and `↓` behind its upstream (a note such as "needs approval" takes the branch's place while something waits for you). A row with nothing to say under its name, such as a folder outside git, is a single line, so the list stays as short as it can; the lists and the click targets follow each row's height. The shown workspace has a faint background tint; in workspace navigation the cursor row has a stronger one. The last row of the section holds **new** (a workspace in the focused pane's folder, started at once) and **menu**. Below the rule is **agents**: every session of every workspace, two lines each: the dot and its workspace's name with its tab when the workspace has several (`site · tab 2`), then the session's name and its account (`login fix · work`). The name is what the session's terminal calls its conversation (the one you gave it with `/rename`, else the one the small model wrote) and the session's own label, `session 3`, until it has one. When the line is too narrow the name gives way and the account stays. While two sessions are exchanging a message, for four seconds after it, each one's second line says so in the accent colour, `→ login fix` on the sender and `← login fix` on the receiver (the other one's name, or its short reference when it is a terminal outside the host), the dot is bold and beats between its colour and the text colour, and a warning keeps the line over it. The host reads this from the `trail` each terminal writes in its live record, which holds who and when and never what was said. With reduced motion or no colour the dot does not beat; the words stay. Click an agent to focus that pane, switching workspace and tab. The header's right-hand word, `grouped` or `priority`, is a toggle: grouped follows the workspaces, priority puts blocked first, then finished, working and idle, newest change first. The branch is read in the background (never before the first frame), again every few seconds and when a workspace is shown, and a folder outside git shows no branch and takes one line.
A workspace has one or more **tabs**, shown in a two-row bar across the top of the pane area with a "+" to add one (see [The tab bar](#the-tab-bar)), and each tab is a tiling of **panes**. Every pane is a whole Namzu running in its own terminal, so a pane that stops does not take the others down. There are no plain shell panes.
This is a preview. A plain `namzu` opens exactly as before, one conversation full screen with nothing else visible; the screen below is one key away (see the next section).

"Workspace" names three different things in Namzu. Here it is a project folder in this screen's sidebar. In the sandbox settings (`sandbox.workspace`) it is the filesystem mode a session's tools see, shown in `/status` as **Files**. For a session it is the directory it works in, which the SDK calls the session workspace. They share a word, not a setting.

Options after `workspaces` go to the first session, so `namzu workspaces --model <name>` starts it on that model.
Sessions you add later (a new tab, a split) start with the default options; a new tab can start on an account you pick (see below), and a split starts on the account of the pane you split.
Every session starts in its workspace's folder and inherits the environment the command started with.

## Opening it from a conversation

In a `namzu` at a terminal (the default full screen view included), press `←` on an empty message box to open the agents screen above (with `tui.workspacesScreen: "sidebar"`, this one). From the agents screen `ctrl+b p` shows this one, and `ctrl+b a` goes back. The sidebar is on the left; on the right is the current tab of the selected workspace, live, with the conversation you were in as one of its panes (it becomes a tab of its folder's workspace, or the pane that already carries its conversation id in `workspaces.json`; it is never started a second time). Nothing else is started until you move to it.

- `↑` and `↓` move through the sessions in the order the agents list shows them, and the workspace, tab and panes on the right follow. A session you land on starts the moment you land on it.
- `→` opens the selected session full screen. For the conversation you came from that is its own screen again: the full screen view when you started in it (it takes the alternate screen and the pointer back and redraws), or the plain screen with the whole conversation printed in your terminal's own scrollback exactly once. For any other session the host draws it alone on the whole terminal, sidebar hidden.
- `enter` types into the selected pane while the split stays; `←` on that pane's empty message box brings the keys back to the sidebar (`ctrl+b` then `w` does too), and `←` on the empty message box of a session shown full screen goes back to this screen.
- `ctrl+c` with the sidebar focused asks to quit every session. `/exit` in the conversation you came from, or its double `ctrl+c`, ends the process and hangs up the others; workspaces and conversation ids are saved as for any quit.
- `ctrl+b` is the prefix everywhere on this screen, the sidebar included: press it, then one key (`q` asks to quit, `b` hides the sidebar).
- Ending the conversation you started from (`/exit`, or `ctrl+c` twice) while another session is mid-turn brings this screen up with the quit question; answering no keeps everything running. A session shown full screen that ends puts you back on this screen.

`←` only counts on an empty message box with nothing attached and no `shift`, `ctrl` or `alt` held. If you have just emptied the box by editing (within 2 seconds), the first `←` only shows "Press ← again to open agents" ("open workspaces" with the sidebar screen) and a second one within 3 seconds opens it. Presses closer than 150 ms are key repeat and are ignored, and so are presses within a second after one that opened or armed. While a reply is running, and for 2 seconds after a message was sent (an arrow typed ahead of the reply), the first `←` only arms too, so the conversation is never left under a turn that is starting; a second one within 3 seconds opens the screen.

The screen opens in the full screen view too (`tui.fullscreen`, on by default). Until this was fixed, a session in it had no workspaces screen at all, so `←` fell through to the workflow cockpit. While the screen is up the full screen view's pointer handling steps aside, so the screen gets the wheel, clicks and drags itself, and when you return to the conversation the alternate screen and the pointer are switched back on before it redraws.

Where this screen cannot be opened (Windows, a terminal that is not interactive, a session started by the workspaces host, or no pseudo-terminal component), `←` never opens the workflow cockpit. While a reply is running, the first `←` on an empty message box says "Press ← again to open agents" and a second one within 3 seconds moves the keys into the task rows under the status line (the same as `↓`; nothing opens when there are none). With nothing running it does nothing. `tui.leftArrowOpensAgents: false` (Settings > Terminal, **Left arrow opens agents**; your own config files only) takes the agents gesture off the key. If the screen was asked for and could not open (no pseudo-terminal component), the footer says "Workspaces cannot open in this terminal". The workflow view is reached with `↓` into the task rows and Enter on a workflow row, or Enter on an agent row in `/tasks`, and the footer no longer offers `← N agents`.

`namzu agents` and `namzu workspaces` open the agents screen directly (or this screen with the sidebar setting), with every session a separate process.

A session started by the host is itself a `namzu`, but it does not open a workspaces screen of its own: its `←` (under the same rules) writes a private terminal message the host reads and removes from the session's output, and the host goes back one level (from full screen to this screen, from a pane to the sidebar).

## The dots

| Dot | Meaning |
| --- | --- |
| `◆` red | A session needs your approval before it can go on. |
| `✓` teal | A session finished a turn while you were looking at another one, and you have not looked since. |
| `●` yellow | A session is working. |
| `○` hollow | A session is idle. |
| `·` grey | A session is starting, has not been opened yet, or has ended. |

The shapes differ as well as the colours, so a state reads in 16 colours, with no colour at all and to a colour-blind eye.

A workspace shows the most urgent of its sessions' dots, in the order above. Under a row, plain words say the same ("needs approval", "finished", "working"), and a session on a non-default account shows that account's label on its row.
Showing a tab, or focusing a pane in it, clears the blue mark of the panes on screen: a pane finished in a split beside the focused one counts as seen, one in another tab does not.

The dots come from what each session reports about itself, not from reading its screen: every session publishes a live record and answers a ping, and the host reads the records as they change and asks each session directly every few seconds, so a change that was never written is still caught. A turn that begins and ends between two reads can still be missed when the file watcher is unavailable; the host then re-reads once a second.

## What a session lists about its agents

A session started by the host also lists its own agents in the live record it already writes (`agents`), so the host can show them under the session. The list holds workflows (each with its agents as children), agents, teammates and background shell tasks, never monitors. A row is an id, the id of its parent, a kind, a state (`needs-you`, `working`, `finished`, `idle`, `failed`, `stopped`), a name of at most 80 characters, one line of detail of at most 160, and the time it started or last changed: no prompt, transcript or command output. The list holds at most 40 rows (ended rows go first when there are more), an ended row leaves 30 seconds after it ended, and it is written at most once a second and only when it changed; a session writes it inside a workspaces host, or in a plain terminal after the first left arrow; before that it does not, and a record without it reads as no agents. A reader keeps only a record that is a regular file of its own user and under 256 KiB, and a list that does not fit these bounds (a name over 80 characters, more than 40 rows, a negative time) drops only the list, and a `detail` over 160 characters or not a string drops only the line: the session stays. The host keeps what it reads with the session and clears it when the session exits or its record is gone, so a session that ended never shows its last agents. The agents screen's model counts every row it was given, hangs the members of a cycle under the session, and reads a stopped session as stopped whatever its list said. The first write after a change is made from a timer, never inside the call that asked for it. The agents screen draws it. The record also carries `detail`, one line about the session itself (see [What a row says about a session](#what-a-row-says-about-a-session)), and a plain sub-agent whose call waits on the person is listed as `needs-you` with `needs approval · <tool> <target>`.

## Panes and tabs

With more than one pane in a tab every pane has its own rounded border (`╭╮╰╯`): the focused pane's is in the theme's focus colour and the rest are dim, and one empty cell separates neighbours, so two border lines are never drawn side by side. A lone pane has no border. The gap and the edges on either side of it are the handle for dragging a border. Each session's terminal is sized to the inside of its pane, so it redraws when you split, close, resize or zoom, and when the terminal or the sidebar changes size.

A split halves the focused pane and the new pane, a new session in the workspace's folder, takes focus. A border can be moved between 10 and 90 percent of its split, and no pane gets less than 12 columns or 5 rows (border included); a split that would go below that is refused with a note on the tab bar's rule. **Zoom** gives the focused pane the whole area, keeps its border and puts a `Z` after the tab's number; moving focus while zoomed moves the zoom with it, and splitting brings the layout back.

Closing a pane lets its neighbour take the room and focus, without asking. The last pane of a tab closes the tab. The last pane of a workspace's only tab asks to close the workspace; a workspace always keeps one tab.

While the prefix, resize or navigate mode is active a bar at the bottom of the pane area names the mode (`PREFIX`, `RESIZE`, `NAVIGATE`) and the keys it takes. It is drawn over the last row and never changes the panes' size.

## Keys

Everything you type goes to the focused pane except the prefix, `ctrl+b` by default. The prefix starts a command: press it, then one key, and the keyboard returns to the pane.

| Key after `ctrl+b` | What it does |
| --- | --- |
| `ctrl+b` | Send one `ctrl+b` to the pane. The composer uses it to move the cursor left. |
| `esc` | Cancel. |
| `v`, `-` | Split side by side, or top over bottom. |
| `h` `j` `k` `l` | Focus the pane to the left, below, above or right. |
| `H` `J` `K` `L` | Swap the pane with its neighbour in that direction. |
| `tab`, `shift+tab` | Focus the next or previous pane. |
| `x` | Close the pane. |
| `z` | Zoom the pane, or bring the layout back. |
| `r` | Resize mode: `h`/`l` (or the arrows) move the nearest vertical border left or right, `j`/`k` the nearest horizontal one down or up, whichever side of the border the focused pane is on; with no such border on the pane's own edge in that direction, the one on its opposite edge moves. `esc` or `enter` ends it. Each key moves the border by 5 percent of its split. |
| `c`, `T`, `X` | New tab, rename the tab (an empty name goes back to its number), close the tab. The last tab of a workspace cannot be closed. |
| `n`, `p`, `1` to `9` | Next or previous tab, or tab by number. |
| `N`, `W`, `D` | New workspace (a modal asks for the folder, filled in with the focused pane's), rename the workspace (a modal with the name filled in), close the workspace with all its panes (a modal asks first). Closing the last session quits. |
| `O` | Open another folder as a workspace: a modal asks for the folder's path, and an existing workspace for that folder is shown instead of a second one. |
| `P` | Rename the pane (its row in the sidebar). |
| `w` | Sidebar navigation: `up`/`down` (or `j`/`k`) move through the sessions in the sidebar's order and the workspace and tab shown follow (a session is started only on the screen opened from a conversation), `right` (or `l`) opens the session full screen, `tab` moves between the panes of the tab, `enter` types into the selected pane, `esc` leaves, `ctrl+c` asks to quit. |
| `b` | Collapse the sidebar to a thin rail of index-and-dot rows, or expand it. |
| `g` | Go to: an overlay with a filterable tree of every workspace, tab and pane. |
| `s` | The menu overlay (the same as the sidebar's "menu"). |
| `q` | Quit. It asks first while a session is running. Panes do not outlive the host, so there is nothing to detach from; a multiplexer's detach key has no counterpart. |
| `?` | The keybinds overlay. |

While the prefix, workspace navigation or resize mode is active, a bar at the right end of the tab bar's second row (its rule) shows a chip (`PREFIX`, `NAVIGATE`, `RESIZE`) followed by the keys that work, keys in bold in the accent colour; hints that do not fit are left out, the chip is not. It never covers a pane, so a session's last row stays readable while a mode is on. A note such as "There is not enough room to split this pane." goes in the same place. A session shown full screen has no tab bar, so the bar takes the screen's last row there. Nothing is drawn when no mode is on, and the sidebar carries no key list.

The keybinds overlay is printed from the same list the host runs, so it always matches the keys above. Both it and the table are the whole map: no other key does anything after the prefix.

A new tab (`c`) first asks which account to start on when you have added accounts (see below), then asks for the tab's name; an empty name keeps its number. A split does not ask.

Pasted text is never read as the prefix.

## Accounts

Each session row shows the label of the account its conversation runs on, when that is not the provider's usual sign-in. The label follows `/auth` inside the session: switch account there and the row changes within a moment.

When a session's account has used up its allowance, the row gets a yellow note under it, "limited until 3:40 pm" when the provider said when it returns and "may be limited" when it did not. Open the session and press `enter` to **continue with another account**, as in a plain session ([Accounts in the terminal](accounts.md)); the note goes when the session is on an account that works.

With at least one account added, `c` asks which account the new tab's session starts on, in a centred modal. The list is the usual sign-in first, then your accounts; it opens on the account this workspace last used, so `c` then `enter` repeats it. `j`/`k` or a click choose, `enter` starts, `esc` or a click outside cancels. With no accounts added, `c` starts at once.

A session started on an account runs on that account's provider and model, so a provider or model you set for the host through `NAMZU_PROVIDER` or `NAMZU_MODEL` does not apply to it. A session on a Codex account also gets that account's own `CODEX_HOME`, so the tools it runs sign in as that account. Accounts are added and removed inside a session with `/auth`, never in the host; the menu's "accounts" lists them and "add account" opens a session in a new tab where you type `/auth`.

## Remembering your layout

Your workspaces, their tabs and pane trees (split directions, ratios, zoom, tab names, which pane has focus, and each pane's name, conversation, account and whether it is pinned on the agents screen), which workspace was shown, the sidebar's choices (collapsed, width, section split, agents order; an optional `sidebar` object, written only when something differs from the default) and the agents screen's grouping (an optional `agents` object, written only when it is `state`) are kept in `workspaces.json` under the Namzu home, readable only by you. The file's `version` is 3. An install from before the rename kept this in `spaces.json`: when `workspaces.json` does not exist yet, that file is read (a version 2 file as it is, a version 1 file from an earlier preview as one tab per session, in the same order, with the session that had focus as the shown tab) and written out as `workspaces.json`. `spaces.json` is never modified or removed, so a build from before the rename keeps working against it; from then on only `workspaces.json` is read. Start `namzu workspaces` again and they come back:

- Every saved session is listed, and none is started until its tab is shown. The tab you were on opens at once, all its panes together.
- A session that had a conversation opens it again with the account it was on. One that never got a reply starts fresh.
- Run it in a folder that is not a workspace yet, or give it options (`namzu workspaces --model <name>`), and a new first session starts there instead, beside the restored ones.
- Closing a pane removes it from the layout. Its conversation stays, and `namzu resume` finds it.
- A conversation that is already open in another terminal is not opened a second time. The session says "open in another terminal" and starts when you press `enter` after closing it there. A plain `namzu` that is idle between turns does not announce its conversation, so only a terminal in the middle of a turn, or one started by a workspaces host, is noticed.

## No pseudo-terminal

`namzu doctor` has a row, "terminal.pty", that says whether a pseudo-terminal can be opened on this machine. When it cannot, it says why and how to get one, and `namzu workspaces` starts a single plain session with the same pointer.

## Overlays

Questions and names appear in a modal centred on the screen: a box with a border, the rest of the screen dimmed, and buttons. Naming something (new workspace, open folder, rename workspace, rename tab, rename pane, the name a new tab asks for) shows a text field with the current name filled in and the buttons `↲ save` (or `↲ open`), `^c clear` and `esc cancel` (on a terminal too narrow for all three, `^c clear` is left out; the key still works); `enter`, `ctrl+c` and `esc` do the same, and a click on a button does too. Closing a workspace or quitting asks in a red-bordered modal with `↲ confirm` and `esc cancel`; `enter` or `y` confirms and any other key keeps things as they were. Closing a pane never asks. Starting a session on an account, go to, keybinds and accounts use the same kind of modal with a list.

Every overlay closes with `esc` and with a click outside it, and while one is open a click goes to it or closes it, never to what is behind. The context menu and the menu popup are small boxes that do not dim the screen.

- **Go to** (`g`): a tree of every workspace with its tabs and each tab's panes, with state dots. Typing filters it (any part of a name, ignoring case; a matching workspace or tab keeps everything under it), `up`/`down` or `tab`/`shift+tab` move, `ctrl+c` clears the filter, and `enter` or a click focuses the row, starting what has not started.
- **Keybinds** (`?`): the key map, scrolled with `up`/`down` or `j`/`k` when the screen is short.
- **Menu** (sidebar "menu", or `s`): accounts (the accounts you have added), add account, sidebar (collapse or expand), keybinds and quit. It does not reimplement settings, which stay where they were.
- **Context menu** (right-click): on a workspace, Rename, New tab and Close; on a tab, Rename and Close (the only tab of a workspace asks to close the workspace); on a pane or an agent row, Rename, Split right, Split down, Zoom and Close. The right-clicked item is shown first, then the choice applies to it.

## Mouse

Click a pane to focus it, a tab to open it, or the "+" to add a tab. Drag a border between two panes to resize them. Click a workspace or an agent in the sidebar to open it, and drag a workspace up or down to reorder the list (a line shows where it would land, dropping below the last workspace puts it last, and the order is remembered); right-click a workspace, tab or pane for its context menu; click "new" to add a workspace in the focused pane's folder at once, "menu" for its popup, the grouped/priority word to switch the order, and `«` (`»` on the rail) at its foot to collapse or expand it. Drag the line between the sidebar and the panes to resize it (18 to 36 columns, 26 by default; a double click puts it back), and drag the rule between its two sections to change their shares. Scroll over the sidebar to move its lists, and over a pane to read its history (the pane under the pointer scrolls, whether or not it has focus); a line at the bottom of that pane says you are scrolled back, and typing or scrolling down returns you to the live screen.

## Selecting and copying text

While the workspaces screen is up the host asks the terminal to report the mouse, because the sidebar, the tabs and the borders between panes are clicked. A plain `namzu` conversation never does; its text is selected and copied by your terminal as usual.

Inside a pane you can select without any override:

- Drag across the text. The cells are highlighted, and when you let go they are copied. The selection follows the pane's own lines, so scrolling the pane's history with the wheel while you drag, or output arriving, does not move it. Clicking a pane keeps the place it was scrolled to, so text from its history can be selected.
- Double-click a word, or triple-click a line (a line the program wrapped is taken whole). Wide characters (Chinese, Japanese, Korean, full-width forms) count as one character: a selection never cuts one in half.
- Trailing blanks on each line are left out, wrapped lines are joined, and no colours or control characters reach the clipboard. A selection of more than 100,000 bytes is refused rather than cut short.
- The status line says what happened. When the machine's own clipboard tool took the text it says "Copied N characters to the clipboard." Otherwise terminals give no confirmation that a copy arrived, so it says "sent". If pasting gives nothing, your terminal does not take the request; hold `shift` (`option` in iTerm2, `fn` in Terminal.app) while selecting to use the terminal's own selection and copy.
- Copying tries the machine's clipboard tool first, unless you are logged in over SSH: `pbcopy` on macOS; PowerShell's `Set-Clipboard` on Windows and under WSL (found on `PATH`, else under the Windows drive; never `clip.exe`; the text goes in on standard input as UTF-8, so accents and CJK survive); `wl-copy`, `xclip` or `xsel` on Linux (when a Wayland or X display is set), writing the clipboard and the primary selection. A tool gets two seconds; one that does not answer in time ends the attempt without trying the others. Where each tool lives is looked up once per session. WSL is recognised from its variables or, when `sudo` or a multiplexer dropped them, from the kernel's version. It runs in the background, one at a time (a copy that comes while another runs waits, and a newer selection replaces an older selection still waiting; a program's own request is never replaced), so typing is never held up, and no tool starts for a selection you let go of first. `/copy` and `/export` name the same key to hold as a selection does (`shift`, `option` in iTerm2, `fn` in Terminal.app), and `/export` says so when a newer copy replaced its own.
- The terminal's clipboard request (OSC 52) is sent as well, except on Linux and WSL when the tool worked and the terminal is VTE-based (GNOME Terminal and its relatives; older releases print what they do not know). Inside tmux it is wrapped for passthrough, which needs `set -g allow-passthrough on` (or `set -g set-clipboard on`), and the text is also loaded into tmux's paste buffer (the status line then says to paste with prefix + `]`); with tmux's own `mouse on`, tmux takes the mouse first and only `shift`-drag reaches the terminal. Inside screen it is sent in screen's passthrough frames. The request is refused above 100,000 bytes; the machine's tool has no such limit.
- A program in a pane that asks for the clipboard (for example `/copy` in a Namzu session) now reaches your terminal too. Only writes are passed on, only from a session that is on screen (a hidden one gets a short note instead), at most four a second per pane (a request that comes too soon is held and sent when the pause is over, so the last one wins), and the base64 may leave its padding off; a program can never read your clipboard through it.

The sidebar, the tab bar and the borders are not selectable this way; use the terminal's override for them.

Settings, in your config's `tui` block:

```yaml
tui:
  mouse: full         # full (default), scroll (the wheel only) or off
  copyOnSelect: true  # false: ctrl+c copies the selection, esc or a second ctrl+c lets go of it
```

With `copyOnSelect: false` a drag only highlights; `ctrl+c` copies it. With nothing selected, `ctrl+c` still goes to the pane. In `scroll` mode the host reacts to the wheel only, and in `off` it asks for nothing: your terminal selects text itself and the screen is driven with the keys. The environment overrides the setting: `NAMZU_DISABLE_MOUSE=1` is `off` and `NAMZU_DISABLE_MOUSE_CLICKS=1` is `scroll`.

The mouse is switched off again on every way out that can be caught: quitting, an error, `SIGTERM`, `SIGHUP` and `SIGINT`. A process killed with `SIGKILL` cannot clean up, so every interactive `namzu` writes the "mouse off" request once before its first frame; if a shell prints stray `^[[<` characters when the mouse moves after a crash, starting `namzu` again, or `reset`, clears it.

## The tab bar

The bar over the panes is two rows and the panes start under it, on the same row as the sidebar's first entry; the sidebar's header is on the bar's first row.

- **Row one** holds the tabs. The active tab is a chip filled with the accent colour, in bold with text in the theme's ink colour; the others are plain muted text with no fill. Every chip is at least eight cells wide, with the label centred and one cell of padding on each side, and one cell separates chips. A `Z` follows the label of a zoomed tab, and `+` adds a tab.
- **Row two** is a thin rule. The span under the active tab is drawn heavy (`━`) in the accent colour, the rest is a thin line in the border colour. The mode bar and notices are drawn at its right end.
- **Too many tabs.** When the tabs do not all fit, a window of them stays in view with the active tab always in it. `‹` at the left edge and `›` before the `+` mark the sides that have tabs out of sight; click one to move to the previous or next tab. The `+` moves to the far end.
- **A tab wider than the room** is cut with `…` rather than dropped, so the active tab never disappears.

## Colours

The host takes every colour from the theme the rest of Namzu is drawn in (`tui.theme`, including `auto`), so dark, light, the colour-blind variants and the plain ANSI ones all restyle it, and a theme changed in a conversation shows from the next frame. There is no palette of its own:

| What | Theme colour |
| --- | --- |
| Active tab, picked rows, keys in the mode bar, the `PREFIX` chip | assistant accent |
| Focused pane border and modal borders | focus border |
| Other pane borders, the rule under the tabs | default border |
| Text on a filled chip | the theme's canvas colour |
| Quiet text (resting tabs, hints, labels) | muted text |
| Names | primary text (the shown workspace) and secondary text |
| Workspace dots | warning (working), muted (idle), error (needs approval), shells accent (finished) |
| Branch line | system accent; ahead is the ok status and behind the error status |
| `NAVIGATE` and `RESIZE` chips | trigger accent and hypermode accent |
| Notices | warning |

The bar and the modals are on the terminal's own background, not a colour of their own. The two tints behind the shown workspace and the cursor row are faint greys (dark themes) or pale greys (light themes); in the ANSI themes and at 16 colours both are bright black, and text that would match them is drawn in the main text colour. An `ansi256` colour of the theme is used as that palette entry, a named one as one of the 16, and anything else as true colour where the terminal shows it (`COLORTERM`, Windows Terminal and the terminals the conversation screen already recognises) and the nearest entry elsewhere. Under `NO_COLOR`, `FORCE_COLOR=0` or `TERM=dumb` nothing is coloured: the active tab, the picked row and the primary button are drawn reversed and bold, the cursor row in the sidebar is reversed, and the state glyphs and the heavy rule carry the rest.

A list longer than its section shows a thin scrollbar thumb in the section's last column (not on the rail, which has no room; there the rows are numbered by their last two digits past 99). A terminal too narrow for 40 session columns beside the sidebar shows the rail instead, and below that no sidebar.

## Changing the navigate key

```yaml
tui:
  workspacesPrefix: ctrl+a
```

The value is `ctrl+` and a letter, or `ctrl+space`. `ctrl+c`, `ctrl+d` and `ctrl+z` are refused because the session needs them, as are the keys that are Tab, Enter, Backspace and Escape. A refused value names `tui.workspacesPrefix` in the error.

`tui.spacesPrefix`, the name from before the rename, is deprecated: it is still read when `tui.workspacesPrefix` is absent, and is removed in the next major release. A session still accepts the older private environment variables the host sets (`NAMZU_SPACE_SLOT`, `NAMZU_SPACE_HOST_PID`) next to `NAMZU_WORKSPACE_SLOT` and `NAMZU_WORKSPACE_HOST_PID`. The command name `namzu spaces` is retired: it prints `namzu workspaces` and exits 64.

## When a session stops

Its pane keeps the last screen with a line at the bottom saying so, and its dot turns grey and its pane says "ended" or "stopped". The conversation is saved. The other sessions keep running, `ctrl+b` then `x` closes the pane, and `ctrl+b` then `q` leaves.

## When there is no terminal component

Workspaces needs a pseudo-terminal binding; `namzu doctor` checks it. The CLI ships the prebuilt `@lydell/node-pty` first and falls back to `node-pty`, so a Linux machine without a compiler normally has one. On macOS the CLI restores execute permissions on any installed fallback prebuild helpers when it loads the fallback. If neither loads, `namzu workspaces` prints one line saying why, points to `namzu doctor`, and runs a single plain session instead. It needs an interactive terminal and exits with an error otherwise.

## What it does not do yet

The agents screen does not yet remove a session or rename one (`ctrl+x` on a header or a stopped session, `ctrl+r`), jump by group (`alt+↑/↓`, `alt+1-9`) or collapse to a count a band that is empty; Enter on an agent opens its session, not that agent's transcript; `/peers` still prints its own text; and sessions are owned by this host, so they end when you exit. Everything below is about the panes.

Quitting ends every session; they come back when you start again but are not kept running in the background (there is no detach and reattach). A child session shown full screen is drawn by the host on the alternate screen, so its output is not in your terminal's scrollback (only the conversation you started from is). Quitting from the workspaces screen (sidebar `ctrl+c`, `ctrl+b` then `q`, `/exit` or a double `ctrl+c` typed in the conversation's pane, or a termination signal) leaves the alternate screen and prints the conversation's whole history once before the final frame, exactly as quitting a plain `namzu` does. Closing its pane is refused while other panes remain. There is no keyboard copy mode, no scrolling while a drag is held at a pane's edge, and no worktree grouping. A session moved to a Codex account with `/auth` keeps the `CODEX_HOME` it started with until it is opened again. There is no keyboard enhancement protocol inside a session (shifted Enter and similar keys arrive as the plain key). The terminal title and hyperlinks a session sets are not forwarded, and a session that asks for mouse reports does not receive them, right-clicks included: a right-click always opens the host's context menu. The keys for reloading the config, opening a notification target and editing the scrollback have no counterpart, and `s` opens the menu overlay rather than settings.
