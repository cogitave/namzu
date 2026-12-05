---
type: Reference
title: Computer use settings
description: The computerUse config table: the switch that offers the computer tools (off by default, opened only from your own or the managed file, followed live in an open conversation, honoured in every entry point), what a run with nobody to ask does, what the start line says, what the model is told about it, the list of apps they never act in and where it is enforced, and why Namzu has no unhide-apps setting.
resource: packages/cli/src/config/load.ts
tags: [cli, computer-use, settings, permissions]
status: draft
generated: { by: process:claude-code, at: 2026-11-18T00:00:00Z }
---

# Computer use settings

```yaml
computerUse:
  enabled: true            # default false: no computer tools in any conversation
  deniedApps:              # apps the computer tools never act in
    - Banking
    - Password Manager
  timings: true            # show stage timings in the tool report
  browserWindows: ask      # look | ask (default) | act: what happens in a browser window you have open
```

| Key | Default | Who may set it |
| --- | --- | --- |
| `enabled` | `false` | **Only the user file and the managed file** can turn it on. A project file or local file can only say `false`; its `true` is dropped. The managed file wins over the user file, so an administrator can lock it off. |
| `browserWindows` | `ask` | The user file and the managed file set it (the managed one wins). A project or local file can only **tighten** it (`act` to `ask` to `look`); a looser value is dropped, so a repository cannot make a clone of itself click in your browser. |
| `deniedApps` | empty | Any file. The lists add up across files and no file removes another's entry (a name matches without regard to case, spaces or a trailing `.exe`). |
| `timings` | `true` | Any file. The highest-priority value wins. |

These keys are read from settings files.

## Browser windows

A browser window you already have open (your own sign-ins, your admin pages) is not Namzu's own browser: the
`browser` tool drives a separate profile where you have not signed in. `computerUse.browserWindows` says what
`computer_use` may do in your window.

