---
type: Reference
title: Slash commands
description: Every builtin slash command the interactive session answers to, one line each, with the composer keys that are not commands — Esc Esc, Shift+Tab, `!`, `#`.
resource: packages/cli/src/tui/slashCommands.ts
tags: [cli, commands, composer]
status: stable
generated: { by: human:bahadirarda, at: 2026-09-02T00:00:00Z }
---

# Slash commands

A line starting with `/` is a command. Every skill you can invoke is also a command, `/<name> [arguments]`: its body is the prompt, and `$ARGUMENTS` in the body is replaced by what follows the name, and `$0`, `$1` by its words, exactly as in a command file; a body with no placeholder gets the text as a last `ARGUMENTS: ...` line ([Arguments](skills.md#arguments)). A skill that marks itself model-only (`invocation: model`) or hidden from you (`user-invocable: false`) has no command, and a command file of the same name wins over the skill. `/skills <name>` still activates a skill for the whole conversation. A skill or command file may declare `argument-hint` (for example `argument-hint: [issue-number]`); the composer shows it dimly after `/<name> ` until you type the first argument, and the command list shows it beside the description. Reports and menus do not call a model;
commands that start work, such as a goal, can start model calls. Builtins win
over command files of the same name in `.namzu/commands/`. `/help`, slash
completion and execution use the same command catalogue. Unavailable actions
explain why they cannot run and are checked again when selected.

A command that answers on the spot is shown as typed (`› /cost`) with its
answer hung under it (`⎿`), so a readout in the scrollback says which command
it answers. A command that composes a message for the model also shows what you typed;
only the model receives the rewritten sentence. The `/help` list shows each description up to its first
clause, so no line ends mid-sentence.

Commands that take a second word spell it as a word, never with a hyphen:
`/add dir`, `/release notes`, `/terminal setup`. The palette and completion show
that form, and the first word alone (`/terminal`) answers with the usage of its
second word. The old hyphenated spellings (`/add-dir`, `/release-notes`,
`/terminal-setup`) run nothing: typed, each shows one line naming the new
spelling.

## Searching commands and pickers

The slash palette and the `/help`, `/model`, `/skills` and `/resume` search boxes
use the same case and accent folding as [composer triggers](composer-triggers.md).
For example, `/SKİ` finds `/skills`, `HAİKU` matches `Haiku`, and `İKİNCİ`
matches `ikinci`. You can also submit `/SKİLLS` to open the skills screen.

When you run a slash command or ask `/help` about it, the exact spelling wins
before case and accent folding. Built-in spellings are reserved. A saved
command named `Review.md` runs as `/Review` in the terminal and in
`namzu exec "/Review"`, while `/review` names the built-in. If there is no
exact match, the terminal tries folded built-in names before folded saved
commands. The slash palette puts an exact match first.

## Completing arguments

Press Tab after a command and a space to fill in the first matching argument. Press Tab
again for the next match, or Shift+Tab to go back once the list is open (with no list open, Shift+Tab still cycles the permission mode). Type a prefix to narrow the list,
continue typing to complete another argument, or press Enter to run the draft.
Esc closes the list and keeps the current text.

Try `/mcp ` for subcommands, `/permissions ` for modes and rule actions,
or `/model ` for the current provider's selectable model IDs. Model suggestions
appear when the provider's list is ready. Named options work too. After
`/memory add --`, Tab completes `--type`. After `/memory add --type `, it
completes the type. If there is no match, Tab leaves the argument as typed.

| Command | What it does |
| --- | --- |
| `/help [command]` | Search commands and choose an action, or read one command's usage without running it. |
| `/setup` | Check optional Codex, Claude Code and OpenCode installations separately from credential availability. Confirm an npm installation, cancel it, recheck, or open provider connection. |
| `/config`, `/settings` | View and edit model, reasoning effort, permission mode and turn limits; inspect configuration sources. `/config triggers on\|off` switches [composer triggers](composer-triggers.md) in your user config; `/config triggers` lists what is in force. `/config theme [name]` picks the [theme](themes.md) (the same as `/theme`). `/config motion on\|off\|list` switches [reduced motion](themes.md). `/config recap on\|off\|list` switches the [away recap](terminal-design.md#focus-and-the-away-recap) in your user config (`tui.recap`). `/config tips on\|off\|list` shows or hides the [tip under the working row](terminal-design.md#tips-and-the-next-task-under-the-working-row). `/config showTurnDuration on\|off\|list` shows or hides the [turn's closing time line](terminal-design.md#delegated-work-in-the-conversation) in your user config (`tui.showTurnDuration`, default on). `/config <setting>` shows any setting [`namzu config`](config-command.md) lists, `/config <setting> <value>` changes it in your user config and `/config <setting> unset` puts the default back; a risky change asks y/N first. |
| `/feedback` | Rate the last answer; choose good/bad or add an optional note. |
| `/clear` | Clear the terminal and start a fresh conversation. [Hooks](../sdk/hooks.md#session-start-and-end) are told: `session_end` (reason `clear`) for the conversation left, then `session_start` (source `clear`) for the new one, and the left conversation's session-start context is dropped. |
| `/new` | Start a fresh conversation without clearing the terminal. Tells hooks the same as `/clear`. |
| `/archive` | Archive this conversation and exit after confirmation. |
| `/unarchive` | List this project's archived conversations, restore one and open it. Older archived conversations can be found with `namzu archive list --page <n>` and restored by id. |
| `/exit` | Exit namzu. |
| `/rewind`, `/undo`, `/checkpoint` | Open the rewind dialog (the same as Esc Esc on an empty message): pick an earlier prompt, then restore the files, the conversation, or both to the point before it, or summarize around it. See [File checkpoints](file-checkpoints.md#rewind). `/restore` is separate: it lists and restores file turns by number. |
| `/rename` | Rename this conversation; opens an editor when no name is supplied. /rename clear removes the saved name. |
| `/branch [name]` | Create a branch of the current conversation at this point: this screen continues in the copy (named `name` when given), and the original is unchanged and stays in `/resume`. |
| `/fork` | Continue in a copy, leaving the original unchanged. The same as `/branch` for now; the name is reserved for copying the conversation into a new background session and will change to that when background sessions exist. |
| `/worktree` | List or create [managed Git worktrees](worktrees.md), copy this settled conversation into a new checkout, or print how to open one. |
| `/memory` | Show stored memory (the index and, in its own section, what turns recorded) and curated memory; `/memory show` and `/memory list` also inspect it. `/memory add <text>` saves a typed project memory (`--type user\|feedback\|project\|reference` after `add` picks the type); put `--user` before `add` to append a user fact to the curated file. `/memory import-notes` copies the top-level bullets of the project's curated `MEMORY.md` into typed memory files, skipping any already stored, and never changes that file. |
| `/skills` | Opens the skills screen: Space moves the selected skill through on, name-only, user-only and off, `/` searches, `t` sorts by listing cost, and Esc saves the changes for this project in `.namzu/settings.local.json` ([The skills screen](skills.md#the-skills-screen)); `/skills <name>` (or `/<name>`) activates one for this conversation, `/skills list` shows every skill with its tier, what it shadows and why one cannot be used, `/skills new [what it should do]` starts the `skill-creator` interview, which ends on a screen where you choose **Save skill** (your user skills), **Save to project** or cancel for the drafted `SKILL.md`, and `/skills save [name]` does the same for what this conversation just did, generalised and without secrets or tool output. After a multi-step task the TUI proposes `/skills save` in one dim line; `/skills save off` stops that in your user config and `/skills save on` restores it ([Learning from a task](skills.md#learning-from-a-task)). The model is offered skills on its own and loads one with the `skill` tool; see [Skills](skills.md). |
| `/plugin` | Opens a screen with tabs Installed (tool servers, plugins, skills), Errors and Stats; Space turns a plugin on or off for the idle conversation and Enter opens a detail view where its state can be kept after restart. `/plugin list` lists plugins; `/plugin <name>` shows details. `/plugins` is the same command. See [Plugins](plugins.md#the-plugin-screen) for the screen, loading configuration and scope. |
| `/resume [session id or search words]` | Resume a past conversation in this project. With words, the list opens already narrowed to the conversations that contain every one (a session id, or the start of one of at least 8 characters or beginning `ses_`, included; quotes around the words are not needed); a full session id of a conversation in this folder opens that conversation at once, with no list. The position counter shows `0/0` when no conversations match. The list counts the messages you and the model wrote (tool traffic is not counted) and labels the preview "Last prompt:". `namzu resume` with no id opens the same list at launch. In the list, typing narrows it to the conversations whose name, first message or last message contain every word (the list and the search cover the 50 most recently active conversations of the folder, and of the other folders with `ctrl+a`; an older one is opened with `namzu resume <id>`); `ctrl+a` switches between this folder and every folder (a conversation from another folder is listed and found, but opens from its own folder, and a Pal sees only its own); `ctrl+r` renames the selected conversation in place (an empty name removes the name; in a narrow terminal the key line keeps `ctrl+r rename` before the folder switch); the preview shows the first lines of the opening message, the last prompt and the message count; a conversation that opened or changed a pull request shows it on its row (`acme/widgets#42`) and a search for `pr #42` finds it ([GitHub workflows and pull request links](github.md)). The conversation already open is not offered: when it is the only one here, `/resume` says so, and when the folder has none it says there are none yet. In a conversation whose last turn is paused or was interrupted, continue that turn under the same turn id, under the current permission mode (plan mode stays read-only). A scheduled run parked on a decision (`Scheduled: <job> · <time>`) shows the parked call on the permission screen: your answer applies to exactly that batch, and the rest of the work stays under the job’s rules. |
| `/abandon` | Close this conversation's paused or interrupted turn without resuming it, so the next prompt starts a new turn. The turn is recorded as failed with reason `abandoned`; nothing it already did is undone. |
| `/model` | Choose a model for the current provider, then its reasoning effort when supported. Other detected providers are named above the list; press `p` to switch providers. The picker states whether the model selection is saved for future launches. |
| `/login` | Sign in with a `Claude` or `Codex` subscription. |
| `/auth` | Choose the account this conversation uses (from its next reply), or add one: `/auth`, `/auth add`, `/auth <account>`. Separate from `/login`, which signs in the provider's usual account. See [Accounts](accounts.md). |
| `/logout` | Remove a Namzu-owned subscription credential: `/logout [claude|codex|gemini|<provider>|all]`. |
| `/cost` | Show tokens and cost for the latest reply, one fact per line, plus what the agents it started used and, under `This conversation`, the tokens and cost of every reply finished since the conversation was opened on this screen (a figure with unpriced tokens reads `at least` or `not known`, never as complete); `/cost details` adds pricing and scope information; `/cost days [n]` shows spend across conversations by local day and model for the last `n` days (30 by default), as [Spend by day and model](cost.md) describes. |
| `/tasks` (alias `/bashes`) | View and manage everything running in the background: the `Background` dialog lists this session's background commands (Shells), monitors (Monitors), running subagents (Local agents), the timers the model set that are still pending (Timers: the prompt and the time left, `↻` for a repeating one) and finished agents (Completed). Up/Down select, Enter opens the details or the agent's transcript, `x` stops a running one or cancels a timer (the model's timer list no longer shows it), Esc closes; `/tasks list` prints a text summary of the commands and pending timers. It replaces `/jobs`, which no longer exists. See [Background jobs in the CLI](background-jobs.md). |
| `/team [tasks\|stop <name>]` | With [teammates](teams.md#the-team-on-the-terminal) on: list the teammates with their state and task, list the team's tasks, or stop one. The model never runs it. |
| `/peers [list\|on\|off\|send <ref> <message>]` | Find and message independent live terminals on this computer, in any folder; control this terminal's participation. Peer text carries no operator authority. See [Messages between live terminals](peer-messaging.md). |
| `/release notes` | Show what changed in the version that is running: /release notes [version]. |
| `/hooks` | List every hook this conversation runs, where it came from, which tool names it receives and the names its `env` sets, then any hook a file declared that could not be loaded ([Hooks](../sdk/hooks.md#a-hooks-block-in-the-common-shape)), then the hook entries enabled plugins ship (the plugin, event, command and matcher, apart from the plugins' JavaScript hooks) and what their files declared that could not be loaded, the hooks skills and agent files attach, the names of the variables hooks set for shell commands and the files watched for `file_changed` ([Hooks](../sdk/hooks.md#files-and-folders-and-variables-for-later-commands)). From a shell, `namzu hooks [--cwd <path>] [--json]` answers the same question for a folder without starting a session, and for a folder nobody has trusted too ([Hooks](../sdk/hooks.md#what-runs-by-itself-here-one-answer-for-a-program)). |
| `/context` | Show where the context goes: a grid that stands for the window, a legend of categories (system prompt, system tools, MCP tools and instructions, custom agents, memory files, skills, messages, free space), lists of MCP tools, agents, memory files and skills with their sizes, and advice when something is large. `/context details` adds how older messages were summarised; `/context all` is accepted and shows the same. |
| `/review` | Choose a review target, or provide custom instructions: /review [instructions]. |
| `/mcp` | Show connection state, tool counts, failures and the servers still connecting. `/mcp tools` and `/mcp details` list tool names. When the list is empty, use `namzu mcp add -s local` to add a private server for this project or share one in `.mcp.json`. |
| `/diff` | Show uncommitted changes across the repository, even from a subfolder or before the first commit. Tracked changes are grouped by repository-relative filename with line counts and hunks, drawn with the edit renderer’s line-number gutter, changed-word highlights, and three lines of context. Untracked files are listed separately. Non-ASCII names display as written, and Git’s prefix and color settings do not affect the patch. |
| `/autocompact` | Show or change automatic compaction for this conversation: `/autocompact [on\|off\|auto\|<tokens>]`. |
| `/compact` | Summarise the older half of this conversation to free up context. `/compact <what to keep>` says what the summary must keep. |
| `/btw [question]` | Open a temporary side chat while the main work goes on. The [small model](small-model.md) uses an excerpt of recent prompts and replies and remembers follow-ups while the panel is open. It cannot read files or run commands. Page Up and Page Down scroll the side chat. Esc discards it. Side messages stay out of saved history. |
| `/plan [description]` | Switch this conversation to plan mode (the same as choosing it in `/permissions`). With a description, it is sent as your next message once the mode is on. In plan mode already, `/plan` says so. |
| `/recap` | Write a short recap of this conversation now (the [away recap](terminal-design.md#focus-and-the-away-recap) shown on its own after a few minutes away is switched with `/config recap on\|off`). |
| `/copy [n]` | Choose the whole latest answer, a code block, or a quote to copy; `/copy 2` offers the answer before the latest, `/copy 3` the one before that, and a number past the oldest answer says so. It goes through the machine's clipboard tool first and the terminal's clipboard request after, the same way a selection in the [workspaces screen](workspaces.md#selecting-and-copying-text) does. |
| `/raw` | Toggle copy-friendly plain transcript rendering: /raw [on\|off]. |
| `/export` | Export this verified conversation to the clipboard or a Markdown file. |
| `/status` | Show model, permissions, files and latest cost, with the folder written from `~` or its last folders. The card leaves out the conversation id and the tool count; `/status details` adds the full conversation id, expands rules and isolation; `/status config` shows setting sources; `/status tools` lists callable tools. |
| `/doctor` | Run the health checks (providers and sign-ins, sandbox, scheduler, browser, code index, folders and the rest) and show them in plain words: a row per check with a mark (a newer version shows as `✓ Updates: Namzu 9.9.9 is available` with the command to get it), and for each one that needs attention a short reason and what to try. The later lines of a long reason are behind `ctrl+o`. `namzu doctor` prints the full technical report, with `--json` and exit codes. |
| `/permissions` | Choose Ask before changes, Accept edits or Plan (read-only). More options contains Auto-approve tools, Preapproved tools only and View rules. |
| `/terminal setup` | Make Shift+Enter start a new line in the terminal Namzu runs in. VS Code, Cursor and Windsurf get a key binding (plus a faster scroll setting and GPU acceleration off), Zed and Alacritty get a key binding, and Terminal.app gets Option+Enter; every file it changes is copied to `<file>.<8 hex>.bak` first and the reply says what changed. Where it cannot write (a remote editor session, a file it cannot read) it prints the steps. iTerm2, WezTerm, Ghostty, Kitty, Warp and Windows Terminal need nothing and are told so. It runs only when you type it. See [Terminal setup](terminal-design.md#terminal-setup-and-the-fullscreen-fallback). |
| `/vim` | Switch the message box between the usual keys and vim keys: `/vim` flips it, `/vim on` and `/vim off` name the mode. It applies at once, is saved as `tui.editorMode` in your user config, and says the new mode in one line. The box starts in INSERT; Esc goes to NORMAL. See [Vim keys in the message box](composer-vim.md). |
| `/tui` | `/tui` says which screen Namzu is using; `/tui fullscreen` or `/tui default` saves `tui.fullscreen` in your user config and forgets any failed fullscreen starts, for the next start. |
| `/theme` | Change the colors: `/theme [name]`. Opens a picker with a live preview, or applies `auto`, `dark`, `light`, `dark-daltonized`, `light-daltonized`, `dark-ansi` or `light-ansi` directly. See [Themes](themes.md). |
| `/effort` | Choose reasoning effort for future replies: /effort [level\|default] [hypermode on\|off]. Hypermode is an option of the effort, for any level and this conversation only; see [Hypermode](#hypermode). |
| `/hypermode` | Turn hypermode on or off for this conversation: /hypermode [on\|off]; bare `/hypermode` turns it on and never off. An independent on/off, shown beside effort and never changing it: while on, the model is told to use the `workflow` tool for every substantial task. |
| `/fast` | Toggle fast inference for this conversation. Faster replies at a higher price, on the models that offer it: Anthropic (Opus 5.5, Fable 5.2, Mythos 5.2, and Opus 5 in preview; twice the standard rate), OpenAI on an API key (a listed set of models, twice the standard rate, 2.5 times on gpt-5.5), and OpenAI through a Codex subscription (the models whose account lists a fast tier; more of your plan allowance, with the figure where it is published). Any other model, and any custom or compatible `ANTHROPIC_BASE_URL` or `OPENAI_BASE_URL`, is refused with the reason, and turning it on says what it costs. Listed in the command menu only while the selected model offers it; typed on another model it answers with the reason, and `/help` always lists it. It turns fast mode on, off when it is on, and switches ultrafast to fast; `/fast on` and `/fast off` set it instead of toggling (saying so when it is already so). Off by default, never saved, shown as `fast` or `ultrafast` in the footer, and it never changes reasoning effort. A model change that cannot keep the tier turns it off and says so. See [Fast mode on OpenAI models](../sdk/fast-mode.md). |
| `/ultrafast` | Toggle the fastest inference tier for this conversation. The tier above fast mode, on the Codex subscription models whose account lists it; it uses much more of your plan allowance. Listed in the command menu only while the selected model offers it; typed on another model it answers with the reason, and `/help` always lists it. It turns ultrafast on, off when it is on, and switches fast to ultrafast; `/ultrafast on` and `/ultrafast off` set it instead of toggling. Never saved, no launch flag, shown as `ultrafast` in the footer. See [Fast mode on OpenAI models](../sdk/fast-mode.md). |
| `/orchestrate` | Deprecated alias of `/hypermode`, from before the mode was renamed. It prints a line saying so, then does what `/hypermode` does. It will be removed in a later major version. |
| `/init` | Write an AGENTS.md describing this project to future agents. |
| `/goal` | Open this conversation’s goal menu. `/goal status` reads progress, with the automatic turns, tokens and cost so far; `/goal set` opens the objective editor. |
| `/schedule` | List [scheduled jobs](scheduled-tasks.md) and what needs you: a run waiting for approval, a job waiting for confirmation or on hold. `/schedule confirm|pause|resume|run|remove <job>` acts on one; `/schedule add <name> "<when>" <read-only|edit-in-folder> <prompt…>` creates one after showing it. |
| `/browser` | The [browser](browser.md) this session drives: engine, window or none, running or not, profile and site rules. `/browser profile <name>` switches profile for the rest of the session (closing the browser if it was open), and a rebuilt session keeps it. |
| `/loop` | Re-send a prompt to this conversation on an interval, between turns: `/loop 10m <prompt>`, `/loop list`, `/loop stop <id>|all`. See [Session loops](session-loops.md). |
| `/workflows` | List this conversation's workflows, running and finished, and open one: its phases, then a phase's agents, then an agent's transcript; `r` on a run that is not going asks the model to resume it. See [Workflows in the CLI](workflows.md). |

## Command-specific help

Bare `/help` opens the searchable command picker. `/help permissions` and
`/help /permissions` instead show that command's usage, description and any
reason it is currently unavailable. Reading help does not invoke the target
command. Help uses the same exact spelling and folding rules as execution. An unknown name or multiple target words produces guidance rather
than opening or running another command.

CLI command usage is declared alongside its action. Kernel commands retain
their descriptor's hint and show `[arguments]` when the descriptor provides an
argument schema; help does not invent positional arguments or flags from that
schema.

For a user command file or a skill, help shows its full source path and scope (a skill is labelled `Skill`), plus any
problem that prevents execution. Its usage includes `[arguments]` only when
the template contains `$ARGUMENTS` or a numbered placeholder, or the file has an `argument-hint`, which is shown instead when it has one. A command still takes text after its name when none of these is there: the text is appended as an `ARGUMENTS:` line. Help does not expand or execute the template.

## Shell commands in a command file

A command file or a skill may hold shell commands, `` !`git status` `` inline or a block opened by three backticks and a bang, that run when you type the command, so the model reads their output. They run **before** the text goes on, one at a time, through the same shell tool and permission rules as the model's own `bash` calls; a command no rule allows (or that would ask you) fails the load and nothing is sent, and a skill's `allowed-tools` can allow its own commands for that load. `$ARGUMENTS` and the numbered words are put in first: inside a command each word you type is quoted for the shell (a value of `-n 5` stays two arguments, and `;`, `|`, `&`, `$(`, backticks, redirections and `#` are plain characters), and elsewhere in the text it is broken so it cannot start a command; the details are in [Skills](skills.md#when-they-run). The permission mode applies as it does to the model's `bash` calls: in plan mode only a command that reads runs, in strict mode only one a rule allows, and a skill's `allowed-tools` lifts neither. A project's commands run only in a trusted folder, and `disableSkillShellExecution: true` turns them all off. The full rules, limits and the `pre_skill_shell_command` hook are in [Skills](skills.md#shell-commands-inside-a-skill). The `pre_tool_use` hooks that match the shell tool are asked about each command as they are for the model's own call, and a command's hooks can stop the expansion with `user_prompt_expansion` before any command runs. `namzu exec "/name"` does the same with nobody to ask, so a command only runs there when a rule or the skill's `allowed-tools` allows it.

## Commands while a reply is running

A command typed while a reply is being written either runs at once or waits.
One rule decides, from the command and its arguments; typing `/` still lists
every command either way.

- **Runs at once.** The reply keeps streaming. Commands that only show something
  or change a setting without touching the conversation: `/model`, `/effort`,
  `/status`, `/cost`, `/tasks`, `/permissions`, `/hooks`, `/mcp` (reports only),
  `/btw`, `/exit`, `/rename`, `/skills` (the list), `/plugin`, `/plugins`, `/goal`,
  `/workflows`, `/feedback`, `/help`, `/theme`, `/diff`, `/raw`, `/hypermode`,
  `/context`, `/doctor`, `/terminal setup`, `/tui`, `/vim`, `/release notes`, `/peers`, `/schedule`, `/loop`, `/abandon`,
  `/copy`, and `/skills save` and `/skills new`, which line themselves up behind
  the reply. `/clear`, `/new`, `/fork` and `/resume` also run at once: they take
  the conversation over and abandon the running reply on purpose.
  `/config`, `/settings` and `/add dir` run at once only with an argument;
  `/browser` only without one.
- **Waits.** Anything that changes or reads the conversation itself, a saved
  prompt command or a skill: `/clear`, `/new`, `/fork`, `/resume`, `/copy`
  (a command never replaces or stops the conversation under a reply that is
  still being written), `/compact`, `/plan`, `/memory`, `/branch`, `/rewind`, `/undo`,
  `/review`, `/init`, `/export`, `/recap`, `/login`, `/logout`, `/auth`, and so on.
  The line is kept as typed and shown under the reply as `/name · Queued, runs after this
  reply` (the dim `ctrl+x ctrl+s to send now` line under it names the key that runs it now). When the reply ends each one runs as a command of its own, in order,
  before any message queued behind it. Up recalls it like a queued message.
  It is never sent to the model as text. Messages queued behind a `/clear` or
  `/new` are kept for the conversation it opens.
- `/context` answers at once, between your message and the reply, as `/cost` does.
  While a reply runs it adds the line `Numbers are as of the last finished reply;
  the running reply is not counted yet.`, because usage, compaction and the
  history settle when a reply ends.
- A chooser that an immediate command opens (`/model`, `/effort`,
  `/permissions`, and the rest) sits beside the stream and the composer stays
  visible. Esc and Ctrl+C close only that chooser; they do not interrupt the
  reply. It closes by itself when the reply ends. While one is open, queued work
  is held.

A message typed while a reply runs keeps its two keys: Enter queues it for the
running reply (read at its next model boundary), Tab holds it for after the reply.

What a change applies to:

- **Model.** The request being answered never changes. A model the current
  provider serves is used from the next request in the same reply (`Using
  <model> from the next request.`); the session itself is rebuilt on that model
  when the reply ends. After a refusal handed the reply to another model, that
  model stays for the rest of the reply, so a pick made then is held and says
  `Switching to <model> when this reply finishes.`; it wins over the automatic
  switch to the other model. A pick made before the refusal named the model that
  declined, so it is dropped and the other model stays selected
  (`<model> declined this message, so <other model> stays selected.`). A different provider, or Auto, needs the session rebuilt,
  so it takes effect when the reply ends (`Switching to <model> when this reply
  finishes.`). Queued messages run on the new model. `/model` with no argument
  lists the current provider's models in the chooser; for another provider, type
  `/model provider/model`. Compaction follows the model of each request: the
  context window is looked up for the model a request uses, so a smaller window
  triggers compaction sooner, unless `contextWindowTokens` is set in your
  config, which then applies to every model.
- **Reasoning effort and hypermode.** Read when a turn starts, so a change made
  while a reply runs applies from your next message (`Reasoning effort set to
  <level>. It applies from your next message.`). A message steered into the
  running reply joins it at the level it began with.

## Commands from chat

You do not have to type a slash command. In the interactive session you can
write what you want in words, for example “set a goal: write the changelog” or
“turn on fast mode”, and the model runs the command for you through a tool named
`command`. The tool is mounted only in the main interactive terminal, never for
a delegated agent, a scheduled run or a headless run, and a Pal chat has none.

Every command declares what the model may do with it, in `modelRun`. A command
that declares nothing is `never`, and a test fails when a registered command,
built-in or from the kernel, declares no class.

| Class | What happens | Commands |
|---|---|---|
| `run` | The model runs it at once and the answer is shown as if you had typed it. | `help`, `status`, `cost`, `context`, `doctor`, `release notes`, `hooks`, `diff`, `workflows`, `tasks list`, `mcp` (not its prompt and resource forms), `copy`, and the read forms below |
| `confirm` | You are asked first, with the exact line (“Do you want to run /goal write the changelog?”). On no, nothing runs. | `goal`, `schedule`, `loop`, `fast`, `ultrafast`, `effort`, `hypermode`, `orchestrate`, `model`, `plan`, `compact`, `autocompact`, `clear`, `new`, `branch`, `fork`, `worktree`, `rewind`, `undo`, `checkpoint`, `restore`, `memory`, `skills`, `resume`, `abandon`, `review`, `init`, `paste`, `export`, `recap`, `btw`, `theme`, `tui`, `vim`, `raw`, `rename` |
| `never` | The model does not run it and does not ask. It tells you to type the command yourself, naming it. | `setup`, `config`, `settings`, `peers`, `browser`, `feedback`, `archive`, `unarchive`, `exit`, `add dir`, `plugin`, `plugins`, `login`, `auth`, `logout`, `terminal setup`, `permissions` |

A command that both reads and changes takes the class of the form that was
asked for. These read forms run without asking: `/goal status`, `/schedule` and
`/schedule list`, `/loop list`, `/memory show` and `/memory list`, `/skills list`,
`/effort` with no level, `/tui` and `/theme` with no argument. The changing forms ask, and so do `/tui fullscreen`, `/theme light`, `/vim`, `/raw` and `/rename <name>` or `/rename clear`: `/goal <objective>`,
`/goal pause`, `/schedule add ...`, `/schedule run <job>`, `/loop <interval> ...`,
`/memory add ...`, `/effort high`. A form that only opens a screen for you (bare
`/goal`, `/model`, `/memory`, `/skills`, `/tasks`, `/rename`) is `never`; the
tool's description says to give the form, for example `tasks list`.

The tool takes the command word and its argument words exactly as you would
type them after the slash, with no aliases: `{ "name": "goal", "args": ["write",
"the", "changelog"] }`. Its description lists the commands that run or ask, with
a few words each, within a fixed budget of about 1.5 KB however many skills or
command files you have; commands the model does not run are named in one last
line. `action: "list"` answers with every command and its full description.
User command files and skills are not run through it; the model uses its
`skill` tool for skills.

A command that is not available right now, for example `/fast` on a model that
has no fast mode, is refused with its own reason and you are not asked. A
command that ends or replaces the conversation, or moves it to another model
(`clear`, `new`, `resume`, `abandon`, `fork`, `branch`, `rewind`, `undo`,
`checkpoint`, `restore`, `compact`, `worktree`, `model`), is queued and runs
when the current reply is over, in order, as if you had typed it then; the tool
result says so. The result also tells the model, in a line or two, what the
command printed, so it only says a command ran after the tool did. `/schedule` and `/loop` finish before the result goes back. A command turned away before it reached its action (a usage line, or another command still being saved) comes back as not run, and one that printed nothing comes back as possibly having changed nothing, never as "Ran".

## Settings and model changes

On exit, the CLI prints `namzu resume <id>`: the product command, never the
node binary or a build path, even when the app was started from a source
checkout or an alternate installation. A `cd` prefix is included only when
the conversation directory differs from the current working directory. Windows
prints `namzu.cmd` when npm's first matching command wrapper resolves to the
running CLI.
Its resume hint explicitly targets PowerShell, with a call operator
for the quoted executable. When a directory change is needed, it uses a literal
path and resumes only if that change succeeds, including in Windows PowerShell
5.1. Users exiting from Git Bash can run the labelled command in PowerShell.
See [Installing and reopening Namzu](installation.md) for shell-specific commands.

`/config` (also available as `/settings`) shows Model, Reasoning effort and
Permissions and Turn limits with their effective values, and opens the corresponding controls.
Turn limits defaults to unlimited tokens, model turns and duration. Enter a value
for any row; `0` or `unlimited` removes its cap. `/config limits` opens it directly,
and `/config limits unlimited` removes all three caps for future turns in this
TUI session. Running work keeps its captured limits and measured usage. See
[Turn limits](turn-limits.md) for direct commands and persistent configuration.
Setting sources opens provenance details; `/config sources` opens it directly.
Web & session opens the bounded `/status` card with the current search backend,
workspace, model and usage. The status snapshot is rendered as an Ink card with aligned label/value columns,
stacking on narrow terminals. Full paths wrap rather than being truncated.
The plain-text snapshot remains available in raw mode. It reports known runtime
usage, not an inferred subscription quota.
Its permission value includes a previous approval of all tools for the session.
It is not a general configuration-file editor and
does not display credentials. `/status config` remains a report of sources;
it deliberately omits resolved values.

A normal `/model` selection applies to this session and future launches.
Selections using a temporary typed credential stay in this session. Changing
the primary model preserves unrelated preferences, configured subagents and
fallback models, removing an exact duplicate of the new primary from the
fallback list. The replacement session must construct successfully before
saved preferences change. A cancelled or failed switch leaves the previous
session usable. A successful model switch resets the session’s effort override
to the new model’s default. After an interactive model choice, a non-empty
supported effort menu opens for the new session. Enter applies the selected
effort for this session; Esc keeps the successfully selected model at its default
effort. Queued work waits until this step closes. Models with no supported effort
choices, or no known exact menu, return directly to the composer. `/effort`
remains available to change effort later. A command typed while that menu is up
(text starting with `/`) closes it, keeping the model at its default effort as Esc
does, and runs as the next command; it is not read as a menu choice.

Standalone `/model <ID>`, “modeli opus-5 yapar mısın” and
“gpt-5.6 lunaya geçer misin” are host selections: they resolve the detected
catalogues without sending the request to the model. The composer previews the
requested model before Enter. Exact IDs win; a unique complete suffix such as
`opus-5` can resolve to `claude-opus-5`. The family names `sonnet`, `opus` and
`haiku` resolve to the newest listed model of that family on the provider in use
(`anthropic/opus` names the provider), and `default` to that provider's own default
model when it is listed; a family the provider does not list is not guessed. A
name that is only the start of a model (`gpt-6.2`) is not taken: the model stays as it
was, and the refusal gives the one close listed name (one edit away, or the one
model the name starts at a dash) as `Did you mean gpt-6.2-sol?`. A provider whose list
cannot be read does not stop a match in the list that was read; it is named in the
refusal when nothing matched. When the list of the provider in use cannot be read,
the change is refused and says so, whatever the built-in model catalogue knows.
Ambiguous selections require an explicit provider or the picker. These selections
preserve history and saved defaults.
Attachments and requests mixing model selection with other work remain ordinary
prompts. A selection typed while a reply is being written is never refused; see
[Commands while a reply is running](#commands-while-a-reply-is-running).

The composer also previews `/effort <level>` against the current session's
published menu, marking unsupported values unavailable. Preview is not application.
A mode name is not an alias for an effort level; available levels come from the
provider. See [OpenAI reasoning menus](../sdk/openai-reasoning.md) for Astra's
different API and subscription menus.

### Hypermode

Hypermode is an option of the effort, not a setting row. `/effort hypermode on`
and `/effort hypermode off` change only the mode and leave the level where it
is; `/effort high hypermode on` sets both, at any level the model offers.
`/hypermode [on|off]` does the same as the first form, and bare `/hypermode` means
on (choosing it again keeps it on; `/hypermode off` ends it). It lasts for this
conversation and is never saved by a command or the picker: the only way
new conversations start in it is `hypermode: true` in the config file. It is
never a `ReasoningEffort` value, so `/effort hypermode` alone reports the same
refusal any other mode name gets, because it is not a level a provider
publishes. When the `/effort` picker can open (an exact menu, even an
explicitly empty one, is known), the mode also appears there as its own stop,
visually apart from the levels. In the picker, Enter on the hypermode row turns
the mode on and keeps it on when it already was. Tab flips the state the picker
will leave it in (the row and the hint under the slider redraw, nothing is
written and the picker stays open), and Enter on a level commits that level
together with the flipped state. Hypermode is turned off by Tab then Enter,
by `/hypermode off`, or by `/effort <level> hypermode off`.

Hypermode needs dynamic workflows (`workflow.enabled`, Settings > Agent >
*Dynamic workflows*). While they are off, the command, the picker stop and Tab
refuse with one sentence, `Hypermode needs dynamic workflows, and they are off.
Turn them on in Settings (Dynamic workflows) first.`, and the picker row reads
`Off in Settings: dynamic workflows are off`. A saved `hypermode: true` with
workflows off does not start the conversation in the mode; the same sentence is
said once at the start (a one-shot `namzu exec` prints it on stderr, and a
scheduled run or a Desktop turn simply does not carry the mode).

For one message only, start or end that message with the word `hypermode`
(`hypermode fix the flaky test`): that turn is opted into the `workflow` tool
and the effort is left as it is, the next message is not, and the session
setting is not touched. The keyword works only while `workflow.keywordTrigger`
(Settings > Agent > *Keyword trigger*, default on) and dynamic workflows are on.
See [Composer triggers](composer-triggers.md).

Hypermode never changes the reasoning effort, turning it on or off, with the
keyword or without. Choosing an effort
level never turns hypermode off either. Every pick, typed or chosen in a
picker, writes the command and one result row under it. `/hypermode on`
answers `Hypermode on (this conversation): workflows on every substantial task.
Effort stays high.` and `/hypermode off` answers `Hypermode off. Effort stays
high.` (`Effort stays at the model default.` when none was chosen; the
sentence is left out for a model that publishes no effort levels). A level
answers `Set effort level to high (this conversation): <what it does>`, with
` · Hypermode on` or ` · Hypermode off` on the same row when the pick changed
both. While a reply is being written each line adds `It applies from your next
message.` The footer never names the mode; only the composer's upper rule does.
Choosing an effort level, in `/effort` or the picker, never touches the mode.

What the model is told. The `workflow` tool is in the tool list on every turn of
a terminal that can run one, with its opt-in rule in the tool text and a stable
note in the system prompt (the operator's keyword, hypermode on, the operator's
own words, a named saved workflow; anything else uses `Agent`).
While hypermode is on, a short hidden reminder (never the cached system prompt, never shown
as something you typed) says so: in full on the first message after it was
turned on, again sparsely after ten of your messages, and once when it ends;
the reminders are kept in the conversation, so a resumed conversation does not
hear the full text again. The end reminder reads (`Hypermode is off: the workflow tool's standard opt-in rule
applies again.`). A run that cannot start a workflow (a scheduled run) is told
to delegate substantial work to parallel agents with the `Agent` tool instead.

Start with it on: set `hypermode: true` in the user or project config
(see [Composer triggers](composer-triggers.md) for the config layers). The terminal starts every conversation
with the mode on (`/hypermode off` ends it for that conversation only), and
`namzu exec`, `exec --json` and scheduled runs tell the model it is on. No
environment variable sets it.

The mode was called orchestrate mode before; `/orchestrate` still works, prints
`/orchestrate is deprecated: the mode is now called hypermode. Use /hypermode;
/orchestrate will be removed in a later major version.`, and then does exactly
what `/hypermode` does. `/effort orchestrate` is refused as before.

On a terminal wide enough to hold every stop on one row (at least 60 columns,
and as wide as the labels need — about 70 for a four-level menu), the picker
is a left-to-right slider:

```text
  Faster                                                          Smarter
  ───▲────────────────────────────────────┆──────────────────────────────
  default   low   medium   high   xhigh   ┆ hypermode (workflows)
                                   Off · workflows on every substantial task
```

The stops are `default`, the model's published levels from low to high, and
then the hypermode stop after a `┆`, in violet. Beneath it, whole, its
one-line description with whether it is on: `Off · workflows on every
substantial task`. On a terminal where the description would run past the
right edge it moves left to end inside it. The `▲` marks the stop Enter
applies; the current setting's label is green. ←/→ move it and stop at the
ends; ↑/↓ do the same; a digit selects a stop directly; Home and End jump to
the ends; Enter applies; **Tab flips hypermode from any stop** and leaves the
effort alone; Esc goes back. On the highest level and on the hypermode stop a
line says they spend the most tokens and time; it wraps rather than being cut,
and its rows are kept blank on the other stops so the picker does not change
height as the caret moves. A narrower terminal, or a menu too long for one
row, gets the vertical list, with the same label and description as its own
row below a rule (Tab works there too). There is no separate key for "this
session only": the setting already lasts only for the session.

While the mode is on, the composer's upper rule names `hypermode` at its right
end, once. The status line does not repeat it: it says only `effort high` (or
nothing when the effort is the model default), and that item still opens the
effort picker when clicked. Like effort,
the mode is in-memory and per-session; it is not saved to preferences. A model switch
resets an explicit effort override to the new model's default as it always has;
hypermode stays on across it, and the interactive effort chooser that follows a
standalone `/model` pick opens whether or not the mode is on.

You can also ask for a change within a larger conversation request, for example
“gpt-5.6-luna’ya geç”. In response to an explicit request, the interactive
agent can call `switch_model` with `model` and optional `provider`, using
exact catalogue and provider registry IDs. It checks the usable
provider catalogues and prefers the current provider when that provider
offers the requested model. If the ID matches multiple other providers,
the request is refused with choices so you can specify the provider.
A unique usable provider can be selected automatically. Names are not
fuzzy-matched or inferred from prefixes; unavailable models do not change
the current session. On a missing ID, up to eight recovery choices are ranked
by overlap with the requested model's name before the list is bounded. A partial
family name never silently selects a variant.

Each `switch_model` request asks you first: the box names the model, and
nothing is queued until you say yes. Answering no changes nothing.

A successful tool result means the switch is queued. Called alone, this
terminal tool ends the current turn without another model inference. A failed
request still returns to the model for correction; a mixed tool batch retains
the kernel's normal result-relay behavior. Repeating the same accepted request
reuses its reservation. The current turn saves its results before the
replacement is prepared and applied. The terminal confirms the new model
only after application succeeds. Conversation identity and message history
are retained, and a successful switch resets reasoning effort to the new
model’s default. Cancelling the turn, leaving the conversation, or failing
to prepare the replacement leaves the existing model in place. A switch
is refused while delegated agents or background jobs are still running.

Conversational switches affect only this session; they do not change saved
defaults for later launches. The `switch_model` tool is available only to
the main interactive agent, not headless turns or delegated agents.

`/effort` affects future turns in the current TUI session. `/permissions` and
Shift+Tab take effect at once, including while a turn runs: the running turn's
next approval decision is made under the new mode, and so is every later turn.
A decision already on screen keeps the mode it was asked under, entering `plan`
refuses the next change the turn attempts (a permission rule that allows it
included), and leaving `plan` approves nothing
it already refused. Each change is recorded as `approval_policy_changed` in the
session log before it takes effect.
The effort choices depend on the selected model and usable fallback models.
Explicit deny rules and built-in safety checks still apply in every mode;
`plan` additionally blocks writes even when a rule would allow them, except the one plan file ([Plan mode](plan-mode.md)).

The permission menu shows the current mode. More options keeps automatic approval
and preapproved-only execution available without placing their internal mode
names in the main menu. Esc returns from More options without applying a change.
The approval prompt has no answer that allows every tool. After Yes it can offer
one more answer, scoped to what was asked, and only when it holds for every call
in the prompt: for an edit, "Yes, and switch to accept edits for this session"
(the same change Shift+Tab makes, so the footer says `accept edits on`); for a
plain shell command, a fetch of one host or an MCP tool, "Yes, and don't ask
again for <that> this session". A remembered answer is consulted after your
`[permissions]` table and the safety gate, covers exactly the command line, host
or tool shown, and never covers a sandbox escape, a path outside the working
directory, a call a rule asks about, or a destructive one. It is kept in memory
for the session and is gone when it ends.
The menu lists every mode with a sentence each (Ask before changes, Accept edits, Plan, Bypass permissions, Auto), and a mode this session cannot enter says why; only Preapproved tools only and the rules are under "More options". For typed shortcuts, `/permissions prompt`, `accept-edits`, `plan`, `bypass`, `auto` and `strict` are accepted ([Permission modes](permission-modes.md)); `bypass` is refused unless the launch opened it. `/permissions details` opens the rule report directly. View rules (and `/permissions rules [allow|ask|deny]`) lists every rule you have set, with the file it comes from: your user settings, this project, this project's local file (where "Yes, and don't ask again" writes), and an answer held for this conversation only that no file carries; `/permissions add <allow|ask|deny> <rule>` and `/permissions remove <rule>` write `Tool(specifier)` rules to `.namzu/settings.local.json` (this computer's settings for the project, which Namzu keeps out of git with a global ignore line after each edit) and apply to later calls in the running session; a remove also takes the rule out of `namzu.config.local.json`, the file's earlier name, while that one is still read, says which file it could not change, and takes the rule out of the answers held for this conversation only. An added rule that looks like it holds a password or a token is refused, and so is a save into a local file git tracks; both refuse a folder that is not trusted ([Permission layers](permission-layers.md#the-local-file)). Rules from other files are listed and changed in those files. `/status` lists the folder's settings files and says when two of one kind are read. `/permissions denied` lists the last twenty calls auto mode refused in this conversation, newest first, and `/permissions dirs` lists the folders the file tools can reach.

An explicit `ask` in the configured permissions table is retained as a review
rule, including when it precedes a broader wildcard `allow`. It also prevents
automatic read-only exemptions in prompt modes. Omitting a rule keeps the normal
read-only default. An `ask` rule is asked in every mode, `bypass` and `auto` included.

`/permissions details` also says, in `prompt`, `accept-edits` and `plan`, that
a read-only agent (`explore`, `plan`, or an agent file with `readOnly: true`) on the
session's model starts without asking, and that a rule `Agent: "ask"` asks
about every launch. See [Delegated work](delegated-work.md#which-launches-are-asked-about).

## Goals and task scope

`/goal` opens actions appropriate to the saved goal. `/goal set` and
`/goal edit` open objective editors; `/goal set <objective>` and
`/goal edit <objective>` supply the text directly. `/goal status` only reads
the goal. `/goal pause`, `/goal resume` and `/goal clear` control automatic
continuation. Direct `/goal <objective>` input also remains supported.
`/goal set --confirmed-by record <objective>` makes this goal end only as the
record of the work allows; `--token-budget <n>` gives this goal a token budget
and `--max-rounds <n>` its own cap on automatic turns (each also as `--name=<n>`,
at the front, right after `set`, or closing the command). A goal that stops
for no progress, the same failure, a check-in or its budget goes on with
`/goal resume`; see [Goals](goals.md).

Creating or resuming a goal enables automatic work. `/goal status` shows the
automatic turns, the tokens and the cost so far, and the menu shows the same
beside the phase. Pausing or
clearing prevents further automatic replies; it does not undo a running tool
call or interrupt the current turn. Goal reports distinguish the saved status
from whether automatic continuation is enabled or paused.

Usage and cost are also scoped to the current or latest turn, not the whole
conversation. Own model-call cost is separate from token totals that include
delegated agents. Unknown prices remain unknown, partly priced usage is a
lower bound, and measured zero is shown distinctly.

## Picker navigation

The model picker filters the current provider's catalogue by model ID, display
name and the note shown beside the row, as you type. Search ignores case and
matches every typed word, so `free` finds every row the picker marked `(free)`,
including the ones whose ID never spells the word.
Press `/` to start search explicitly, including a query beginning with `p` or
a number. Before search starts, `p` changes provider and numbers select a row;
while searching they are ordinary text. Left arrow always changes provider.
Backspace removes a character and Ctrl+U clears the search. A selected model
stays selected when it still matches, and current/default markers remain visible.
Arrows, PgUp/PgDn and Home/End move through the filtered results. Enter applies
the highlighted model; an empty result cannot be applied. Esc retains its
normal back or cancel behavior, including cancelling a pending selection.
The count in the model picker names the selected model and the total; arrows
beside it show when more models are above or below the visible rows. On wider
terminals, the arrows also show how many models are hidden in each direction.

A row is marked `(free)` when the price its listing carries is zero for both
input and output. Both, because a free prompt and a paid completion is not a
free model — the completion is where the tokens go. A price that is absent, or
that is not a finite number, is not a price of zero, so such a row stays
unmarked rather than being guessed at — see [Model prices](../sdk/model-prices.md).
The note repeats the provider's own answer about its own catalogue; namzu does
not re-price a model. The provider's order is preserved: the marker adds words
to a row and neither sorts nor hides any. Under 70 columns the notes are rebuilt
from a fixed vocabulary, and `(free)` joins `(default)` and `(image)` there
rather than being dropped.

In the agents cockpit (Enter on `main` or on a workflow row in the rows `↓` opens, or on an agent row in `/tasks`), Enter opens the selected child's live transcript as a separate
framed screen. Esc returns to the agent list; `q` returns to the main
conversation. Completed children remain available while retained in this
session, even after their automatic activity rail disappears.

Command, settings, goal, skill, branch and commit menus support typing to
filter. In searchable menus digits are search text, not immediate selection
shortcuts. Arrow keys navigate; Enter applies the selected available action.
Esc goes back or closes the current surface while preserving the composer’s
draft. Non-searchable menus retain their displayed numeric shortcuts.
Current and default markers are separate from descriptions, and narrow
terminals place descriptions below labels.

## Keys that are not commands

- **Esc Esc** on an empty composer, the second press within 800 ms of the first (the first shows nothing), opens the [rewind dialog](file-checkpoints.md#rewind). To edit an earlier prompt, pick it and choose Restore conversation: that forks the conversation before the prompt and reopens it for editing; the original conversation is left where it was. With text in the composer, Esc clears it instead.
- **Enter** during a turn steers a message into that turn at its next model boundary. **Tab** queues a message for a later turn. Both wait as `❯` rows above the composer's upper rule, with the message text and attachment count. With a slash or `!` line in the box, **Ctrl+X Ctrl+S** runs that command and leaves the reply alone; **Esc** with a search open only closes the search. **Ctrl+X Ctrl+S** sends them now (see the Esc line).
- **Up** on an empty composer chooses the newest queued message, **Up/Down** move, **Enter** loads it into the composer for editing and **Esc** leaves the choice. **Alt+Up** recalls the latest operator-composed queued message for editing, with its attachments and armed triggers. A queued slash command returns as the command the operator typed; its expanded model prompt remains queued until recalled. It leaves a nonempty draft alone; automatic goal and skill prompts cannot be recalled this way.
- **Esc** while a turn runs interrupts it. An undelivered steer starts a fresh turn before Tab-queued messages after the old turn settles. Without a pending steer, queued messages remain held; a new Enter message runs before them, while Tab adds to the held queue. **Ctrl+X Ctrl+S** does the same as Esc with a pending steer and also releases queued messages Esc had held. **Ctrl+C** is reserved for exit. If a shell command is running, Esc moves it to a background job instead of stopping it ([Background jobs](background-jobs.md#moving-a-running-command-to-the-background)).
- Messages waiting behind a running reply (the steers it has not read yet and the Tab-queued ones) survive a quit, a closed terminal and a crash. Each change to that set is written to `pending-input.json` in the conversation's own folder; a message that was sent leaves the file with it. Resuming the conversation (`--continue`, `--resume`, `namzu resume`, `/resume`) puts the messages that were still waiting back in the box, one per line, in the order they were sent, under `N messages you had waiting are back in the box. Press Enter to send.` With `/resume`, text already typed in the box stays and the restored lines follow it (the notice adds `, after what you had typed`). Nothing is sent by itself, so a message is never sent twice; Enter sends them as one message, as after Esc or Up. While the text is in the box the file keeps a copy of exactly what the box holds, so a quit or a crash right after a resume loses nothing; once the text is sent or deleted it leaves the file, and it is never offered again. Typed slash commands, peer mail and notices are not kept. Opening another conversation with `/resume` or `/clear` leaves the waiting messages with the conversation you left, and says so.
- **Ctrl+B** while a shell command has run for two seconds or more moves it to the background. With no such command it moves the cursor left.
- **Left** on an empty composer (nothing typed, pasted or attached) opens the workspaces screen where there is one. Where there is none, while a reply runs, a first press says `Press ← again to open agents` and the second moves into the task rows (`tui.leftArrowOpensAgents: false` turns that off); the footer's `← N agents` names it then. It never opens the workflow view. **Down** on an empty composer focuses the footer: the shell pill first (Enter opens the `/tasks` dialog), then the agents rail; the footer's `↓ to manage` names it. With anything in the composer both keys move the cursor.
- **Shift+Tab** outside slash argument completion cycles the permission mode: `prompt`, `accept-edits`, `plan`, then `bypass` when the launch opened it (`--dangerously-skip-permissions`, `--allow-dangerously-skip-permissions`, `permissions.defaultMode: bypass`; see [Launch flags](launch-flags.md)), then `auto` unless `permissions.disableAutoMode` is set, then `prompt`. `strict` is not on the cycle and goes back to `prompt`; see [Permission modes](permission-modes.md). It works mid-turn, and the footer is its only reply: nothing is added to the transcript. Plan mode has its own way out: the model presents its plan and you approve it, which switches the mode to the one you choose ([Plan mode](plan-mode.md)).
- **Ctrl+O** opens the detailed transcript: every row whole, the model's thinking, the last 30 rows (Ctrl+E for all). Ctrl+O, Esc, `q` or Ctrl+C returns to the composer. See [Terminal design](terminal-design.md).
- **Ctrl+T** shows or hides the model's task checklist above the message box: every task, up to five rows (the rest counted as `… +N more`), instead of the one current step. While the model has tasks the footer reads `ctrl+t to hide tasks` or `ctrl+t to show tasks`. A task the model creates or changes opens the list for this run; while the transcript's own copy of the list is still the newest thing on screen the panel waits. Your own press is saved as `tui.showExpandedTodos` (user config only). No slash command prints the checklist. The agents cockpit is reached with `←` or `↓` on an empty composer, or Enter on an agent row in `/tasks`; Ctrl+T no longer opens it.
- **`!command`** runs on the host without the model; **`#note`** remembers. See [The composer prefixes](composer-prefixes.md).
- **Ctrl+S** sets the draft aside (the composer empties and the footer says so); on an empty composer it brings the draft back. A draft set aside also comes back, with "Draft restored", after the next message you send; a slash command does not bring it back. Ctrl+S on a typed draft while one is already set aside swaps the two (press again to swap back), so neither is lost. While a history search is open Ctrl+S still steps to a newer match.
- **Ctrl+\_** (Ctrl+- also works) undoes the last edit to the draft: letters typed in a row undo as one edit up to the next space, and any other change (a deletion, a paste, a completion, the external editor's result) is an edit of its own. The last 50 edits are kept; sending the message forgets them.
- **Alt+P** opens the model chooser, as `/model` does, but adds nothing to the history, and the draft you had typed is back in the composer when the chooser closes (Esc or a choice). **Alt+T** switches thinking off and on for a model that offers a `none` effort level: the footer says "Thinking off" or "Thinking on", turning it on puts back the level you had, and nothing is written to the transcript. On a model without that level the footer says so; `/effort` stays the chooser, and Alt+, and Alt+. (or Shift+Down and Shift+Up) still step the level.
- **Ctrl+X Ctrl+E** opens the draft in your editor, like **Ctrl+G**; when `VISUAL` and `EDITOR` are both unset the message names the key you pressed.
- **Ctrl+L** clears the screen (the conversation is kept), not the draft you are typing; clear a draft with Ctrl+U or set it aside with Ctrl+S. **Ctrl+T** shows or hides the task checklist. Each key has one action in the registry, so neither collides with another.
- `/help keys` lists every keyboard shortcut of the chat screen, grouped. The terminal answers each through one registry of actions (`packages/cli/src/tui/keymap.ts`); a keybindings file is not built. Vim keys are an opt-in setting: `/vim` or `tui.editorMode: vim`, see [Vim keys in the message box](composer-vim.md).
- **Alt+W** drops the [composer trigger](composer-triggers.md) nearest the cursor (`hypermode`, "bunu skill olarak kaydet"), restores a dropped one, or arms one the row only suggests. **Backspace** right after an armed `hypermode` drops it before it deletes anything.

### Resuming a conversation

`/resume` shows a conversation under the name a person gave it with `/rename`;
failing that, under a two-to-five-word title the
[small model](small-model.md#conversation-titles) wrote after the conversation's
first message; failing that, under the first authored prompt (not project
instructions). Old derived `Conversation` placeholders are replaced in the list
when the original prompt is still available; deliberately chosen names are
preserved and are never replaced by a generated title. On terminals at least 20 rows high, the selected row shows
the last authored prompt, saved message count and full conversation UUID. Short
terminals retain the compact list so navigation remains visible.

Opening saved history restores nonempty public assistant text in its original
item order, including retained commentary and final-answer parts. Tool-only or
private-reasoning-only messages do not create empty assistant rows. This is a
text projection: it does not reconstruct historical tool cards or remove tool
calls, results or provider replay state from the next model request. If stored
parts no longer agree with the current selected content, only that content is
shown, so edited or compacted text is not replaced by stale parts.

When an active or paused goal is present after opening a saved conversation,
Namzu offers **Resume goal** or **Not now**. Opening history alone does not arm
automatic work. Choosing Resume uses the existing `/goal resume` path and its
budget checks; dismissing the picker leaves automatic work stopped. Completed
or blocked goals are not automatically offered for continuation.

Provider setup is also reachable with `s` in the provider picker. Namzu does not
require an external CLI for its own Codex/Claude sign-in or anonymous Zen models.
The setup screen probes `--version` with bounded subprocesses and displays only
credential source kinds, never credentials. When no Claude credential is found,
it says "Not signed in for Namzu" (Claude Desktop's sign-in does not always give
Namzu a reusable session) and points to `namzu auth login claude`. `i` proposes the exact npm global
install command for a missing CLI. The question starts on Cancel and takes no letter
as an answer, so a sentence typed into this screen by mistake cannot install
anything: running it takes an arrow to Install and then Enter.
Installation can execute third-party package scripts. Escape cancels the owned
installer process group; files already installed may remain. After it finishes,
Namzu checks the executable again. `c` opens connection/model selection with
fresh credential discovery. Installation success does not establish sign-in or
account quota. On POSIX systems npm must already be available on PATH. On native
Windows, installation runs npm's JavaScript entry point bundled beside the Node
runtime running Namzu, without a command shell. Custom PATH wrappers are not
used; a missing npm bundle is reported with a repair instruction. Escape requests
termination of the Windows installer process tree; a failure to confirm cleanup
is reported. Installation failures remain visible.

Installation recipes use the published package names from
[Codex](https://www.npmjs.com/package/@openai/codex),
[Claude Code](https://support.claude.com/en/articles/14552382-your-first-day-in-claude-code),
and [OpenCode](https://opencode.ai/docs/).

### Installation identity

`/status` shows the owning CLI package version, absolute CLI entrypoint, and a
16-character SHA-256 fingerprint of its executable CLI files. The fingerprint
is cached on first use; restart after updating files. It identifies CLI file
content, not a Git commit or the contents of dependency packages. This lets two
installations with the same version number be distinguished without reading
credentials or contacting a provider.
