---
type: Guide
title: The browser
description: The browser the interactive terminal drives — which browser runs where, profiles and signing in, the browser.sites rules and how they reach the gate, the review screen, the pause when a page needs you, and what the controls do not stop.
resource: packages/cli/src/browser/
tags: [cli, browser, permissions, profiles, wsl]
status: draft
generated: { by: process:claude-code, at: 2026-09-23T00:00:00Z }
---

# The browser

In the interactive terminal the model has two browser tools: `browser`, which opens and reads pages, and `browser_act`, which clicks, types and fills forms. They drive a real browser on a profile namzu owns, with its own cookies, never your everyday profile. You sign in to a site once, in a visible window, and the agent reuses that sign-in. The model never signs in, never types a password or a one-time code, and never chooses the profile.

The tools are the SDK's [browser tools](../sdk/browser-tools.md) over the [`@namzu/browser` host](../sdk/browser-host.md), which the CLI installs as a regular dependency. Nothing starts when namzu starts: the browser launches on the model's first browser call, and closes when the session ends (unless `browser.keepOpen`). When no browser engine can run here (for example `browser.headless: never` with no display), the two tools are mounted but not sent to the model, because every call would only be refused; they are sent once a profile switch finds a usable engine.

`namzu exec`, `namzu -p` and `exec --json` get the browser only when `--browser` asks for it (see [In a one-command run](#in-a-one-command-run)); `drain` never does. Nobody is at a window there to sign in or to answer a review. `namzu acp` gets it only when the Namzu Desktop application starts it (`acp --desktop`), with the same lifecycle as the terminal: the host is built when the conversation opens, the browser launches on the model's first browser call, and it closes with the conversation. The same `browser` settings apply (`enabled`, `defaultProfile`, `engine`, `headless`, `sites`, `keepOpen`, `signInDetection`, `signInWatch`), and the site rules sit in front of the permission table as they do in the terminal. A bare ACP client, and a Pal conversation (which has its own computer), do not get it. A scheduled job gets one only through its own grant: see [Scheduled jobs](#scheduled-jobs).

## Which browser runs where

`namzu browser status` and `namzu doctor` (`browser.installed`, `browser.engine`) say which one this machine would use. Nothing is launched to find out. Desktop's *Connected browsers* row asks the same question through `namzu/browser/status` and shows the answer in words.

| Where namzu runs | Browser | Window |
| --- | --- | --- |
| WSL 2, interop on, Chrome or Edge installed on Windows | the Windows Chrome (else Edge), driven from WSL through a PowerShell bridge (`windows-cdp`) | a normal Windows window |
| WSL 2 without interop or a Windows browser | Chromium inside WSL, with a warning | through WSLg when there is a display |
| Linux with a display | Google Chrome if installed, else Playwright's Chromium | yes |
| Linux without a display | the same, headless | none; `namzu browser login` refuses and says why |
| macOS, Windows | Chrome (or Edge on Windows), else Playwright's Chromium | yes |

`browser.engine: windows` forces the Windows browser from WSL and `local` forces a browser this process launches. `browser.headless: always` never shows a window and `never` always does; `auto` shows one when there is a display. Playwright's Chromium is downloaded by `namzu browser install` (`--dry-run` shows what it would fetch); with Chrome installed, or Windows Chrome from WSL, there is nothing to install.

## In a one-command run

`namzu exec --browser "..."` (and `namzu -p "..." --browser`, `exec --json --browser`) mounts the browser tools for
that one run. It is off otherwise, and the saved `browser` settings are not read as a reason to start a browser in
a script: the saved "on" belongs to the terminal app and Desktop. The profile, engine, headless setting and `sites`
rules are the ones the terminal uses. Two things differ because nobody is there: the browser runs unattended (headless
where no display answers, no window left open), and a sign-in page is never put to a person, so the tool tells the
model to do the steps that do not need it and names `namzu browser login`. A site the rules would ask about is refused
by the permission mode (`auto` refuses what would have been a question), and `--bare` leaves it out as it does every extra.

Browser actions are bound to the snapshot's origin. When a page redirects to another origin, the action is refused and the agent needs a fresh snapshot. The browser also refuses an element ref after a tab switch or navigation, or when the live element's role or accessible name differs from what the agent saw.

A failed navigation reports the address and the browser error. A tab can still show a previous page after an aborted or blocked navigation that no redirect completed; a download is reported as a download. The agent needs a browser result confirming the requested page before it reports that the page opened or asks you to sign in.

## Profiles and signing in

A profile is a browser user-data directory. Its descriptor lives in `NAMZU_HOME/browser/profiles/<name>.json`; the data itself is next to it, or for the Windows browser under `%LOCALAPPDATA%\namzu\browser\profiles\<name>` (Chrome refuses remote control of your default profile). Names are lowercase words joined by hyphens.

```sh
namzu browser login work https://github.com/login   # a visible window on profile "work"
namzu browser list                                   # profiles, browser, last sign-in
namzu browser status work                            # this machine's browser, and the profile
namzu browser remove work --yes                      # delete it and every sign-in in it
```

`login` opens the window at the address (a bare `github.com` works) and returns when you press Enter in the terminal or close the window. It records the sign-in time, and says how the TUI (`/browser profile`) and a scheduled job (`--browser <profile>`) use the profile. Every site may load during a login: you are driving.

The TUI uses `browser.defaultProfile` (`default` when unset). `/browser profile <name>` switches for the rest of the session, closing the browser if it was open; the next browser call starts it on the new profile. A project file may not set `defaultProfile`: a profile holds your sign-ins, and a repository must not choose which ones its agent runs under.

## Site rules

```yaml
# ~/.namzu/config.yaml
browser:
  defaultProfile: work
  sites:
    "https://github.com": act
    "https://*.example.com": read
    "http://localhost:*": act
    "https://bank.example": deny
    "*": ask
```

| Level | Opening a page | Changing a page (`browser_act`) |
| --- | --- | --- |
| `deny` | refused | refused |
| `read` | without asking | refused |
| `ask` | reviewed | reviewed |
| `act` | without asking | without asking |

`*` is every site no other key names, `ask` when absent. A key is `scheme://host`, with `*.` for one or more whole labels (`https://*.example.com` is not `https://example.com`), `:port`, or `:*` for any port. No port means the scheme's default. A key that cannot be read (a path, a wildcard inside a host, a scheme other than http and https) stops namzu from starting, with the key named: a rule that vanished silently would be a deny you believe in and the gate never sees.

The same site written twice (`https://GitHub.com/` and `https://github.com`) keeps the narrower level. Across files the table is merged per site, and a deny holds: a project file can add sites and narrow them, but cannot reopen a site the user or managed file denied, cannot add sites once a file above it set `"*": deny`, and cannot switch the browser on when one switched it off (`enabled: false`). None of `browser` comes from the environment.

**How they are enforced.** The sites compile to rules on the two addresses the tools canonicalise: the `url` a navigation loads and the `origin` an action names. The gate sees the canonical form (`HTTPS://GitHub.com.:443/x` is `https://github.com/x`), and a rule for `https://github.com` does not match `https://github.com.evil.example`, `https://evil.example/?https://github.com`, `https://github.com:8443` or a lookalike host. Deny rules go first, then the most specific site, then `*`, which is the order the host uses too. Looking at the page the browser holds (`snapshot`, `screenshot`, `scroll`, `wait_for`, `value`, listing and switching tabs) is allowed; the browser tools are network tools, which are otherwise reviewed even when they only read. `back`, `forward` and `reload` name no address and follow your permission mode. A `[permissions]` deny for `browser` or `browser_act` still wins over every site.

The host then checks what actually happened: a link, a script or a redirect heading for a site the rules do not allow is stopped before it leaves (a click on a link to an `ask` site is blocked, and the model has to open the address, which you review); a page that lands somewhere not allowed is cleared to `about:blank`; and an action runs only if the live page is still on the origin the call named.

## The review screen

A reviewed browser call says what it does in words (`Open a web page`, `Click on https://shop.example`) and names the rule that asked:

```text
Open a web page
Browser: asks before using tr.wikipedia.org (profile work).
  Open: https://tr.wikipedia.org/wiki/İstanbul
  sent as: https://tr.wikipedia.org/wiki/%C4%B0stanbul

Do you want to open this page?
❯ 1. Yes
  2. No, and tell Namzu what to do differently (esc)
```

The address shows its path the way a person writes it, and the address actually sent when the two differ; the host stays in its canonical punycode form. Typed text is shown whole, with hidden characters made visible. `d` shows the exact input. `/browser` shows the engine, profile and sites in force.

## When a page needs you

A sign-in page, a second sign-in step, a CAPTCHA, a bot check or an HTTP authentication challenge stops the call before the model is called again, and the turn pauses:

```text
‖ The browser needs you: https://github.com is showing a sign-in page.
  Sign in to https://github.com in the browser window (profile work), then press Enter to continue, type a message to answer instead, or press Esc to stop.
```

Do it in the window and press Enter; the turn continues, and the model is told to retry the page once. Pressing Enter does not claim that sign-in or the challenge succeeded. If the page still needs you, the turn pauses again. Esc stops the turn, with a draft in the box too. A message you type instead of pressing Enter is your answer: the turn continues with your words, the model is told they are yours and to answer them first, and it retries the page only if that still makes sense. A slash command that does not take the turn (`/help`, a typo) leaves the pause as it is, and a mistyped command names the nearest real one (`/abondon` gives "Did you mean /abandon?"). If the pause was lost from the screen, Enter on an empty box still continues a paused turn, and says "Nothing to continue here" when none is paused. With no window (headless), namzu closes its browser to free the profile and gives the command instead:

```text
  namzu browser login work https://github.com/login
```

Run it in another terminal, sign in, close the window, then press Enter.

### Continuing by itself

With a visible window, namzu looks at the page that is open every 3 seconds while the pause waits. It only reads: it never navigates, clicks, types, or reads cookies or storage (`peekHumanRequired` on the browser host, the same classifier as above). When two looks in a row show the page no longer asks for you, the turn continues once, with the quiet line "Looks like you signed in. Continuing." It does not look while you have a draft in the box, stops the moment you press a key that answers the pause, and gives up after 10 minutes with "Still waiting for you to sign in" (the pause stays; Enter or a message still answers it). It continues by itself at most twice before you act. `browser.signInWatch: false` turns it off. It does nothing without a window: a headless browser has nobody to sign in, and a browser outside the profile namzu opened cannot be seen.

### Your own browser (Brave, Chrome, Edge)

The agent drives its own namzu browser profile, never the browser you use every day, and never copies cookies from it. A sign-in you made in Brave, Chrome or Edge is therefore not visible to it, and it cannot continue from a page open there. Sign in once in the namzu window (or run `namzu browser login default https://github.com/login`); the sign-in is kept in the namzu profile for next time. On WSL namzu attaches only to its own profile directory, and only Chrome or Edge are candidates for the window, so Brave is never driven.

### Sign-in detection

By default (`browser.signInDetection: page`) the path of an address proves nothing: the turn stops only for the known sign-in hosts, the addresses you list, a challenge (CAPTCHA, bot check, HTTP authentication) or a bare 401 page that shows a password field. Any other page that shows a password or code field loads normally, and the first result for that address says that the model cannot type one (credentials and codes are only entered by you, in the browser window), to do the steps that do not need the sign-in, to say what was left, and the `namzu browser login` command. So a task that meets a sign-in page carries on with every other step instead of pausing. With `browser.signInDetection: address` an address that looks like a sign-in (`/login`, `/signin`, `/sso`, …) stops the turn, whatever the page shows, which also stops a public demo or documentation page that merely lives at such a path; set it to keep the behaviour before this default changed. Typing into those fields stays refused in both settings. The key is read from your own config and managed files only; a project file that sets it is ignored, because a repository must not loosen when your agent stops for you.

In the Desktop application the person is in the conversation, so the same note reads differently when the agent's browser has a window: it tells the model to ask the person, with `ask_user_question`, to sign in in the browser window and to answer when done, then to open the page again, and it does not name the command (`BrowserHostOptions.askPersonToSignIn`, set by the Desktop host only; a browser with no window, the terminal and unattended runs keep the note above). A turn the browser stopped gets Desktop's Continue and Stop card instead: see [A turn that needs you](desktop.md#a-turn-that-needs-you).

### How the model is told to work

Where the browser tools are mounted and can run, the system prompt carries a short paragraph on web tasks: go to the address the task names or use the site's own search, read the page a navigation returns (a snapshot only for a fresh look), act once and read the result and its `Effect:` line before the next act, change approach after an action changed nothing twice, read pages with the browser and not with the shell, carry on with every other step the page lets it do when one cannot be done or confirmed (after one other way; a later step is still its to try unless the page blocks it) and report which was left, type a value the page itself shows for the task only where the same page asks for it (never a password or code), and finish by confirming the result from the page. The `browser-automation` skill is now a reference for the awkward cases (a page that needs you, an unknown outcome, long pages, a blocked call), not a step every web task begins with.

### Repeated calls that change nothing

The browser tools count identical calls (same tool, action and arguments) that leave the address, the tab set and the last whole-page snapshot as they were. The third gets a note on its result, the fifth is refused without reaching the browser and names the last thing the page showed. Twelve page-changing calls in a row with no new address, whole-page content or tab add a note asking the model to say what blocks it. A new turn starts the counts again. Looking is never counted (a snapshot, a screenshot, a wait or reading one control's value), and neither is scrolling, so reading a long page is not refused. Only a full view of the page counts as what the page shows; a delta, a reading view, a region or a search result does not.

### Password and code fields

Nothing is ever typed into a password or one-time-code field by the agent, whatever a rule allows. A public page can display password or code input examples without being a sign-in page. Namzu can read and navigate it. Actions targeting those controls, clicks on buttons in forms containing them, form-submitting Enter keys and keys sent without a ref while the focus is on a credential field are refused; unrelated page controls remain usable. Page scripts can still react to an allowed click, so this check does not guarantee that a site cannot submit its own stored values. The agent can accept or dismiss a page-created dialog (an alert, a confirm, or a prompt with `promptText`, never a password or code: a prompt that asks for one is refused and nothing is typed), and the click result includes its type and message while the page is paused. The effect reports input dispatch and any navigation commit it observed, then reports a pending dialog or whether the page settled. A pending dialog calls for an answer rather than another click. The browser tool's site level still decides whether `browser_act` runs at all, so an `ask` site reviews the answer like any other action. Screenshots mask the password and one-time-code controls Playwright can locate, including child frames (other inputs stay readable); a closed shadow root or text drawn elsewhere in the page may still appear in an image.

An HTTP 401 or 407 alone is not a password prompt. The browser pauses for HTTP authentication only when the response carries the matching authentication challenge header. The notice asks you to check access in the browser window; a challenge does not guarantee that the browser has a sign-in form. `namzu browser login` does not update the profile's "last sign-in" time for this reason alone. A bare 401 or 407 is reported as a failed page load with its status, unless the page independently shows a sign-in, CAPTCHA or bot check. The agent should tell you that the site or proxy refused the request rather than ask you to enter a password based on the status alone.

## Scheduled jobs

A [scheduled job](scheduled-tasks.md#browser-access) drives the browser only with a grant: `namzu schedule add … --browser <profile> --browser-site <site>=read|ask|act`, or a grant the model proposes in the TUI and you confirm. It lists every site it may open; there is no `*`, and every other site is denied. It runs on the profile you signed in to with `namzu browser login`, with no window unless `--browser-headed`, and a page that needs you stops the run and notifies you (`needs you: Sign in to …`) instead of pausing at a window. Sign in again with `namzu browser login`, then continue the run with `namzu resume` (Continue). The Windows browser from a scheduler service in WSL: [The scheduler service](scheduler-service.md#windows-and-wsl-task-scheduler).

## What this does not stop

- **Page text is the site's, not yours.** Every snapshot is framed as untrusted content, and the tool descriptions tell the model it is data, but a page can still word itself as instructions. The frame marks where text came from; it does not refuse anything. The boundary is the site rules, the origin check, the review of `ask` sites, and the refusal to type credentials.
- **An allowed site can carry anything it serves.** `act` on a site means the agent changes it without asking, including what a hostile page on that site asks it to do. Give `act` to sites you would let a script drive.
- **A declined call is one call.** Answering No refuses that call and tells the model not to get the same content another way (another tool, site or a web search) without asking you first. That is an instruction the model reads, not a control: only the site rules and the review stop a call. Say what you want instead.
- **The session's cookies are real.** A profile signed in to a site is signed in for every call the rules allow on it. Use a separate profile for anything sensitive, and `namzu browser remove` when done.
- Downloads are cancelled, JavaScript cannot be run by the model, and `file:`, `chrome:` and cloud-metadata addresses are refused in every spelling.

## Config

| Key | Default | Meaning |
| --- | --- | --- |
| `browser.enabled` | `true` | Mount the browser tools in the TUI. `false` in any file holds. |
| `browser.defaultProfile` | `default` | The profile the TUI starts on. Not settable in a project file. |
| `browser.engine` | `auto` | `auto`, `windows` (the Windows browser from WSL) or `local`. |
| `browser.headless` | `auto` | `auto`, `always` or `never`. |
| `browser.sites` | `{ "*": ask }` | Site key to `deny`, `read`, `ask` or `act`. |
| `browser.keepOpen` | `false` | Leave the browser running when the session ends. |
| `browser.signInWatch` | `true` | While a turn waits for a sign-in at a visible window, look at the page every 3 seconds and continue by itself once it stops asking. Read-only. See [Continuing by itself](#continuing-by-itself). |

## Commands

| Command | Exit codes |
| --- | --- |
| `namzu browser login <profile> [url]` | 0 done, 64 bad arguments, 69 no window can open here or the profile is in use |
| `namzu browser list [--json]` | 0 |
| `namzu browser status [profile] [--json]` | 0, or 69 when no browser can run here |
| `namzu browser install [--dry-run] [--force]` | 0, 1 when the download failed |
| `namzu browser remove <profile> [--yes]` | 0, 1 when it does not exist or is in use, 64 without `--yes` and no terminal |

`--home <dir>` overrides `NAMZU_HOME` for `login`, `list`, `status` and `remove`.