| Value | What happens |
| --- | --- |
| `look` | Namzu sees the window (screenshots, controls, scroll) and does not click or type in it. This was the only behaviour before the setting. |
| `ask` (default) | Looking is free: a screenshot or a list of windows aimed at a browser never raises the browser card (Desktop's ordinary app card applies, and it records no browser yes). The first action that acts, aimed at a browser window, in a conversation asks you: *Let Namzu click and type in Brave window 0x32b09ae in this conversation?* with *Allow for this conversation* and *Not now*. Only your answer allows it, for that window in that conversation. |
| `act` | Namzu clicks and types in browser windows like in any other app. |

Under `ask` the question is the engine's own and goes through the same channel as the screen question: the
terminal's question card, and in Desktop an approval card (`browser_window`, marked `alwaysAsk`). No permission mode
answers it, auto and a remembered *allow for this conversation* included, and a run with nobody to ask (`exec`,
a scheduled task) never gets the grant and stays look-only. *Not now* holds for the rest of the turn so the model
does not ask twice. The grant is per window and per conversation (a new conversation asks again) and the tool can
take it back (`revokeBrowserGrant`). The setting is read at every call: switching *Browser windows* to *Only look* in `/config` or Settings takes every grant back from the next action. A grant covers the one window the card names (another window of the same browser is asked on its own), and Desktop draws a card per window: under `ask` the card for the first action in a window is the browser card (*Let Namzu click and type in Brave window 0x32b09ae in this conversation?*, *Allow for this conversation* / *Not now*, no *Allow once* because the grant is for the conversation), and its yes is both Desktop's per-app allowance and the engine's browser grant, so the app card (*Allow Namzu to use Brave*) is not drawn as well. The engine names the browsers it will ask about on the permission request (`computer.browserAsk`); a yes to the engine's own question (a browser nobody allowed through the first card) also allows the app in Desktop. Under `look` Desktop's ordinary app card is the only card, under `act` too. *Not now* refuses the action and grants neither side; taking the browser back in Desktop (conversation details) asks again on both sides: Desktop sends the engine `namzu/session/revoke-browser` (`{ sessionId, app }`, optional group `browserRevoke`, answered `{ revoked }`) so the engine drops its own grant too. Cards still open when a reply is stopped are forgotten with it. There is no other revoke row yet; the grant ends with the conversation. With nobody to ask when the conversation starts (no question channel), the tool and the prompt say look-only.

**Default - Ask me** prompts for approval when Namzu first tries to click or type in the browser.
Select *Allow for this conversation* on the browser-window card. After typing “allow” in chat or
approving the ordinary app card to look at the browser, you still need to answer the browser-window
card. If Desktop cannot display it, Namzu reports that the question went unanswered. Send a new
message to try again. A *Not now* answer also allows a fresh request on a later turn.

What still asks, with or without the grant: Namzu is told to ask, and the engine enforces only part of it. The tool refuses `type_text` while the focused control of the latest `ui_snapshot` is a password field, and `ui_act set_value` on one, in a browser; the rest is the model's guidance and the review cards, and `auto` or `bypass` do not add a per-click question. The tool treats a key or control named like deleting, sending,
posting, publishing, submitting, paying, accepting or agreeing, confirming, or a password, passcode or card number as
a consequence to answer for, every click is still a change that a review asks about, and the model is told to
stop and ask before it types into a password field, submits payment or personal data, sends or posts, deletes,
accepts terms or changes organisation-wide admin settings. A denied app (`deniedApps`) stays off limits whatever
this says.

### Which route acts in your window

Once you allow a window, the action is done in that window; it is never refused. If the browser tool
is attached to that same window (a host that can say so provides `browserAttachedToWindow`), the tool declines
the computer input and says to use the browser tool there, without asking you a second time. Otherwise
`computer_use` clicks, types and scrolls in the window you allowed, and the model says which route it used. Loading the
browser tools does not change the target: the model keeps the window id. A tab list that shows only Namzu's own
profile (`about:blank`) is not a match for your window. Under `look`, the refusal names the setting it
checked and that you can change *Browser windows* to *Ask me*, or click yourself while Namzu guides from
screenshots; a *Not now* is the one refusal that stands.

## What `enabled` does

Off, `computer_use` is not offered: not in the terminal app, not in a Desktop conversation that uses
this computer and not in a one-command run. On, the tool is offered, and every request to use an app still goes
through the usual questions (the one-time *Share your screen* box in the terminal, the per-app card
in Desktop). A Pal's own computer is a separate thing and is not switched by this key.

### Every entry point reads it

One function (`capabilityOptionsFromConfig`, in `packages/cli/src/config/session-options.ts`) turns the
saved settings and what an entry point cannot do into the session's capability options, so the setting is not
ignored because a run happens to be in the background. Each entry point states only what it cannot do
(`HostDescriptor`: whether a question can be put to a person, whether a person sits at its screen, whether it runs a
Pal, whether it is one turn):

The terminal app takes the rest of what the saved settings decide about a session (`sessionOptionsFromConfig`) from the same
place: the launch runs the resolver once, with `--max-output-tokens`, `--no-done-gate`, `--add-dir` and the tool servers the
launch flags resolved layered in, and the screen hands the result to the session as it is. What it adds on top is its own: the live
switches above, the browser profile, and the code index, which stays on unless `codeAnalysis.enabled` is false.

| Entry point | Computer use when `enabled` is true |
| --- | --- |
| `namzu`, `namzu resume` (terminal app) | Offered. Questions are asked on the screen. |
| `namzu acp --desktop` (Desktop) | Offered. Questions are asked on cards. |
| `namzu exec`, `namzu -p`, `exec --json` | Offered, with nobody to ask (see below). Not with `--bare`, the minimal run. |
| `namzu drain`, a scheduled run | Offered, with nobody to ask. A scheduled run also keeps its own tool policy: a tool the job withholds or its rules refuse stays refused. |
| `namzu acp` for another client | Offered, with nobody to ask: it has no card to answer on. |
| A Pal conversation or dispatch | Never the person's computer: a Pal keeps its own. |

With the setting off, the default, nothing is mounted anywhere: no tool and no tokens.

### A run with nobody to ask

A run that nobody can answer differs from a conversation only in named checks, and it never approves by
itself. The permission mode and the rules decide each call as for any tool (`auto`, the default for these runs,
approves routine calls and refuses what would have been a question). Anything that would put a question to a
person is refused at once, in plain words, and never waits:

- *A screen question* (an app needs the real keyboard and mouse while you are using them) is refused with
  "This needs a person to allow it, and nobody can be asked in this run ... Tell the user to run this in the
  terminal app", and nothing is sent. The ordinary still-moment gate before the question (the screen is taken
  only when you have been still a moment) is unchanged; no further wait follows the refusal, and a later call from the same app in that turn returns at once with the same words.
