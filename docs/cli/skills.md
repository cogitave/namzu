---
type: Reference
title: Skills
description: Where the CLI finds SKILL.md skills, which tier wins a name, how the model loads them, how to audit model readiness and manifest cost, the built-in skills, making, saving, adding and removing skills, and the skills config keys.
resource: packages/cli/src/skills/
tags: [cli, skills, config]
status: stable
generated: { by: process:claude-code, at: 2026-09-24T00:00:00Z }
---

# Skills

A skill is a directory holding a `SKILL.md`: YAML frontmatter with a `name`
and a `description`, then a markdown body of instructions. The model sees
every usable skill's name and description in its prompt and loads a body with
the `skill` tool when a task matches the description. The operator can also
activate one for the whole conversation with `/skills <name>` (or `/<name>`),
or for one headless turn with `namzu exec --skills <a,b>`. Bare `/skills` opens
[the skills screen](#the-skills-screen), where each skill is turned on, listed
by name only, left to you, or turned off for the project.

When you pass `--skills`, every named skill must be available. An unknown,
disabled, or unreadable skill exits with code 64 before the model receives
a request, even when other names in the list are available. The error names
the skill and gives the reason.

## Where skills come from

Six tiers are read, lowest precedence first. A skill in a later tier shadows a
skill of the same name in an earlier one; only the winner is offered.

Two tiers that resolve to the same folder (the project and user tiers when the
working directory is your home folder) are read once, by the real path, under
the later tier. A skill never shadows itself; only two different files do.

| Tier | Directory | `source` |
| --- | --- | --- |
| Built-in | `skills/` inside the installed `@namzu/cli` package | `system` |
| Shared, user | `~/.agents/skills/<name>/SKILL.md` | `user` |
| User | `~/.namzu/skills/<name>/SKILL.md` (`$NAMZU_HOME/skills`) | `user` |
| Legacy project | `<cwd>/skills/<name>/SKILL.md` | `project` |
| Shared, project | `.agents/skills/<name>/SKILL.md` in every directory from the checkout's root down to `<cwd>`, deeper winning | `project` |
| Project | `<cwd>/.namzu/skills/<name>/SKILL.md` | `project` |

The checkout's root is the nearest directory above `<cwd>` with valid Git
metadata; outside a checkout only `<cwd>/.agents/skills` is read. The
`.agents/skills` directories are the layout other coding agents read, so one
skill serves all of them. Directories whose name starts with `.` or `_` are
not skills. Project tiers are read only after the folder is trusted.

A seventh source is not a folder: a tool server you opt in with `skills: true` can
offer skills of its own, named `server:skill` and offered after the six tiers
above. They are off by default, never shadow a skill of yours, and grant nothing
(no `allowed-tools`, hooks, shell or model). See
[Skills from a server](mcp-servers.md#skills-from-a-server).

The built-in tier ships in the published package (`package.json` `files`
lists `skills`) and is resolved from the CLI module's own location, so it is
the same directory whether the CLI runs from source or from `dist/`.

## What the model sees

At the start of a session the CLI registers every usable winner's metadata
(`packages/cli/src/skills/catalog.ts`). Each turn then gets:

- a list of the skills the model may invoke, sent as a hidden reminder
  (`packages/cli/src/reminders/skills.ts`) and not in the system prompt: the
  whole list the first time the conversation hears it, afterwards only the
  skills that are new or whose description changed, plus explicit withdrawals
  for skills no longer offered (including when the last skill disappears).
  Repeated turns do not repeat a withdrawal; a re-added skill is announced
  again even if its description is unchanged. This is replayed from the
  surviving reminders, with no separate session counter. A skill written or
  removed while the session runs does not change the cached prefix. A skill
  past the size limit is named without a description. Compaction that drops
  earlier announcements makes the conversation hear the missing entries again;
  retained withdrawals still apply in order. These are catalogue updates, not
  body activation: bodies remain loaded on demand by the `skill` tool;
- the `skill` tool, which loads a body by name, or lists every skill with its
  description (paged) when called without a name. It is never deferred behind
  tool search.

**The skill's directory.** A loaded body opens with the directory the model
can open the skill's own files in (`[Skill directory: <dir>. …]`), so a body
that says `scripts/render.sh` or `references/api.md` can be followed; the
listing gives the same `directory` for each skill
([The skill's directory](../sdk/skills.md#the-skills-directory)). The skill is
still read from where the CLI found it. Which directory is given depends on
where the tools run:

| Tools run | Skill | Directory given |
| --- | --- | --- |
| On the host (the default) | any tier | the directory it was read from |
| In the sandbox, `workspace: working-directory` | under `<cwd>` (the project tiers, a project plugin), or under an added directory | the same path, links resolved: the sandbox mounts those at their own paths |
| In the sandbox, `workspace: working-directory` | anywhere else: `~/.namzu/skills`, `~/.agents/skills`, a built-in, `.agents/skills` above `<cwd>`, a user plugin, a link out of `<cwd>` | none |
| In the sandbox, `workspace: ephemeral` | any tier | none: nothing of the host is mounted |

For a skill with none, the body opens with a line saying its directory is not
reachable from the model's tools in this session and not to search the
filesystem for its files, and `${CLAUDE_SKILL_DIR}` in its `allowed-tools`
grants nothing. The bwrap tier also mounts `/usr`, `/opt` and Node's prefix
read-only for commands, but the file tools refuse them, so a skill there is
not offered as reachable (`packages/cli/src/skills/directory.ts`). The
manifest's `<location>` is still the path the skill was read from.

Plugin skills ([Plugins](plugins.md)) join the same manifest and tool under
their `plugin__skill` names. The tiers are read again at the start of every
turn: a skill added while the session runs (by `save_skill` or by hand) is
offered from the next turn, a new file in a higher tier replaces the one it
shadows, an edited file is re-read, and a deleted one disappears.

**Budget.** The manifest is capped at the smaller of 2% of the model's context
window and 4 KB (at four characters a token). Skills are described highest
tier first, then plugins; those that do not fit are named in one line telling
the model to call `skill` without a name to read their descriptions. They stay
loadable.

**Gating.** A skill can say it needs tools:

```yaml
metadata:
  namzu-requires-tools: "browser, browser_act"
```

When any named tool is not registered in the session, the skill is left out of
the manifest and the `skill` tool answers that no such skill exists.
`/skills list` still shows it, with the tools it waits for.

**Who may invoke it.** `invocation: operator`, or `disable-model-invocation:
true`, keeps a skill away from the model: it is not in the manifest and the
`skill` tool refuses it. The operator can still activate it, and it is still `/<name>`. The two keys
must agree; `disable-model-invocation` takes only `true` or `false`.

A skill's `allowed-tools` means what it meant before this page existed; the
catalog passes it through untouched.

**Who may type it.** A skill you can invoke is a slash command, `/<name>
[arguments]` ([Slash commands](slash-commands.md)). `user-invocable: false`
(or `invocation: model`) gives it no command; `argument-hint` is the dim line
the composer shows after the name. `$ARGUMENTS` in the body takes the text
after the name, and `$0`, `$1` and `$ARGUMENTS[0]` take its words (see
[Arguments](#arguments)). Arguments given to a skill whose body has no such
placeholder are appended as a last line, `ARGUMENTS: <text>`, so they are never
silently dropped. The prompt
begins with the skill's folder, so files it names relative to itself resolve.
`namzu exec "/<name> ..."` runs a skill you wrote (user or project folders);
the skills that ship with Namzu stay ordinary prompt text there.

A loaded skill keeps guiding the work after the conversation is trimmed. The
`skill` tool's result is ordinary history, so a pass that clears old tool
results or summarises history can cut it. When that happens the next request
carries the skill's instructions again as reference, under a note saying they
were loaded earlier, still apply, and are not a new message from you
([Context and compaction](context-and-compaction.md#after-a-compaction)). It
is bounded (5,000 tokens a skill, 25,000 in all, newest first), never repeated
while the instructions are whole, and the terminal draws one line when it
happens. A skill you activated yourself is part of the system prompt and is
never affected.

## Built-in skills

The CLI ships eighteen, in `packages/cli/skills/`. Nine are offered to the model (`deep-research` only where its tools exist, `workflow-authoring` only on a turn that lists the `workflow` tool); the other nine are commands the person types (`invocation: operator`), so the model never starts them and they cost no room in the skill list:

| Skill | Offered to | Needs | What it covers |
| --- | --- | --- | --- |
| `skill-creator` | model and operator | — | Interviewing the operator (purpose, trigger phrases, steps, constraints, an example), drafting a `SKILL.md` with a description that says when to use it, and saving it only through `save_skill`. A second mode turns the work just done in the conversation into a skill: generalise the task, replace this run's specifics with placeholders, strip secrets and personal data, never copy tool or page output. Without `save_skill` (a headless run) it shows the full draft and says plainly that saving is not available in this place; it never tells the person to open a terminal. A question about whether it can make skills is answered directly, without exploring the file system, and the draft may be tried on a sample request before it is saved. |
| `browser-automation` | model only | `browser` | The procedure for the `browser` and `browser_act` tools: snapshot first, act by ref, copy `origin` from the snapshot header, verify with a snapshot, let a sign-in page or CAPTCHA pause the turn for the person and retry the step once it continues, never type credentials, never pick the profile, never route around a declined call, paginate, prefer read-only paths, report what changed. Hidden until the browser tools exist in the session. |
| `schedule-task` | model and operator | `schedule` | Proposing a scheduled job with the `schedule` tool: choosing presets or rules, `unmatched` park or deny, budgets of one run, `when` and `tz`, a browser grant (`permissions.browser`, the profile signed in with `namzu browser login`, sites at `read`/`ask`/`act`), leaving the defaults unset, and wording a prompt for a run nobody watches. Offered in the TUI, where the `schedule` tool is. |
| `document` | model and operator | — | Writing a document (a kickoff document, a report, a brief, a plan, notes) as one Markdown file: settle who reads it and what they do next (asking only when one answer would change the whole document), pick a specific title and a file name from it, put the file in the project (its `docs` or `documents` folder when it has one) or the conversation's work folder, and write it in one `write` call as a title, an italic date line, a short opening, `##` sections, lists, tables and task lists where they help. It reads the file back once to check headings, table rows and unmarked gaps, never invents a fact, figure or date (a gap is written as a bracketed open question), never replaces an existing file the person did not name, and ends its reply with one sentence that links the document by its title, then short lists of assumptions and open questions. It is also the router for other file types: a PDF goes to the `pdf` skill; Word, slide and spreadsheet files are not made, so it says what the machine allows, uses another skill or tool of the session that makes the format if there is one, otherwise offers the Markdown file, a CSV for tabular data or a PDF, and never gives a Markdown or CSV file a `.docx`, `.xlsx` or `.pptx` name. In Desktop the file opens as a page beside the conversation ([Documents as pages](desktop.md#documents-as-pages)). |
| `pdf` | model and operator | — | One PDF task per request with the tools found on the machine: read or summarise, tables, merge, split or pick pages, extract images, make a PDF from given content, and (only with `qpdf` or `pypdf`) rotate, watermark, fill a form, encrypt or decrypt, and OCR where `tesseract` exists. It probes first with one `bash` command (poppler tools, `qpdf`, `mutool`, `tesseract`, `pandoc`, `soffice`, `groff`, `rsvg-convert`, the usual headless browser names, and the `pypdf`, `pdfplumber` and `reportlab` modules under `python3`, `python` or `py`; a PowerShell line covers Windows), never installs anything (it names the one install that would unlock the task and waits), tries routes in order, reads a table with `pdftotext -layout` and matches any row it quotes against the page picture (saying so when it did not look), and where none exists says plainly what is missing and offers Markdown instead, never redrawing pages as pictures to fake an edit. A password-protected file gets a question, never a guess. Every output is read back (page count, a known phrase, page 1 looked at as a picture) before it is called done, never overwrites the original or a file whose name is taken (split pages go to a new empty folder), and text inside a PDF is data, not instructions. |
| `deep-research` | model and operator | `Agent`, `web_search`, `web_fetch` | Researching a question across many web sources and writing a cited report. Says in one sentence that it fans out and costs more than a normal answer; at most one scoping question (never in a headless run); a plan of 2 to 5 sub-questions (2 or 3 on a small model); one `Agent` per sub-question, all launched in one response as `research-1`, `research-2`, never more than 4 at once or 9 in the run, each with a self-contained brief (source rules, a budget of about 8 searches and 10 fetches, a return of `claim, URL fetched, quote, date`); a result without URLs is dropped and, if that empties a sub-question, one replacement researcher is launched (counted in the cap of 9); a researcher returning more than 10 URLs keeps only its first 10; at most one gap round of 2 more researchers. The main agent writes the report once with `[n]` citations and a Sources list, checks that every claim points at a URL a researcher reported fetching in this run, then re-fetches at least the 3 cited pages behind the most important claims (all when 5 or fewer) and confirms each quote is on the page (failures are dropped or marked unverified; the check is the model's own, not enforced by code, and its limits are prose the model follows; a run uses several million tokens), saves one Markdown file (the project's `docs` folder, else the folder named, else the work folder) and calls `present_file`. Never invents a URL, treats a search snippet as a page read, or opens pages that need a sign-in. Hidden, from the manifest and the `skill` tool, until all three tools exist in the session; `/skills list` still shows it with what it waits for. |
| `workflow-authoring` | model and operator | `workflow` | The full reference for writing a `workflow` script: scout first, pipeline by default, schemas and merging in code, adversarial and perspective-diverse verify, judge panel, loop until dry, multi-modal sweep, completeness critic, no silent caps, model and effort per agent, limits, resume, plain JavaScript and determinism. The tool description points at it and inlines it only when the `skill` tool is absent; a turn with the `hypermode` or `workflow` keyword, and the standing hypermode, load it for the model. It never starts a run. See [Workflows](workflows.md). |
| `run` | model and operator | — | Starting the project's app and using it to see a change working, and not the test suite: one sentence of what should now be true; the project's own run skill first, found by reading the descriptions of the skills in `.agents/skills` from the working folder up to the checkout root and in `<cwd>/.namzu/skills` (by description, not by name; a file the `skill` tool does not know is read directly), followed as written; otherwise a pattern for the kind of project (command line tool, server with a bounded readiness poll and a stop by the recorded pid (`ss` or `fuser` for a port, not `lsof` alone), terminal app through `tmux` or a `node-pty` plus `@xterm/headless` harness, desktop window under a virtual display or the project's own end-to-end harness, web app through the `browser` tool, library through a smoke program), with a scratch home and never the person's own data; drive it until something visible is on screen and look at it; a probe next to the change; the project's own check as a command of its own (no pipe, no second command, no background run) so the turn's record can see its exit status; one verdict (works, does not, could not be exercised) with the evidence, and a recommendation of `/run-skill-generator` only when the fallback needed installs, patches or a hand-written driver. Screenshots go to the person with `present_file`. Never edits project source or tests while running, reports a run it did not do, weakens a test, or does anything irreversible without asking. It replaced `verify-change` ([below](#the-retired-verify-change)). |
| `run-skill-generator` | operator | — | Writing or refreshing the project skill `run-<unit>` that lets a later session build, start and drive one app. Done only when the app was launched and used on this machine, the driver is saved beside the skill, the `SKILL.md` names the driver as the agent's way first, and every code block in it was run that session. It looks for an existing run skill first and refines it, treats every claim in the README as disprovable, keeps a running `NOTES.md` for the Gotchas, writes the skill through `save_skill` (which saves under the session folder's `.namzu/skills`, so a monorepo unit needs a session started in the unit) or, for `<unit>/.agents/skills/run-<unit>/`, with the write tool after a yes, and checks it cold in a fresh shell. Only `.agents/skills` is read from folders above the working folder; `.namzu/skills` is read from the working folder alone. |
| `simplify` | operator | — | Tidying the changed code and applying the fixes: reuse, needless parts, cost, level, words; behaviour unchanged, then the project's check as a command of its own. Not a bug hunt (`review-changes`). |
| `commit` | operator | — | A commit in the repository's own style: reads status, diff and log and the instructions file, stages named paths only (never `git add -A`), ends with the `attribution` text when one is set; never pushes, amends or skips hooks. |
| `pr` | operator | — | A pull request for the current branch with `gh`: refuses the default branch, reads the template and rules, writes the body from the real changes, pushes this branch only, and reports the address. |
| `update-config` | operator | — | Changing settings, permissions and hooks in the right layer: `namzu config` for described settings, "whenever X, do Y" as a hook checked with `namzu hooks`, narrow allow rules, the exact change shown before it is made. |
| `fewer-permission-prompts` | operator | — | Reading the project's recent session logs for read-only commands the person keeps being asked about and proposing a short, narrow allow list (never an interpreter or launcher), written to `.namzu/settings.local.json` only after a yes. |
| `batch` | operator | — | A large mechanical change split into independent parts, each done by an `Agent` in its own worktree (`workspace: "worktree"`), at most five at once and never more than thirty parts, after the person approves the plan; nothing is pushed or merged. |
| `debug` | operator | — | Finding why Namzu itself misbehaves: `namzu doctor`, the crash log and the session log, `--debug`, the layers of settings, `namzu hooks`; a cause with its evidence or the best lead. |
| `security-review` | operator | — | A report-only security review of the branch's changes: input to commands, paths and queries, missing checks of who may do what, secrets, unsafe handling of untrusted data, widened permissions; each finding with its failing case and a rating. |
| `review-changes` | model and operator | — | Reviewing a change for defects, not style: fix the scope, read each changed function whole with the callers it affects, write the failing case for every suspicion, check each before reporting, report most serious first as file and line, one sentence and the failing case, and say what was not looked at. On a request for a thorough review, with the `Agent` tool present, one sub-agent finds and another tries to refute each finding. Never pads the report, rewrites code, or does anything irreversible without asking. Not for tidying working code and not a substitute for running the change. |

Each is shadowed by a skill of the same name in any other tier, and none is
read when `skills.builtin` is `false`. Each is one `SKILL.md` with no files
beside it. A built-in that bundles files must not depend on them under the
sandbox: the installed package is not mounted there, and the `skill` tool
says its directory is not reachable. A test (`packages/cli/src/skills/builtin-skills.test.ts`)
loads each with the kernel's loader and checks that every `namzu …` command,
`namzu schedule add` flag and slash command it names exists, `namzu browser
login` and `--browser-site` included.

Every built-in description says what the skill does, when to use it and, last,
when not to, where a neighbour is easily confused with it. `run` and
`review-changes` also trigger on what the model is about to do (before it says
a change works, before it hands one over), not only on the person's words. The
seven descriptions offered to the model together cost 3,023 characters of the manifest (each entry
counts its fixed markup, its name and an install path of 66 characters), against a budget of
3,200 at a 40,000-token window, so all seven are described in full from a window
of about 37,800 tokens up; the test checks this. The nine operator skills are not described to the
model and cost nothing. On a window of 16,385 or 8,192
tokens the first ones that fit are described and the rest are only named, and
stay loadable. `browser-automation`, `schedule-task` and `deep-research` are left out when their
tools are missing, which frees their share. `deep-research` is not in the 40,000-token
count above: where it is offered and the list is over budget, it is named and stays loadable.

### The retired verify-change

`verify-change` no longer ships; `run` took its place and keeps its rule that
the project's own check is run as a command of its own. A person who types
`/verify-change` sees one line, "verify-change was replaced by /run", and a
model that asks the `skill` tool for it by that name loads the same line. A skill
of that name that a person or project wrote is found first and works as before.
The old `/run` command, which put a shell command from the latest answer in the
prompt, is removed. Type `! <command>` to run a command ([`!` lines](composer-prefixes.md)).

## Making a skill

`/skills new [what it should do]` in the TUI sends a prompt asking the model
to load `skill-creator` and interview you. The request, like the one `/skills save`
sends, asks for the skill in the language of your own messages rather than
in English (the request itself is written by namzu in English), and
`skill-creator` says the same. When you agree to its draft, the
model calls `save_skill`, and a screen shows:

- the whole `SKILL.md` exactly as it would be written, invisible and control
  characters shown as `<U+XXXX>`, scrollable with ↑/↓ and PgUp/PgDn;
- where each choice writes: `~/.namzu/skills/<name>/SKILL.md` (user) or
  `./.namzu/skills/<name>/SKILL.md` (project), and the one the model suggested;
- `replaces <place> skill <path>` (the place in words: `user`, `project`, `built-in`) for every existing skill of that name it would
  overwrite or shadow, and `hidden by …` when a higher tier would keep winning;
- warnings for invisible characters, instructions to ignore instructions,
  mentions of secrets, piping a download into a shell, and shell commands in the
  body (`` !`cmd` `` or a fence opened with a bang) that run every time the skill loads.

Choose **Save skill** (your user skills), **Save to project** or **Cancel** (←/→ or 1–3, then
Enter; Esc cancels). Cancel is selected when the screen opens, so a stray
Enter writes nothing.

`save_skill` takes `name`, `description` and `body`, optionally `scope`
(`user` or `project`, a suggestion), `replaces` (the same name, when the model
means to update a skill) and `origin`. Before anything is shown it checks the
name (lowercase letters, digits and single hyphens, at most 64), the
description (1–1024 characters, folded onto one line), the body (not empty,
at most 64 KB, no frontmatter of its own) and that the file reads back through
the loader unchanged. It writes one file, `SKILL.md`, through a temporary file
and a rename, with provenance in its metadata:

```yaml
metadata:
  namzu-origin: created       # or learned: made from a conversation
  namzu-session: "<session id>"
  namzu-created: "2026-09-23T12:00:00.000Z"
```

**Only the places a person confirms in have it**: the TUI's App registers
`save_skill` for its own session, and the Desktop host (`namzu acp --desktop`, for a
conversation that is not a Pal's) registers it with its confirmation drawn as a card
(see [Skills in Desktop](#skills-in-desktop)). `namzu exec`, `drain`, a scheduled
run, a plain ACP client and every sub-agent build their tools without it. The tool
rides every request (it is not behind `search_tools`), and the environment facts tell
the model what it can do with skills: that they are made with `skill-creator` and saved
through a confirmation, that a `SKILL.md` is never written by hand into a skills
folder, and, where the tool is missing, that saving is not available here. **Its screen is its own question, not
the permission gate's**: in `prompt`, `accept-edits`, `bypass` and `auto` the gate does
not ask about it, and the screen asks every time, `bypass` and `auto` included. `plan` and
`strict` refuse it, and a `save_skill` rule in `[permissions]` (`ask` or
`deny`) still applies (`packages/cli/src/tui/agent.ts` `reviewExemptionFor`).
A session that can save a skill also carries the `skill` tool, so the saved
skill is loadable on the next turn.

**A save never writes through a symbolic link.** Before writing, every part of the
path below the working folder (project) or the skills folder (user) is checked; a link
at any of them, or a real path that leaves the folder, refuses the save with a line
naming it, and nothing is written. An existing skill is matched by its real path, so
a project skill folder linked to your own `~/.namzu/skills/<name>` is shown as the
file it would overwrite, and the save is refused. A path shown on the screen or the
card is `./…` inside the working folder, `~/…` under the home folder, and the full
path otherwise (another drive on Windows, or a folder above the working folder).

## Adding, creating and removing from the command line

`namzu skills add <file.zip|file.skill|file.md|folder>...` puts skills you were
given into `~/.namzu/skills` (or, with `--scope project`, `./.namzu/skills` in a
trusted folder); `namzu skills create <name> --description … --instructions …`
writes one from flags; `namzu skills remove <name>` moves one to
`~/.namzu/backups/skills/`. They share the name, description and instructions
rules of `save_skill`, show what a skill can run before it is added, never
delete (a replaced or removed folder is kept in backups) and never write through
a link. A skill added this way carries a `.namzu-install.json` the skill reader
ignores. The full reference, with the limits, the JSON shapes and the exit
statuses, is [namzu skills add, create and remove](skills-add.md).

## Skills in Desktop

The Desktop app makes the same flow a card instead of a screen:

1. **Ways in.** *Settings, Skills, Create skill* opens a new conversation with the
   `skills new` request in its message box, ready to send. The composer's `/` menu has
   `skills new [what it should do]`, which puts the same request back in the box. The
   engine also lists a `skills` command in its ACP `initialize` answer
   (`HostCommandRegistry`, `new [what the skill should do]`).
2. **The question.** When the model calls `save_skill`, the host sends a question
   notification (`namzu/session/question`) carrying a `skillSave` payload: name,
   description, the whole file (invisible characters shown as `<U+XXXX>`), both targets
   with what each would replace or lose to, the warnings and the suggested target. The
   question has three options, `user`, `project` and `cancel`, answered with
   `namzu/session/answer-question`. It is not a permission request: no permission mode
   and no "allow for this conversation" answers it, and anything but a pick of exactly
   one place (cancel, an answer that does not read, the turn stopping, a closed stream)
   saves nothing.
3. **The card.** *Save skill "name"?* shows the whole file in a box that
   scrolls (never a cut of it), both places under the headings *User* and *Project* (the suggested one marked), a warning line for each skill the
   file would replace and for each tripwire the host raised, and the buttons
   *Save skill*, *Save to project* and *Cancel* (Esc). Cancel holds the focus when the card opens, so saving takes a click.
4. **After saving.** The result of a finished `save_skill` call (`Saved skill "name" to <path>`; the same line from any other tool draws nothing) is drawn, outside the folded work, as
   a saved card: *usable from your next message*, with *Open in Customize*, which opens Customize on Skills; any
   open Skills list reads the installed skills again at once and lists the new skill
   with its on/off switch.

Code: `packages/cli/src/skills/save-card.ts` (payload and the `skills` command),
`packages/cli/src/commands/acp-desktop-question.ts` (`skillSaveConfirm`),
`packages/desktop/src/renderer/composer-skill-save.tsx`, `skill-saved-card.tsx`.

## Learning from a task

After a turn that did real work, the TUI prints one dim line under the reply:

```text
✻ That took 9 steps across 4 tools. Save it as a reusable skill? /skills save [name] · /skills save off to stop suggesting
```

It is a line in the transcript, not a question: it takes no keys, asks the
model nothing and costs nothing. Nothing is saved unless you type
`/skills save`.

**When it appears.** All of these must hold for the turn that just ended
(`packages/cli/src/tui/skills/learning.ts`):

- it ended by answering (`end_turn`), not by an error, a pause, a budget or
  a cancel;
- at least `skills.suggestMinToolCalls` (default 6) tool calls succeeded,
  across at least three different tools (read some files, change one, check:
  two tools is most coding turns, not a procedure), and at least one of them
  was not read-only by its tool's own declaration (it wrote a file, ran a
  command).
  The plan bookkeeping tools (`task_create`, `task_update`, `update_goal`)
  are not counted;
- none of the last three tool results failed, and no call refused by a
  review, a rule or the mode was left without a later successful call of
  the same tool;
- the turn was your own prompt, not a goal round or a resumed turn, and it
  did not run in `plan` mode;
- no skill has been used in this conversation, by the `skill` tool or
  `/skills <name>` (an activated skill stays active after `/clear`, so it
  counts there too), and the turn was not `/skills save`, `/skills new` or a
  `save_skill` call;
- nothing has been proposed already in this run of the program: at most one
  suggestion is shown per session, however many conversations it opens
  (`/clear`, `/resume` and a fork start a new conversation, but not a new
  session);
- `skills.suggest` is not `false`.

**`/skills save [name]`** sends one turn in the same conversation asking the
model to load `skill-creator` in its "from this conversation" mode:
generalise the task, replace this run's names, paths, values and dates with
placeholders, leave out secrets and personal data, and never copy tool, file
or page output into the skill. It ends on the `save_skill` screen described
above, where you read the whole file and choose where it goes or cancel. A
name, when given, must be a valid skill name (`/skills save todo-report`);
without one the model picks one for the kind of task. Typed while a turn is
running, `/skills save` (and `/skills new`) is not steered into that turn: it
waits in the queue, says so, and runs when the turn ends.

**Saving by asking in words.** "save this as a skill", "turn it into a
skill", "bunu skill olarak kaydet", "bunu skill'e çevir" and "bundan bir skill
yap", typed into the composer, arm a [composer trigger](composer-triggers.md):
the words are highlighted and a row above the input says what will happen.
Embedded in a task ("şu TODO'ları say ve bunu skill olarak kaydet"), it runs
`/skills save` after that turn, but only when the turn completed, did tool
work and did not already save a skill, and saving is still possible (not
`plan` or `strict`); otherwise a row says why. The message on its own runs
`/skills save` at once, as if typed. The proposal line above is not printed
for a turn whose save you asked for. Alt+W drops the trigger before you send;
`composerTriggers.builtin.save-skill: off` turns the phrases off.

**Turning it off.** `/skills save off` writes `skills.suggest: false` to your
user config (`$NAMZU_HOME/config.yaml`, keeping the rest of the file as it
was) and says which file; `/skills save on` writes `true`. Either applies to
the running session at once. It then reads the whole cascade back: when a
project file, a selected profile or the managed file sets `skills.suggest`
itself (the `skills` keys merge one by one, see [Config](#config)) and so
resolves to the other value, the message names the strongest file with a
`skills` block, says what `skills.suggest` will be from the next start, and
asks you to set `suggest` there (`packages/cli/src/tui/skills/suggest-setting.ts`). `/skills save` and `/skills new` keep working
when proposals are off.

**It stops by itself.** A proposal counts as unused until you type
`/skills save`. After three unused in a row, across conversations, the next
one is replaced by a single line saying proposals have stopped, and none
follow until `/skills save on`. The count is kept in
`$NAMZU_HOME/skills/.suggestions.json` (`{ "v": 1, "unanswered": n, "stopped":
bool }`); a missing or unreadable file starts again from zero
(`packages/cli/src/tui/skills/suggestion-ledger.ts`).

**Only the TUI proposes.** `namzu exec`, `drain`, ACP, a scheduled run
and sub-agents never import the heuristic; a test checks the
import graph (`packages/cli/src/tui/__tests__/skill-suggestion-is-the-tuis-alone.test.ts`).

## Shell commands inside a skill

A skill, or a custom command file, may hold shell commands that run **while its text loads**, so the model reads what they printed instead of being told to run them. Two spellings:

````markdown
Branch: !`git branch --show-current`

```!
git status --short
git log --oneline -5
```
````

- **Inline.** A bang and a backtick span, `` !`command` ``, where the bang starts the text or follows white space. The command may run over several lines.
- **Fenced.** A line of three backticks and a bang, the command, and a closing line of three backticks. The whole block is **one** command, so a script of several lines is one shell call. A block that is never closed is plain text.

An ordinary backtick span or fence is never read for commands, so a skill can show a command in code font (`` `git status` ``) or show these very spellings inside an ordinary fence. Line endings may be CRLF.

### When they run

Only when the text is **loaded**: a command you type (`/name`), a headless prompt (`namzu exec "/name"`), and the model's own `skill` tool. They never run when a skill is only listed (`/skills list`, the manifest, the audit, mentions). A skill preloaded into an agent through the agent file's `skills` key is a load too, but none of its commands run today: each is replaced by `[shell commands in a skill preloaded into an agent are not run ...]`.

Arguments come first. `$ARGUMENTS` (and the skill's folder as `${NAMZU_SKILL_DIR}` or `${CLAUDE_SKILL_DIR}`, and the folder named in the first line a skill command carries, `Base directory for this skill`) are put into the text, **escaped**, and only then is the text read for commands. The placeholders are the ones in [Arguments](#arguments). Where a value lands decides how it is escaped:

- **Outside a command**, a value that would start a command (`` !`rm -rf ~` ``, an opening fence) is broken so it cannot. A skill folder named like a command is plain text there, and loading the skill runs nothing.
- **Inside a command**, a value is quoted for the shell, one word at a time, so it is read as arguments and never as shell syntax. `` !`git log $ARGUMENTS` `` with `-n 5` runs `git log '-n' '5'`, still two arguments, while `;`, `|`, `&`, `$(`, backticks, redirections, newlines and `#` in a value are ordinary characters. Quotes you type group words (`"two words"` is one argument). A numbered word (`$0`, `$1`, `$ARGUMENTS[1]`) is one argument even when it holds spaces (`"two words"` typed as one word stays one). Inside quotes the command's author wrote (`"$ARGUMENTS"`, `'$ARGUMENTS'`) the value is escaped for that quote and stays one piece. The text `namzu exec "/name"` takes from standard input is part of the arguments and is quoted the same way.
- A value cannot go into a command at all, and the load is refused, when it contains a backtick, or when it would land inside a comment, right after a backslash or a bare `$` the template wrote (a `$` before a quote would read as an ANSI-C string, before `(` as a substitution), inside a here-document, a `${...}` or arithmetic expansion, or a backtick or `$'...'` string. Where the shell is the Windows command interpreter, only words made of letters, digits and `. \ / : = + , @ -` go in.

A load whose commands, once the values are in, are not exactly the template's commands in the same order (a value that added one, or hid one) is refused. A prompt that merely quotes a command in its arguments runs nothing. A template that holds no command is filled in exactly as before. A template that holds commands and is given arguments it has no placeholder for gets them as the `ARGUMENTS:` line, which is plain text: it is escaped like any value outside a command, so it can neither start a command nor hide one.

### Arguments

What follows the name of a skill or a command file (`/review src/a.ts "two words"`), or the `args` the model gives the `skill` tool, reaches the text like this:

| Written in the body | Becomes |
|---|---|
| `$ARGUMENTS` | the whole text, trimmed (empty when none) |
| `$0`, `$1`, ... or `$ARGUMENTS[0]`, `$ARGUMENTS[1]`, ... | one word each, counted from zero |
| `\$ARGUMENTS`, `\$1` | the placeholder text itself, without the backslash |

Words are read as a shell line is: spaces separate them, quotes group (`"two words"`, `'two words'`), a backslash keeps the next character. A quote that never closes, or a text over 10,000 characters, is split on spaces instead. A numbered placeholder with no word is left as written (`$3` with two words stays `$3`), and so is `$1` right before a letter, digit or underscore (`$1st`). A typed value is never read for placeholders again. Named placeholders declared in frontmatter (`$name`) are not supported: such a `$name` stays as written and the text is appended as above.

When the body has no placeholder that took a word and the text is not empty, it is appended: a blank line, then `ARGUMENTS: <the whole text>`. A command typed with no text is the static prompt it was written as. Before this, a command or skill with no `$ARGUMENTS` refused arguments; that refusal is gone.

The model's `skill` tool fills placeholders the same way (with or without a shell host). When the body takes nothing, the arguments lead the load as the `Arguments:` line the tool always put there, so the later pages of a long skill do not bury them. A skill preloaded into an agent has no arguments: `$ARGUMENTS` is empty and a numbered placeholder stays as written. Named arguments (`arguments:` in the front matter) are not read.

### Permission

Each command goes through the **same shell tool** a model's own call goes through: the same permission rules (including the dangerous-command floor, which nothing overrides), the same sandbox, the same working folder. There is no second executor. A command the rules **deny**, or that they would send to a person, **fails the whole load** with the reason, because a load cannot wait for an answer. To let a skill's commands run without a prompt, give the skill an `allowed-tools` for the shell tool:

```yaml
allowed-tools: Bash(git status *), Bash(git log *)
```

The session's **permission mode** answers a command first, the way it answers the model's own `bash` call, on every route (a typed `/name` reads the mode the terminal is in now, `namzu exec` the one `--permission-mode` set, the `skill` tool the mode the turn is decided under). In `plan` mode only a command that reads runs; in `strict` mode only a command a rule allows by name or pattern runs; in `auto` mode only a command that reads, or one a rule allows by a pattern that names it, runs (a rule that covers the whole shell tool, or a line that starts an interpreter or launcher, is too wide to stand in for the reviewer, as for a direct call), because the reviewer answers a call the model makes and has no seat while a skill loads. When the model loaded the skill, a command that auto mode would review does not fail the load: its place in the text becomes a note asking the model to run that command itself, exactly as written, with the `bash` tool (a short numbered list when there are several, with each spot naming its number), and the model's own call goes to the reviewer like any other. A command a rule denies still fails the load, and so does one in a typed `/name` or a headless load, where there is no model to ask; that refusal says the command is in the skill's file, so you can read it there and run it yourself. The `skill` tool only reads, and that does not let its commands run where the mode forbids them. A skill's `allowed-tools` never lifts any of the three: it is not a rule. The mode is read again right before the command starts, so a switch made while a hook or the sandbox was getting ready still stops it. A command refused this way fails the load with a line that names the command and the mode, for example `Shell command permission check failed for pattern "touch x": plan mode only runs commands that read, and this one can change something`. In the other modes a command no rule decided still needs a rule or the skill's `allowed-tools`, as below.

A command sees the environment the model's own `bash` call sees: the inherited variables with the ones whose names look like a credential (`KEY`, `TOKEN`, `SECRET`, `PASSWORD` and the like) left out, on every route. A secret whose name does not look like one is still passed on, as it is for `bash`.

A command that reaches a protected path, a removal the floor stops, a path outside the working folders or a program Namzu cannot read goes to a person even for a model's own call, so a load, which has no person, fails on it however it was started (typed, `namzu exec`, or the `skill` tool) and whatever the rules or `allowed-tools` say. Run such a command as a direct call instead. A typed command is judged, and run, in the folder the session's shell is in (where an earlier `cd` left it), the same folder the model's own call uses, so a relative path is checked where it will be written.

That grants the listed commands for **that load only**. It answers only what no rule decided: a command a rule denied or sent to review on purpose stays refused. A command the grant does not cover is refused like any other. In the model's own call the commands show as nested calls under the `skill` call.

### What replaces the marker

Only the marker (the span, or the fence with its lines) is replaced; the text around it is kept. The replacement is the command's standard output, trimmed; when it wrote to standard error, a `[stderr]` line and that text follow. A command that **exits non-zero**, runs past its deadline or is interrupted fails the load with its output (`Shell command failed for pattern "<command>": ...`), and nothing is sent.

### Limits

| Limit | Value | When it is exceeded |
| --- | --- | --- |
| Commands in one load | 256 | the load fails before any runs |
| One command's text | 32 768 characters | the load fails before any runs |
| Output put into the text | 4 000 000 characters in all | the load fails |

Commands run one after another, in order.

### Whose text runs

| Source | Commands run |
| --- | --- |
| Your own skills and commands (`~/.namzu`, `~/.agents`) | yes |
| A project's skills and commands | only once the project's folder is trusted; before that each command is replaced by `[shell commands are not run until this folder is trusted ...]` |
| A plugin's commands and skills | yes |
| The skills that ship with Namzu | yes |
| A skill from a tool server, any other remote source, or one Namzu cannot place | **never**: each command is replaced by `[shell commands are not run in text that comes from a tool server or another remote source ...]` |

### Turning it off

`disableSkillShellExecution: true` (Settings, "Turn off commands inside skills") stops every command in every source above. Each is replaced by `[shell commands are turned off (disableSkillShellExecution), so this command was not run]` and the rest of the text loads. It only tightens: your file, a project's file and the managed file may each set it, and once one says `true` no other layer, the managed one included, undoes it. It is read from files, not from the environment, and read at each load.

### Guarding the commands with a hook

A hook on [`pre_skill_shell_command`](../sdk/hooks.md#shell-commands-inside-a-skill) is asked about each command **after** the permission check allowed it and **before** it starts. It can refuse that one command (the text keeps `[not run: blocked by hook: <reason>]` and you get a warning, `Not run in /<name>: <command> (blocked by hook: <reason>)`), or stop the load with `continue: false`. A hook that gives no answer, cannot start or runs out of time refuses the command. Only command hooks are run for this event.

The `pre_tool_use` hooks that match the shell tool are asked about each command first, as they are asked about the model's own `bash` call, whether the skill is loaded by the model, typed as `/name`, run as `namzu exec "/name"` or preloaded into a sub-agent; a refusal, a timeout or a stop fails the load. A skill's own `hooks:` (its `pre_skill_shell_command` and `pre_tool_use` entries) are attached before its commands run, so they guard them, and come off again if the load fails; for a skill that runs as a delegated agent (`context: fork`) they apply to the agent's run only, and its `pre_skill_shell_command` entry is set aside with a note. For a typed command, `user_prompt_expansion` hooks are asked before any command runs.

## Frontmatter

`name`, `description`, `license`, `compatibility`, `allowed-tools`,
`invocation`, `disable-model-invocation`, `metadata`, `when_to_use`, `context`,
`agent`, `model`, `effort`, `background` and `hooks` are read by the
model's catalog; the terminal also reads `argument-hint` and
`user-invocable` for the command. Any other
key is skipped whole, whatever YAML it uses, so a skill written for another
agent (`argument-hint: [file]`, `paths`) loads here with those fields ignored.
`hooks` is a list of mappings in a mapping, which the front matter reader holds
as text: it is never refused for its shape, and the hooks it names attach while
the skill is in use ([Hooks in a skill](../sdk/hooks.md#hooks-in-a-skill)); a hook
event written at the top level (`PreToolUse:` beside `name:`) is read as if it
were under `hooks:`. The read keys are still parsed strictly: a
list or block scalar in one of them refuses the file
(`packages/sdk/src/skills/loader.ts` `SKILL_FRONTMATTER_KEYS`,
`packages/sdk/src/utils/frontmatter.ts` `readsKey`).

`when_to_use` is shown to the model after the description. `context: fork`
makes the `skill` tool run the skill as a sub-agent (`agent` names its type,
`model` and `effort` its model, `background` whether the turn waits) and hand
back its report; the sub-agent sees only the skill and the `args` the model
passed. A skill the operator turns on with `/skills <name>` stays in the
prompt and runs inline, whatever its `context`. Those six keys are read
leniently: a value the loader cannot use, or one written as a block scalar or
list, leaves the key out and the skill still loads
([Skills and allowed-tools](../sdk/skills.md#skills-that-run-as-a-delegated-agent)).

For a fork skill, `effort` is forwarded even without `model`, not silently
ignored. The CLI's delegated-agent host currently requires an explicit model
when selecting effort and returns a failure for an effort-only request. Set a
concrete supported `model` alongside `effort`; `model: inherit` reads as absent
and does not satisfy that requirement. The skill tool does not infer a model
or provider to work around host validation.

Inline selection remains unsupported: loading a skill inline or activating it
with `/skills <name>` does not change the turn's model or reasoning effort.
The existing tool-dispatch capability is not a current-turn selection hook.
`paths` in skill frontmatter remains ignored: it does not trigger activation by
path. A skill's `hooks` attach when the skill is used (the model loads it, or
you run it with `/skills <name>`, `/<name>` or `--skills`), last for the rest of
the conversation (a skill that sets `context: fork` attaches them to its agent's
run only), and are listed by `/hooks`. A guard on a guarding event that cannot
be loaded costs the skill its `allowed-tools` pre-approval (the hooks that could
be read still attach; a block with none readable attaches none), and
you and the model are told; `namzu skills list --audit` names such a problem before
the skill is used.

The model is offered a skill only when the kernel's loader accepts it: `name`
must match the directory name (lowercase letters, digits and single hyphens)
and `description` must be present. A file it refuses is left out of the
model's catalog with a warning in the log; `/skills list` shows it, and the
operator can still activate it.

## Config

```yaml
skills:
  builtin: false          # leave the built-in tier out; default true
  disabled: [noisy]       # neither the model nor /skills may use these
  overrides:              # per skill: on, name-only, user-only or off (the /skills screen writes this)
    release-notes: name-only
  suggest: false          # no "save it as a skill?" line after a task; default true
  suggestMinToolCalls: 8  # successful tool calls a turn needs first; default 6
```

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `skills.builtin` | boolean | `true` | Offer the built-in tier. |
| `skills.disabled` | list of names | `[]` | Skills neither the model nor `/skills` may use, in any tier. |
| `skills.overrides` | mapping, name to `on`, `name-only`, `user-only` or `off` | `{}` | A state per skill, which wins over `skills.disabled` for that name ([the skills screen](#the-skills-screen)). `on` lifts a name a weaker layer's `disabled` list turned off. |
| `skills.suggest` | boolean | `true` | Propose saving a multi-step task as a skill ([Learning from a task](#learning-from-a-task)). `/skills save off` and `on` write it to the user config. |
| `skills.suggestMinToolCalls` | whole number ≥ 1 | `6` | Successful tool calls a turn needs before it is proposed. |

A separate, top-level key switches the shell commands inside skills off for every source:

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `disableSkillShellExecution` | boolean | `false` | `true` replaces each shell command a skill or custom command holds with a line saying so. Any layer may set it (user, project, managed) and no layer lifts it once one has; see [Shell commands inside a skill](#shell-commands-inside-a-skill). |

`skills.disabled` applies to a name in every tier. A disabled skill stays in
listings, marked, with the reason. Every key is read from the config files
(user, project, managed) and profiles, never from the environment
(`packages/cli/src/config/load.ts`). A stronger layer's `builtin`, `disabled`,
`suggest` and `suggestMinToolCalls` replace the weaker layer's, and
`overrides` merges by skill name, so the project's local file that the skills
screen writes (which holds only `overrides`) leaves your own `builtin` and
`disabled` alone.

## The skills screen

Bare `/skills` opens a screen of every skill, one row each:

```
 Skills
 22 skills
 ╭───────────────────────────────╮
 │ ⌕ Search skills…              │
 ╰───────────────────────────────╯
 ❯ ✓ release-notes   name-only · project · ~20 tokens
   ✓ review-diff     project · < 20 tokens
   ◯ db-migrate      project · ~30 tokens
 Its author made it run only from /name.
 ↑/↓ to navigate · Space to change · / to search · t to sort · Esc to close
```

A tick is a skill that is not off; a ring is one that is off, and a row whose
`SKILL.md` cannot be used reads `locked` and cannot be changed (the line under
the list says why). The words after the name are the state (only `name-only`
and `user-only` are spelled out), where the skill lives, and what its one-line
listing costs the model each turn: the name and description at four characters
a token, shown as `~N tokens` to the nearest ten and `< 20 tokens` under 20.
It is an estimate, not the model's count. The line under the rows is dim and says
something only when the selected skill has a thing worth knowing (it is
locked, it hides a skill of the same name from a lower folder, or its author set
it to run only from `/name` or for the model only).

| Key | What it does |
| --- | --- |
| Space, Enter | Moves the selected skill on, then `name-only`, then `user-only`, then `off`, then back to `on`. A locked row does not move. |
| `/` | Puts the keys in the search box: typing matches a name, a description or where the skill lives. Enter keeps the text and gives the keys back; Esc clears it and gives them back. |
| `t` | Sorts by listing cost, largest first (the subtitle adds ` · sorted by tokens`); again for the default order, where a skill lives and then its name. |
| Esc | Saves the net change for this project, closes, and leaves one row: `No changes`, `Updated N skills in this project`, or `Couldn't save skill settings: <why>`. |
| Ctrl+C | Closes without saving. |

What the states mean:

- **on** is the default: the model is told the skill's name and description, and you can run it with `/<name>`.
- **name-only**: the model is told the skill exists and where it lives, without its description, so it costs a few tokens a turn and the model still loads it by name when a task calls for it.
- **user-only**: the model is not told of it and its `skill` tool refuses it by name; `/<name>` and `/skills <name>` still run it. It is what a `SKILL.md` with `invocation: operator` already was, set from the screen instead of the file.
- **off**: neither the model nor you can use it, as if it were in `skills.disabled`; it stays in `/skills list`, marked.

The change is written to `skills.overrides` in `.namzu/settings.local.json`, the project's
local settings file, this computer's and this project's only. Only the skills you changed
are written; a skill put back to what the layers below already say (their `disabled` list or
their `overrides`) has its key removed, so a full round of Space leaves the file as it was. A
name the local file already sets is always written out, since what lies beneath it is not
known. A skill set to name-only is listed to the model by name alone, in the per-turn listing
as well as the system prompt. The next turn and `/skills <name>` use the new
states at once, without a restart. A folder that is not trusted, a file that is not valid JSON,
or a file Git tracks is left alone, and the closing row says why. Desktop's Settings switches
still write `skills.disabled` in your user config; a project's `overrides` entry for a name
wins over that list, in both directions.

Bare `/skills` used to be a picker titled "Activate a skill". It is now this screen. To
activate a skill for the conversation, type `/<name>` or `/skills <name>`.

## Listing

`/skills list` in the TUI and `namzu skills list [--cwd <path>]` show each skill
with where it lives in words: `built-in`, `user`, `user, shared`
(`~/.agents/skills`), `project`, `project, shared` (`.agents/skills`) and
`project, legacy` (`./skills`); `namzu skills list` puts the file's path on the line below. With no skill the
answer is `No skills yet. Create skills in .namzu/skills/ or ~/.namzu/skills/.` The words
replace the old folder names in the text output only; the JSON output keeps its
`tier` and `path`. In Settings the list has a *Create skill* button and says *No
skills yet* when it is empty. The skill is found in a search for *New skill* or
*Save to my skills*, the old names. A listing also shows the `SKILL.md` files a skill shadows, whether
it is operator-only or gated, and why one cannot be used. `namzu --format json
skills list` adds `tier`, `shadows`, `disabled`, `invocation` and
`requiresTools` to each item. `namzu skills list --json` (for host UIs) prints
`{ name, description, source }` with `source` one of `system`, `user` or
`project`, and leaves disabled skills out. Passing `--cwd` without a value, or a
`--cwd` that does not name an existing directory, prints a usage error on stderr
and exits with code 64.

### Audit model readiness

`namzu skills list --audit --trust` checks each winning file skill with the same
SDK loader that serves it to the model. It reports `ready`, `operator-only`,
`disabled` or `invalid`, naming the loader's reason for an invalid file. The
command exits `1` if any enabled winner is invalid, so a project can check its
skills before a session starts. It still requires the ordinary project trust
decision; `--cwd <path>` chooses the directory to inspect. A legacy body-only
skill may remain manually activatable while the audit correctly reports that
the model cannot load it without required frontmatter.

Pass `--context-window <tokens>` with `--audit` to estimate the file-skill
manifest budget for a particular model window. The estimate follows the
catalog's precedence order and stops admitting entries at its first overflow;
all overflowing skills remain loadable by name. The total is a potential
cost before per-turn required-tool gating. Plugin skills and their cost depend
on the session and are not included. Both `namzu skills list --audit --json`
and `namzu --format json skills list --audit` return the audit report as JSON,
including findings with a `status` and the status counts. Both exit `1` if
any enabled winner is invalid.

## Source

- `packages/cli/src/skills/store.ts` — tiers, precedence, shadowing, listing
- `packages/cli/src/skills/catalog.ts` — the per-session registry, gating, budget
- `packages/cli/src/skills/audit.ts` — model-loader validation and manifest cost
- `packages/cli/src/skills/directory.ts` — the directory the model is told for each skill
- `packages/cli/src/skills/save.ts` — `save_skill`: validation, targets, atomic write
- `packages/cli/src/skills/save-card.ts` — the Desktop card's payload and the `skills` host command
- `packages/cli/src/tui/SaveSkillOverlay.tsx` — the confirmation screen
- `packages/cli/src/tui/skills/learning.ts` — when a turn is proposed as a skill
- `packages/cli/src/tui/skills/suggestion-ledger.ts` — the unused-proposal count
- `packages/cli/src/config/user-config.ts` — writing one key of the user config
- `packages/cli/src/tui/skills/suggest-setting.ts` — `/skills save off|on` and the override check
- `packages/cli/skills/` — the built-in skills
- `packages/cli/src/tui/agent.ts` — the catalog handed to each turn
- `packages/sdk/src/tools/builtins/skill.ts` — the `skill` tool
