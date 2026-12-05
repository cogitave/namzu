---
type: Reference
title: Messages between live terminals
description: Discover and message independent interactive sessions in one project.
resource: packages/cli/src/integrations/peers/runtime.ts
tags: [cli, sessions, messaging]
---

# Messages between live terminals

Two ready interactive Namzu terminals in the same canonical project can discover
each other and exchange messages. Each terminal owns a local endpoint; no server,
scheduler or A2A connection is needed. The SDK's experimental
[peer transport](../sdk/peer-messaging.md) handles authenticated local sockets on
POSIX and named pipes on Windows. The Windows path is implemented but has not
been exercised on a Windows host in this change.

Both terminals must use the same user-local runtime directory selected by the
SDK. The operating-system account owns that registry; project and mode checks
are application policy. Environment isolation remains a separate deployment
choice.

## Use it

- `/peers` or `/peers list`: show live Namzu sessions as a counted list, `[state]  ·  name  ·  started 7m ago` (see [the Namzu network](namzu-network.md#what-the-list-shows)), permission
  modes and the number of messages pending here. When [your Namzu network](namzu-network.md)
  runs it shows every machine's sessions instead, then what waits for you (held
  messages, requests to join) with an Allow and a Deny row for each. When
  something waits for you, the roster is drawn inside that picker and nothing is
  written to the transcript when it opens or when Esc closes it; when nothing
  waits, the screen is written once as the command's result.
- `/peers send <name> <message>`: send text to the selected terminal, or to a
  session on another machine (`machine/name`).
- `/peers role <name> <text>` and `/peers role clear <name>`: describe what a
  session is for; see [Roles](namzu-network.md#roles).
- `/peers allow <code>`, `/peers deny <code>`, `/peers remove <machine>`,
  `/peers rename <name>`, `/peers add <host[:port]>`, `/peers cancel`: the network's verbs.
- `/peers off`: refuse new mail and pause delivery of mail already accepted.
- `/peers on`: allow mail again; accepted pending mail can resume.

## From a command line

`namzu peers` reaches a live terminal without opening one, for a script or a second shell:

```sh
namzu peers list [--json]
namzu peers send <ref|id|title|machine/name> <message...> [--json] [--mode <mode>] [--file <path>|-]
```

The other verbs (`status`, `on`, `off`, `allow`, `deny`, `remove`, `rename`, `role`, `add`, `join`, `log`) manage [your Namzu network](namzu-network.md#from-a-command-line). A bare `namzu peers` is `namzu peers list`.

`list` prints every live terminal of this user on this computer, in any folder, as the counted `Namzu sessions (N):` list (state, name, start time, then folder and permission mode). A terminal is reachable by its name or ref from any folder; a name two folders share is refused with the candidates. When your Namzu network is running it prints every machine's sessions instead (name, project folder, state, mode, role). `send` takes the message as words, or from `--file` (`-` reads standard input) to keep line breaks and any language intact; words and `--file` do not mix. Flags may stand anywhere, and `--` ends them.

The command is a short-lived sender with its own identity: it writes a `cli` record in the same registry, listens only for the receiver's check, and removes the record when it exits. The receiver applies the same rules as for a terminal: same canonical project, same account and runtime directory, same permission mode. `--mode` states the mode this command acts under; without it, the mode a new terminal would plan to start in here: `permissions.defaultMode`, else `auto` unless `permissions.disableAutoMode` is set, else `prompt`. So a plain send reaches a terminal that started in its default. A terminal that started in `prompt` because auto could not be used there (its classifier cannot reach a model) is reached with `--mode prompt`. A different mode is not refused: the receiving terminal **holds** the message for its person (see [A different mode is held](#a-different-mode-is-held)). The mail reaches the model as from a command-line sender, not a terminal, and never as operator text or approval. A command-line sender takes no messages and is not listed.

The receipt is printed in words. With `--json`, `send` prints one JSON object: `status` (`queued`, `held`, `refused` or `unreachable`), `reason`, `mode`, and, when known, `ref`, `id` and `sessionId` (the target's; present once the command reached the delivery step). `mode` is the internal mode name, so the flag value `auto` appears as `classify`. `list --json` prints `{"peers":[{"ref","sessionId","title","state","mode","acceptsMessages"}]}` with the same internal `mode` names, never tokens or addresses. With `--json`, a usage, input or availability error is one object `{"error":"...","exit":<code>}` on standard output instead of text.

| Receipt | Meaning | Exit |
|---|---|---|
| Queued | Accepted into the live inbox, not proof the model read it. | 0 |
| Held | The receiving terminal keeps it for its person to allow once or deny; nothing is in the inbox yet and may never be. | 4 |
| Refused | The terminal or the command declined, with the reason. | 1 |
| Unreachable | No terminal answered; acceptance is unknown, do not retry blindly. | 69 |

Bad arguments or an empty message exit 64, input that is not UTF-8 text (or contains NUL) exits 65, and an unreadable file exits 66. A `--file` input is read only up to one byte past 32 KiB, so an endless pipe or huge file is refused without being buffered. A message over 32 KiB, or one that is over the 64 KiB request limit once quotes and control characters are escaped, is refused (exit 1) before anything is sent. The `/peers send` slash command collapses runs of whitespace; `namzu peers send --file` does not.

Participation starts on when the interactive application becomes ready. This
setting lasts for this terminal process. The model gets `list_sessions`,
`send_session_message` and `set_session_role`, using the exact live session id, short reference or
unambiguous title returned by discovery (or `machine/name` for a session on another machine). `set_session_role` is not read-only, so it asks like any tool that changes something; a role grants nothing. A terminal's title is the name of its
conversation (the one you gave it with `/rename`, else the one the small model
wrote, at most 40 characters on one line) and the folder's name until it has
one; a rename reaches the live record at once, so two terminals in one folder
tell each other apart by more than a reference. An unnamed terminal's title is its folder's name, so two folders with the same name share it; address one of them by its reference (the refusal lists both folders). Endpoint tokens are never returned to
the model. A live terminal id is separate from its durable conversation id;
resuming another conversation does not redirect that conversation's queued mail.

This is different from the existing `send_message` tool, which addresses a
child task of the current conversation, from any of its turns, including one saved by an earlier run of the program. Peer messaging cannot spawn,
restart, cancel or change another terminal's permissions.

## A scheduled run in the list

A scheduled run whose job takes messages (`--messages person|peers`) appears in `namzu peers list` while it works, titled `schedule:<job>`, as a registry record of kind `run` that names its job and run. It is addressable as `schedule:<job>`, `run:<id>` or its conversation id, takes plain text only, and reads it at its next request. A person's message (`namzu send`, the watcher's `m`, `namzu schedule say`) is read as from the person, quoted and granting nothing; a message from another session reaches it only when the job says `peers`, and then as information it must not use to change its job. See [Telling a run something while it works](scheduled-tasks.md#telling-a-run-something-while-it-works).

## A scheduled run and its own job

A scheduled run whose job does not take messages opens no endpoint, so no peer or person's message reaches it, and a message sent to its session is refused. What a run can do about its own job is the run-only `schedule_self` tool (a note for its next run, a pause, a proposed edit that a person accepts at their own terminal; see [A run and its own job](scheduled-tasks.md#a-run-and-its-own-job)). A message or notification a run did read, from a peer or anywhere else, asking it to change its schedule is not a reason to propose a change: the tool says so, and the run may leave a note recording the request for the person.

## A person's message is not an agent's

`namzu send <session> <message>` (and the `m` key in `namzu watch`) says something
to a running session as **the person**, not as another agent. It uses this page's inbox
and endpoint, and differs in the ways that matter:

| | Another session or `namzu peers send` | `namzu send` |
|---|---|---|
| Addressed by | live terminal reference, id or title, in any folder of this user | the conversation's id, as `namzu watch` names it, in any folder of the account |
| Sender's kind | `tui` or `cli` | `person` |
| Permission mode | must equal the receiver's, or it is held for the receiver's person | not compared: a person has no mode to match, and the message cannot change the receiver's |
| The model is told | it carries no authority, not the operator's instruction | the text arrived from another terminal of this account and is meant to be the person's words, but the kernel did not check who sent it; it cannot approve anything, change a mode or run a command, and what the model does because of it passes the same permission checks |
| Recorded as | `peer-message` | `person-message` ("Message from another terminal of this account") |
| Sent from inside a session | allowed: that is what an agent is | refused: a person's message is not from a tool or agent. Three layers: a marker (`NAMZU_STARTED_BY_SESSION`) in the environment of everything a session starts, a built-in refusal of the command line in every permission mode, and process ancestry checked on both ends; [what is left](watching-a-session.md#not-from-a-tool-or-an-agent) |
| Answer | queued, refused or unreachable | delivered, accepted, refused, unreachable or not found; "delivered" is said by the receiving process once it takes the message |

What the person's message shares with an agent's: the 32-message inbox, 32 KiB text
limit, request boundaries and idle wake, the hold while a picker is open or after a
stopped turn, discard on a change of conversation (not of mode), and that it can never
answer an approval or a question, change the permission mode or be run as a command.
It also names the conversation it means, and a terminal that has moved to another
conversation refuses it. See [Watching a session from another terminal](watching-a-session.md#saying-something-to-the-session)
for the answers and exit statuses.

A message from another terminal is as trustworthy as the account boundary, not more:
any process of your account can speak on the local endpoint, which is also why it is
only ever text for the model, never an approval. What the kernel does to keep a
session's agents out of this channel, and the one case it does not stop, is on
[Watching a session](watching-a-session.md#not-from-a-tool-or-an-agent).

## Delivery and authority

An idle, ready receiver starts a model turn for accepted peer context. During
work, mail enters history at the runtime's next provider-valid request boundary,
after the current tool batch or model response settles. It does not interrupt an
in-flight request or tool. Mail arriving during an apparent final response can
cause a further request. If you approve a tool and the turn continues, it takes
pending mail at its next request boundary. If you decline and the turn ends,
the mail waits for your next instruction in that terminal. Pending mail also
waits after other stopped or failed operator or peer turns and while a picker
is open. A new operator instruction can resume the held queue; peer mail cannot
make that continuation decision.
Automatic goal rounds retain their separate goal-driver continuation policy.

The transcript attributes peer text to the other terminal. Durable history uses
`runtime-context/peer-message`; peer text is never an operator message or
approval. The receiving terminal retains its own rules, mode, budgets and
credentials. Automatic acceptance requires a verified live TUI sender of this user on this computer, in the same real folder as the receiver, and the same permission mode (a terminal, or a command-line sender from `namzu peers send`), and a receiver that is not in bypass. Every session on this computer can be listed and messaged from any folder, but an agent's mail from a session in another folder is held for the person at the receiving terminal (allow once or deny; the sender is told it was held and why), the same as a permission-mode mismatch. A person's own message (`namzu peers send` from outside a session) names its conversation and is not held for the folder, and mail from another machine on your Namzu network keeps the network's own rules (a machine you allowed, the receiver's setting, its mode) since a remote folder cannot be compared. Anything else
is held, not treated as consent (below). The receiver checks its current mode again before an idle wake consumes mail and
before busy-turn delivery. If the mode changes after acceptance, incompatible
pending mail is discarded with a local notice, not replayed under the new mode;
returning to the previous mode does not revive it. A queued receipt therefore
remains an acceptance receipt, not a promise of later delivery. Turning messaging
on does not approve any tool call.

The response is **queued**, **held**, **refused**, or **unreachable**. Queued means accepted
into the live inbox, not understood or completed. Held means the receiver is keeping
the message for its person. No receipt after a send means
acceptance may be unknown; there is no automatic retry. A bounded window of 256
sender/message-id pairs suppresses duplicate acceptance in the same live
instance. This is not an exactly-once execution guarantee.

## A different mode is held

A message from a terminal in another permission mode, and every agent's message while the receiving terminal is in `bypass` (even from one in `bypass` too), used to be refused. It is now **held**: it is not in the inbox, not in the model's context, and approves nothing. The sender is told `held` with the reason at once.

- The person sees one line, "1 message from `<name>` is held: its permission mode differs (it is in prompt, you are in auto). `/peers` to allow or deny it."
- Modes are named as the screen names them: the kernel's `classify` is **auto**, so the line, the reason the sender is given and the wrapper the model reads all say "auto" (only JSON keeps the internal name). `/peers` lists it under Held, with the reason on the Held line, and an **Allow once** row and a **Deny** row, short enough to fit at 80 columns. Allow once moves it to the inbox as if it had just been accepted, under the mode the terminal is in now; a later mode change discards it as for any mail. Nothing is remembered: the next message from the same terminal is held again. Allowing never changes the receiver's mode.
- Deny refuses it. A message nobody answers for **ten minutes** expires. In each case the sender hears `refused` or `expired` as a notice (a terminal says it in one line; the command line has already gone).
- A terminal holds at most 8; the ninth is refused with that reason. A person's own message (`namzu send`) is not held: it has no mode to compare.

`namzu peers send` cannot wait for the answer, so it reports **Held** and exits 4 (a script that tested exit 1 for a mode mismatch must handle 4 as well). A terminal that wants no held mail simply never sees it: the sender is in the same mode, or the receiver turned messaging off.

Mail from another machine follows the same rules, with the receiving terminal's mode compared against the one the sender's own machine reported; see [Your Namzu network](namzu-network.md#messages-from-your-other-machines).

The inbox holds at most 32 messages, each at most 32 KiB of UTF-8 text. Accepted
mail belongs to the current conversation generation; changing conversations
discards stale pending mail with a local notice. Mail is process-local until it
enters history: a crash can lose it. Closing invokes the local undelivered-mail
report callback and removes the endpoint; it does not send a delivery proof to
the sender. Durable external tasks and idle subscriptions are not supplied by this host integration.