- *Browser windows* stay look-only, as under `browserWindows: look`: a browser-window question cannot be answered.
- The *Share your screen* and per-app questions are the same question and are refused the same way.

- *The first look at the screen* (the once-per-session consent that what is on it goes to the model provider) is refused in every mode, `auto` and `bypass` included, when nobody can be asked: the mode answers for a person who is there, not for one who is not. Since a click or keystroke needs that first look, a run with nobody to ask never drives your screen unreviewed. A rule that allows the call by name is the way to decide it ahead of time; a scheduled job also needs its own `rules` to name `computer_use`, because no preset grants it.

With the setting off, the prompt carries no computer-use line at all.

Anything the setting leaves off the table stays off the table: `deniedApps` is read in every entry point.

### Turning it on in an open conversation

The switch is read before every message, so turning it on in `/config computerUse.enabled on`, in
`namzu config set` or in Settings, Tools takes effect from the next message in a conversation that is
already open, and turning it off takes the tool out of the next request. Nothing about the desktop is
started while the switch is off. The first time it is on, the desktop host starts then (on Windows, and
in WSL, which uses the Windows desktop, that first start can download the small helper it needs). If the
host cannot start, the tool stays out of the requests with the reason shown, is not retried while the
switch stays on (the model is told why, and tells you), and is tried once more after the switch is turned off and on again. The tool adds about
900 tokens to a request only while it is offered, and each flip changes the tool list once, so the next
request is not served from the prompt cache.

The *Share your screen* box and the confirmation when you turn the switch on are unchanged.

An empty user settings document can receive the switch even if it contains a YAML document marker
or an explicit `null`. Saving keeps any comments in the file.

### What the model is told

In a surface that offers the tool, the environment block carries one fixed line: computer use is a switch
the person controls, the tool is absent when it is off, the person turns it on with
`/config computerUse.enabled on` (or Settings, Tools), and the model never turns it on itself. Where a
person can answer, the model also has one tool, `request_computer_use` (see below), for asking. The line is the same whether the switch is on or off, so a flip never
rewrites the cached prompt prefix. It is left out of Pal conversations, sub-agents, `--bare` runs, when
`@namzu/computer-use` is not installed and when the model's driver cannot carry an image. The agent
settings tools stay read-only for this key.

### Asking to turn it on

While the switch is off, a session where somebody can answer (the terminal app and Desktop, never `exec`,
a scheduled run or `drain`, a Pal, or a model that cannot read images) gives the model one extra tool,
`request_computer_use(reason)`. Calling it shows one question card, *Turn on computer use?*, with *Turn on*
(the reason, what it allows, and that it changes only your own settings file) and *Not now*. Nothing turns
on by itself:

