---
type: Reference
title: The composer prefixes
description: What a line starting with `!` or `#` does in the CLI's composer — a command run on the host without the model, or a note remembered — what `@path` attaches (quoted paths, any script, line ranges), and what the model learns of either.
resource: packages/cli/src/tui/shell-escape.ts
tags: [cli, composer, shell, memory]
status: stable
generated: { by: human:bahadirarda, at: 2026-09-02T00:00:00Z }
---

# The composer prefixes

Two first characters make a line something other than a prompt — in a line
you type, or in a [loop you made](session-loops.md). A loop the model made
is always sent as a prompt, so its `!` and `#` lines never run or remember
anything ([The model's version](session-loops.md#the-models-version)).

## `!command` — the operator's own shell

`!ls -la` runs `ls -la` on the host, in the session's working directory, with the operator's environment and authority. It is not the model's `bash` tool: the command is not a tool call, the authorization gate is not consulted, and the command does not enter the sandbox. The operator typing a command is the operator, not a tool call, and the gate exists to review the model.

### Shell mode: the box while you type it

Typing `!` as the first character of an empty message box (or pasting text that begins with `!`) puts the box in shell mode before anything is sent. The `!` is not kept in the text; it becomes the mark at the start of the line, in bold, in place of `❯`. Both rules of the box take Namzu's green, the placeholder goes away, and a row under the lower rule reads `! runs a shell command · Backspace or Esc to leave`. A `!` typed anywhere else, or after other text, is an ordinary character. A plain text box (a message to a child conversation) has no shell mode.

- **Leave.** Backspace on an empty shell line, or Esc (which keeps what was typed and makes it a prompt). Sending a line, or clearing the draft with Esc twice, also ends it.
- **Send.** Enter sends the line as `!` plus the text, so the run described below is unchanged. An empty shell line sends nothing.
- **Slash commands.** `/` at the start of a shell line is part of the command (a path), so the command menu and `/model` or `/effort` hints do not appear; `@path` completion still works.
- **History.** A shell line is stored with its `!`, in the same history as prompts. Up on one brings it back in shell mode without the `!`; Up onto a prompt brings the box back to a prompt. Ctrl+R finds both kinds.
- **Colour.** The shell colour is the theme's green (`accent.shellMode`): the same green in the default dark and light themes, the terminal's own green in the two 16-colour themes, and the blue accent in the two colour-blind themes, which avoid green. The bold `!` and the hint row say the same thing without colour.

What the operator sees: their line, then a row `ls -la finished (exit 0)` with the output under it. While the command runs the row shows `…` and the footer says `esc to interrupt`; a non-zero exit or a kill shows `✗`.

What the model sees: when the command ends, the command, its output and how it ended become one message in the conversation, as `<shell-input>`, `<shell-output>` and `<shell-exit>` parts (stdout and stderr together, the exit as `exit 0`, `exit 3` or `killed after 60s`). The whole message stays within 8,000 characters: a command is shortened past 1,000, and the output takes the rest with a note. Because it is a message it is in every later request and comes back on a resume, so a follow-up such as "what files did you see?" is answered from it. The output is an observation, not a new instruction or a shell command the model may repeat: the message is recorded as host context (the runtime-context kind `host-observation`, marked with the key `operator-shell`), not as words you typed, so it never counts as your instruction (for a permission decision, a token target or a memory lookup), never names the conversation, and `@name` inside the output reads no file. An older engine of the same data epoch reads such a conversation and writes it back unchanged, as host context, since the mark is a key and not a new kind. Angle-bracket text in the output that looks like one of the tags is defused, whatever its case or spacing.

The model answers it by itself, like a message you sent, unless the setting `tui.respondToShellCommands` is `false` (Settings, Terminal, "Reply to shell commands"; on by default). With the setting off the output is not lost: it goes to the model as context with your next message.

- **Stopping it.** Esc or Ctrl+C stops a running `!` command. Its row says `sleep 5 was stopped` and no reply follows; messages typed meanwhile stay queued. A command that ran past its 60 seconds still gets its reply.
- **While it runs.** A message typed while the command runs waits for it; when it ends, the command is answered first, then the message.
- **During a reply.** A `!` command typed while a reply is being written waits as itself (the queue shows `!command`), runs when the reply ends, and then its reply follows.
- **On a resume.** The conversation comes back with the line you typed (`!ls -la`) and the command's row with its output, as they were drawn live, never the tags. Up in the box brings back `!ls -la` as typed. A `!` line never names the conversation.

The prefix has the same operator authority in auto mode: it is not sent through
the model's permission classifier. A model-authored `!` line does not enter this
operator execution path.

The line runs in the shell the model's own `bash` tool runs in, so it behaves the same typed after `!` as when the model runs it: bash where the machine has it (`NAMZU_BASH_SHELL` names another), `/bin/sh` where it does not, and on Windows Git Bash, or the platform command shell (normally CMD) without it. Shell syntax follows that interpreter. The command has no keyboard: it cannot answer a prompt, so something that asks for a password or an interactive sign-in belongs in another terminal. A session with a person typing at it tells the model about the prefix, so a command the person has to run themselves comes as one exact line with a note that `!` before it runs it here. The shared host runner decodes split UTF-8 output, refuses a signal already aborted before launch, and retains process-start errors in the transcript.

Bounds: a command that has not ended after 60 seconds is stopped with its owned process tree, and the row says `killed after 60s`. Output is cut at 20,000 characters for the transcript and 8,000 for the model. The host runner also stops a command once either stream exceeds 80,000 bytes, keeping memory bounded; the row marks the truncated output.

## `#note` — remember

`#always run tests with pnpm` saves the note as a typed `project` memory — one Markdown file in this project's stored memory — exactly as `/memory add <text>` does, and the row names the file. The next turn's prompt lists it in the stored-memory index. `/memory --user add <text>` remembers something for every project. See [Memory](memory.md). A `#` with nothing after it is sent as a prompt.

## `@path` — attach a file

`@src/auth.ts` anywhere in a message sends that file's text with it as a `<file>` block; the message you see keeps the readable `@path`. Only regular files resolving inside the working directory are read. Reads use chunks of at most 16 KiB, not a whole-file allocation, and stop at the file size observed when opened even if it grows. Missing, replaced or unreadable paths stay plain text. Resuming or restoring a conversation with `/rewind` shows the attachment count beside the prompt, just as when it was sent. The file contents stay available to the model and are omitted from the transcript, Markdown export, and Desktop history.

File expansion attempts at most 32 distinct file/range mentions per message. Each file contributes at most 60,000 characters; the message has a 240,000-character file-content budget (plus truncation markers and block labels). Scanning stops at 8 MiB per file and 16 MiB across the message, including bytes skipped to reach a line range. Later mentions beyond those budgets stay plain text. These limits do not change the working-directory boundary or grant access outside it.

- **Names.** Letters, digits and combining marks of any script, and `_ - . / \ ( ) [ ] ~ :` may stand bare. A path with anything else, a space included, is written in quotes: `@"my docs/notes v2.md"`. Completion offers the files git lists (tracked and not ignored) and writes the quotes for you when the name needs them.
- **Lines.** `@file.ts#L10-20` sends lines 10 to 20 inclusive and `#L7` sends line 7; the block says `lines="10-20"`. The 60,000-character cap applies to the lines sent. Preceding lines are scanned without retaining them; a range is reachable only within the byte-scan budgets above. If its first line is not reached, the mention stays plain text. A range written backwards sends the whole file.
- **Trailing punctuation.** A sentence's `,` `.` `;` `:` `!` `?`, and a `)` or `]` with no opener in the token, are not part of the name: `(see @a.ts)` mentions `a.ts`.

### Agents and tool-server resources

The same `@` list also offers the sub-agents a session can hand work to and the resources its connected tool servers publish, with a short description beside each.

- **Agents.** `@"reviewer (agent)"` (or `@agent-reviewer`) names a sub-agent: `explore`, `plan` and every agent defined in `.namzu/agents/` or `~/.namzu/agents/`. Nothing is inlined; the message carries a short `<mentioned-agent>` note that tells the model to give the fitting part of the request to that agent. A name that is not a known agent stays a file path.
- **Resources.** `@"docs:docs://guide"` names a resource a connected tool server published (`server:address`). The text is read when the message starts a turn and sent as a block marked with a fresh marker and a line saying it came from the tool server, to be read as information. The server's allow and deny lists apply, only an address the server listed is read, a server set to ask for approval before use is left out of the list, a resource is cut at 60,000 characters, and one that cannot be read is left out without stopping the message. A message sent while a turn is already running leaves the mention as written.

Not available: resource templates (`@server:template/{id}` with completion of its values), a configurable file-suggestion command, and a setting to include ignored files.

## Neither is read for composer triggers

A line whose first character, after any leading spaces, is `/`, `!` or `#` is
a command, so the composer never reads it for [composer
triggers](composer-triggers.md): `!echo hypermode` runs `echo hypermode` and
arms nothing.