- Only *Turn on* writes `computerUse.enabled: true`, and only into your own user file. The whole config is then read back; if a project, profile or managed layer sets it itself and keeps it off, the model is told which one.
- When the file cannot be written, the card's answer is a plain refusal that names the reason and the step, never a blank one. On Windows the write makes the folder and the temporary file private to your account and proves it, then replaces `config.yaml` by rename. Windows not answering (a slow disk, a security tool) is asked again twice before giving up; a file another program is holding (a cloud-sync folder such as OneDrive, an antivirus scan, an editor) is waited out for a moment, and a read-only mark on the old file is cleared once. When another account has access that Namzu cannot remove, the refusal says so and names the way out (ask an administrator, or point `NAMZU_HOME` at a folder inside your own profile). The write path is `writePrivateUserConfigWith` in `packages/cli/src/config/user-config.ts`, and its tests (`user-config-windows.test.ts`) replace each Windows step so every failure runs on Linux.
- A managed file that holds the switch off wins before anything is asked: no card, nothing written, and the model tells you it is your organisation's setting.
- *Not now* (or skipping the card) is kept for the conversation; asking again is refused.
- After a yes the `computer_use` tool appears from your next message, as for any flip of the switch, and the request tool leaves the list.

It does not count against the tool-description budget of the built-in tools, which measures only the default builtin block.

### The start line

The line printed at start (`sandbox yes · files no · computer-use off · browser no · telemetry no`) names computer use
by its real state instead of a bare "no":

| Says | Means |
| --- | --- |
| `computer-use off` | The setting is off (the default). |
| `computer-use on` | The setting is on and the desktop host started. |
| `computer-use unavailable (<reason>)` | The setting is on and the host did not start (or the package is not installed, or the model's driver cannot carry an image). |
| `computer-use not in this run (<why>)` | This entry point does not offer it at all (a side-model session, a Pal). |

### The default

The default stays off. It is a consent choice beside the bypass opt-in: the tool sees the screen and
drives the mouse and keyboard, so only you, or an administrator through the managed file, can turn it
on, and a project file's `true` is dropped. Being on WSL is not the reason a conversation has no computer
tool: WSL maps to the Windows desktop. Making it on by default would be a separate major change to
`computerUse.enabled`; anyone who wanted to keep the old behaviour would set it to `false`.

## What `deniedApps` does

The list is enforced by the `computer_use` tool itself, before any call reaches the screen (see
[Applications put off limits](../sdk/computer-actions.md#applications-put-off-limits)), so it holds in the
terminal app, in Desktop and in `namzu acp` alike, and a prompt that asks otherwise changes nothing.
The tool is told the list when the conversation starts (`computerUse.deniedApps` still applies to new conversations only; an open one keeps the list it began with). In Desktop the usual card may still be drawn for a
call in a listed app before the tool refuses it. On a computer whose host cannot tell which app a click
would land in (a pixel-only display), a non-empty list stops the acting calls altogether, because the
tool cannot check them.

The tool also keeps to a tier per kind of app regardless of this list: browser windows are looked at only until you allow the window,
terminals and editors are clicked but not typed into
([Application tiers](../sdk/computer-actions.md#application-tiers)). The list is the person's own override on top.

## Settings

A name must be written as the app is named in its window list; capital letters and a closing `.exe` do
not matter. A project file can add an app but cannot remove one you listed.

Settings, Tools has a *Computer use* heading with *Enable computer use* and *Denied apps*. The list
shows a note while the switch is off, and the app names read in the interface font. Turning it on asks first.

## No setting to unhide apps

Namzu never hides, minimises or covers another app while it works. The only thing it hides is its own
cursor and border overlay. After a burst of work that needed the foreground it puts the window and the
pointer you had back, which always happens and has no switch. So there is nothing for an *Unhide apps
when it finishes* row to switch, and it is not offered.

## Backend diagnostics and timings

On Windows, `namzu doctor` probes the available computer-use backend and reports
its name, version if available, window input, controls, region capture and any
fallback reason. The probe uses the drivers already available on disk. The
terminal announces a fallback when computer use starts. Desktop shows backend
details in the Session panel after the session uses the computer.

`computerUse.timings` defaults to `true`. It adds a short timing summary to the
operator's tool report. Set it to `false` to hide the summary. The model's
result has the same content either way.

For saved sessions, `computer-use.jsonl` in the session directory contains
one timing record per executed call. The log also records the backend and
whether it was a fallback when known. Timing collection continues when the
summary is hidden. [Backend and stage timings](../sdk/computer-use-host.md#backend-and-stage-timings)
describes the fields.
