---
type: Reference
title: The browser host
description: "@namzu/browser's PlaywrightBrowserHost: engine detection, the Windows browser driven from WSL through a PowerShell bridge, profiles and leases, the site policy checked after every navigation, the human-handoff classifier, snapshot refs and filtering, and what it refuses."
resource: packages/browser/src/host.ts
tags: [browser, host, playwright, permissions, profiles]
status: draft
generated: { by: human:bahadirarda, at: 2026-09-23T00:00:00Z }
---

# The browser host

`@namzu/browser` is the engine behind the SDK's [browser tools](browser-tools.md). `PlaywrightBrowserHost` implements `BrowserHost` with Playwright, on a persistent browser profile, in the calling process. The SDK never imports it; a host application such as the CLI constructs it and passes it to `createBrowserTools(host)`.

```ts
import { PlaywrightBrowserHost } from '@namzu/browser'
import { toolset, createBrowserTools } from '@namzu/sdk'

const host = new PlaywrightBrowserHost({
  profile: 'work',
  mode: 'interactive',
  headless: 'auto',
  sites: { 'https://github.com': 'act', '*': 'ask' },
})

const tools = toolset('browser', createBrowserTools(host))
```

The constructor launches nothing and touches no file. The first `observe` or `act` creates the profile if needed, takes a lease on it, and launches the browser. `dispose()` releases the lease and closes the browser unless `keepOpen` was set; `close()` closes it regardless.

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `profile` | `default` | The profile to run under. The operator chooses it, never the model. |
| `home` | `NAMZU_HOME`, resolved at first launch | Where profiles and leases live. |
| `sessionId` | random | Names this host's lease. |
| `plan` | `detectBrowserEnvironment(env, platform)` | The engine plan; see below. |
| `engine`, `headless`, `mode` | `auto`, `auto`, `interactive` | Passed to detection when `plan` is absent. |
| `sites` | `{ '*': 'ask' }` | Site rules for the checks after the fact. |
| `keepOpen` | `false` | Leave the browser running after `dispose()`. For the Windows engine, also when this process dies. |
| `navigationTimeoutMs`, `actionTimeoutMs` | 30 000, 10 000 | Playwright timeouts. |
| `snapshotMaxChars` | 20 000 | Characters per snapshot page; 20 000 is also the ceiling. |
| `executablePath` | the plan's browser | Launch this binary instead. |
| `signInAddresses` | none | More sign-in addresses for the classifier, as `host` or `host/path`. |
| `signInDetection` | `page` | `page` (default): only the listed hosts, `signInAddresses`, a challenge or a bare 401 with a password field stop the call; any other page with a password or code field loads and the result's message says the model cannot type one (once per address). Typing into those fields is refused either way. `address`: a sign-in path proves a sign-in page, so any `/login`-style address stops the call. |
| `loginCommand` | `namzu browser login <profile> <url>` | The command a handoff names. |
| `windowsLaunchTimeoutMs` | 60 000 | Windows engine: how long starting the browser and connecting to it may take. |
| `provider` | the one the plan names | Where the browser context comes from; see [A desktop app's browser pane](#a-desktop-apps-browser-pane). |
| `preferredProvider` | none | A provider to try first, with the plan's browser as the way back; see [A desktop app's browser pane](#a-desktop-apps-browser-pane). |

`host.warnings` repeats detection's warnings; `host.running` says whether the browser is up.

## Where the browser runs

`detectBrowserEnvironment(env, platform, probes, { engine, headless, mode, windowsBrowser })` returns a plan without launching anything. Every file-system question goes through `probes` (`exists`, `readFile`, `listDir`, and optionally `modifiedMs` and `run`), so a test can describe any machine.

| Where | Plan |
| --- | --- |
| WSL2, interop working, Windows Chrome or Edge installed | `windows-cdp`: the Windows browser over CDP |
| WSL2 otherwise | `local` Chromium inside WSL, with a warning naming what was missing |
| Linux | `local`: Google Chrome (channel `chrome`) if `/opt/google/chrome/chrome` exists, else Playwright's Chromium |
| macOS | `local`: Google Chrome if installed, else Playwright's Chromium |
| Windows | `local`: Chrome, else Edge, else Playwright's Chromium |

WSL is recognised from `WSL_DISTRO_NAME`, `WSL_INTEROP` or the kernel release, because a systemd service has neither variable. Interop needs the `WSLInterop` binfmt handler and a socket (`WSL_INTEROP`, or one under `/run/WSL`).

Headless: `always` is headless and `never` is headed; with no display, `never` makes the plan unavailable. `auto` shows a window only when there is a display (`DISPLAY` or `WAYLAND_DISPLAY` on Linux; always on macOS and Windows) and `mode` is `interactive`. A scheduled run passes `unattended` and runs headless.

`runnableBrowserPlan(plan)` returns the plan, or its `fallback` when the plan is unavailable and has one. A plan the host cannot run is reported through `capabilities.unavailableReason`, so both tools stay mounted and refuse every call with it. `engine: 'windows'` outside WSL, or inside WSL without interop, `powershell.exe` or a Windows browser, is such a plan.

## The Windows browser from WSL

Inside WSL, with interop working and Chrome or Edge installed on Windows, the plan is `windows-cdp`: the browser is the Windows one, in the operator's Windows session, and sites see a Windows browser. Chrome is preferred; `windowsBrowser: 'msedge'` asks for Edge (a warning says so when the one asked for is missing and the other is used).

```ts
import { detectBrowserEnvironment } from '@namzu/browser'

const plan = detectBrowserEnvironment(process.env, process.platform)
if (plan.engine === 'windows-cdp') {
  console.log(plan.windowsExecutable, plan.networkingMode, plan.interopSocket ?? 'own WSL_INTEROP')
}
```

The plan carries:

| Field | Meaning |
| --- | --- |
| `executable`, `windowsExecutable` | the browser as WSL sees it (`/mnt/c/Program Files/…/chrome.exe`) and as Windows does (`C:\Program Files\…\chrome.exe`) |
| `powershell` | `powershell.exe` by absolute path under the mount root; `PATH` is never searched |
| `mountRoot` | where the Windows drives are mounted: `[automount] root` of `/etc/wsl.conf`, else `/mnt/` |
| `networkingMode` | `wslinfo --networking-mode`; without `wslinfo`, the one `.wslconfig` under `C:\Users` (`[wsl2] networkingMode`, NAT when unset); else `unknown` |
| `interopSocket` | a socket under `/run/WSL` to hand `powershell.exe` as `WSL_INTEROP`, present only when this process has no working `WSL_INTEROP` of its own (a systemd service): `1_interop`, else the newest |

**Why a bridge.** Chrome 136 and later refuse remote debugging on the default profile, so the browser always runs on a dedicated `--user-data-dir`. Under WSL's default NAT networking, WSL cannot reach Windows' `127.0.0.1`, where the debugging port listens, and a headed Chrome ignores `--remote-debugging-address`. So the host starts `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand <script>` through interop (the script is a string constant, about 6 KB, sent as UTF-16LE base64; its parameters are base64 JSON inside it, so nothing is quoted for PowerShell's parser). The script:

1. reads the profile's `DevToolsActivePort`; if the port it names answers, it attaches to that browser;
2. otherwise deletes a stale `DevToolsActivePort` and starts the browser with `--user-data-dir=<profile> --remote-debugging-port=0 --no-first-run --no-default-browser-check` (and `--headless=new --window-size=1280,800` when headless) on `about:blank`, then polls `DevToolsActivePort` for the port the browser chose. A browser that exits first means the profile is open in a window started without remote debugging: `ProfileBusyError`;
3. connects a `ClientWebSocket` to `ws://127.0.0.1:<port>/devtools/browser/<id>` and relays one JSON message per line both ways: a message the browser sends in several frames is assembled before it is written, and a message of many megabytes is one line;
4. exits when its standard input closes or the browser goes away.

On the WSL side the host listens on `127.0.0.1:0` at a path of 32 random bytes in hex, and Playwright's `connectOverCDP` connects there; every message goes through the bridge. Any other path is answered 404 before a WebSocket is made, a request with an `Origin` header (every web page's WebSocket has one) 403, and a second client 409. Under mirrored networking the host first connects straight to the browser's port, and falls back to the relay if that does not answer within 3 seconds; the bridge still runs, because it is what closes the browser if this process dies.

Playwright points a connected browser's downloads at a temporary directory on the WSL side, a path that means something else on Windows. The host refuses downloads in the browser itself (`Browser.setDownloadBehavior` `deny`) and reports each one, as it does for the local engine.

**Profiles.** A Windows-engine profile's user data is on the Windows side, under `%LOCALAPPDATA%\namzu\browser\profiles\<name>`; its descriptor in `NAMZU_HOME` records `engine: 'windows-cdp'`, the browser and that Windows path. A profile made with Chrome is refused to Edge and the other way round, and a local profile's name is refused to the Windows engine. `BrowserProfileStore.remove` deletes the Windows directory through the drive mount, and only when it is a `…\namzu\browser\profiles\<name>` directory.

**Leases and closing.** Leases on a Windows-engine profile are shared: every namzu process on the profile drives the same browser, attaching through `DevToolsActivePort`. `dispose()` of the last holder closes the browser with CDP `Browser.close`, which lets it save the profile; any other holder, or `keepOpen`, disconnects and leaves it running. If this process dies, the bridge's standard input closes and the bridge closes the browser it started (never one it attached to). If the bridge dies instead, the host starts a second bridge that only attaches and sends `Browser.close`. With `keepOpen` neither happens. The bridge stops nothing by name: its last resort, ten seconds after `Browser.close`, is the process id it started.

**Measured** on WSL 2.7.14 (NAT) with Chrome 153, headless, against the same pages with the local engine: first call (start PowerShell and Chrome, navigate) 1.3–3.7 s; a snapshot of example.com 155 ms against 153 ms locally, of a 20 000-character Wikipedia page 296 ms against 289 ms; a viewport screenshot 69 ms against 34 ms; a full-page screenshot of that page (1264×27299, 3.5 MB PNG) 0.97 s through the bridge (the local headless shell took more than the 10-second action timeout).

## A desktop app's browser pane

The host drives one `BrowserContext` whatever opened it. A `BrowserContextProvider` is only the opening: the local Chromium on a profile and the Windows browser from WSL are what the plan selects, and behave as described above. `PaneProvider` is the third, for an app that owns its own browser tabs and wants the agent to work in them: the app's tabs become the context, with no second browser, no profile and no lease.

```ts
import { PlaywrightBrowserHost, createPaneProvider } from '@namzu/browser'
import type { PaneChannel } from '@namzu/browser'

declare const channel: PaneChannel // relays to the app that owns the tabs

const host = new PlaywrightBrowserHost({
  provider: createPaneProvider(channel),
  sites: { 'https://example.com': 'act', '*': 'ask' },
})
```

`capabilities.engine` is `pane`. Everything above the context (snapshots, refs, the site policy, the sign-in classifier, dialogs, the credential rules) is unchanged.

**The channel.** `PaneChannel` is the narrow surface the app offers: `listTabs()`, `cdp(tabId, method, params?, sessionId?)` (a protocol command on a tab's page, or on a child session of it), `onEvent`, `onTabAdded`, `onTabClosed`, `onClose` (the link to the app is gone; it is what ends a command still waiting on a relay that went away, so a relay must implement it), and `close()`; optionally `openTab(url?)`, `closeTab(tabId)` and `onDownloadRefused`. It is an in-process object; an app whose tabs live in another process writes a relay that implements it. The first `cdp` call on a tab attaches to it, and events for the tab follow. A `Target.attachedToTarget` event makes its child session available for commands immediately, so the driver can enable its domains before the child emits its own events. A tab the app holds back (`paused: true` on `onTabAdded`, for a popup) sends nothing until the agent's first `Runtime.runIfWaitingForDebugger`, so the host's request screening is installed before the popup's first request.

**The transport.** `createPaneTransport(channel)` makes the tabs look like one Chromium to `chromium.connectOverCDP(transport, { noDefaults: true })`: it answers the browser-level conversation itself (version, target list, auto-attach, the page targets) and forwards everything below a page to the channel by session id. A tab's fake target id is its real main-frame id. When no page is registered, the transport tries the channel’s current tabs again. With `openTab` and `closeTab`, the app owns additional tab creation and removal. A tab the app adds or removes reaches the host as a page that opens or closes.

**Opening an address.** In a pane without `openTab`, `navigate` and `tabs new` with a URL select an existing tab with the same address, including its query and fragment, and read the page without reloading it. If the address is different, the host navigates the active tab. If the pane is empty, open a tab there first.

**What is never sent.** The transport refuses, before the channel sees them, `Storage.*`, `IndexedDB.*`, `Debugger.*`, `Tracing.*`, `SystemInfo.*`, `Browser.*` (except the page's own window), reading or writing cookies, clearing the browser cache, `Page.setDownloadBehavior`, `Security.setIgnoreCertificateErrors`, and a non-empty `Emulation.setUserAgentOverride`; no browser-level method that reaches outside the pane (new contexts, closing the browser) is answered. A page-level debugger would answer all of them; the agent has no use for them and the host never sends them. Pass `refuse` to `createPaneProvider` to change the table.

**Screening.** Request interception (`context.route`, which the site policy's check before a request leaves runs on) works over a page-level session: it is `Fetch.enable` on each tab. The provider reports `policy: 'external'`: the app is expected to enforce landing rules too, as a second layer, and a context that cannot intercept requests is tolerated, the check after the navigation lands still running.

**Downloads.** The pane never downloads files. The app reports a refusal through `onDownloadRefused` and the host tells the model once, in the same words as for the other engines.

**Letting go.** `dispose()` and `close()` disconnect Playwright and call `channel.close()`; the tabs stay open, they are the person's.

**A pane first, the plan's browser after.** `preferredProvider` is tried before the plan's own browser, which stays as the way back. If its `open` fails (the app has no window, another tool holds the page), the next result carries one line, "The Browser pane could not be used (reason), so Namzu opened its own browser.", and a typed `paneFallback: { reason }` field once the plan's browser opens. The optional `onPaneFallback` diagnostic callback receives `{ stage: 'open', category }` without a page address. With a `preferredProvider` the host does not report the plan's `unavailableReason` before the first call, so a computer with no browser of its own can still use the pane; the refusal comes when both are out. `host.where` is `pane`, `own` or `unknown` (before the first call that needs a browser), and `host.prefersPane` says a pane is waiting to be tried. While the browser runs in the pane the sign-in notice names no terminal login command. The command line's desktop host uses this with a channel that relays to the app over its ACP connection; see [The agent's browser in the pane](../cli/desktop.md#the-agents-browser-in-the-pane).

The suite runs the whole end-to-end host contract on this path: `NAMZU_BROWSER_E2E=1 NAMZU_BROWSER_E2E_PANE=1` runs `host.test.ts` with the context coming from a pane channel backed by a real Chromium's protocol (one browser-level socket, one flat session per page), and `pane.test.ts` covers what is particular to a pane. The transport's own logic is unit-tested over a fake channel.

## Profiles and leases

```text
NAMZU_HOME/browser/
  profiles/<name>.json                 { v: 1, name, engine, userDataDir, browser, createdAt, lastLoginAt? }
  profiles/<name>/                     the browser's user data directory
  leases/<name>/<pid>-<session>.json
```

Profile names are lowercase words joined by single hyphens, at most 64 characters. Every directory is created `0700` and every file `0600`: the user data directory holds the site's cookies. `BrowserProfileStore` lists, creates (`ensureLocal`), marks a sign-in (`markLogin`) and removes profiles; `remove` refuses while any live process holds a lease.

A local profile can be open in one browser at a time. The host takes an exclusive lease before launching; a live lease held by another process, or by another session of this one, is a `ProfileBusyError` naming the holders. A lease whose process has exited is removed on the next look. Chromium's own profile lock, if it trips anyway, is reported as `ProfileBusyError` too.

## The site policy after the fact

The gate decides whether a call may run. The host decides whether the page the browser actually ended up on may stay, and whether the live page may be changed. `BrowserSitePolicy` reads the same site keys as the gate's site rules (`https://github.com`, `https://*.example.com`, `http://localhost:*`, `*`), canonicalised by the SDK's `canonicalizeBrowserSitePattern`. A matching `deny` wins; otherwise the most specific key; otherwise `*`; otherwise `ask`.

| Level | Open | Stay after a redirect or popup | Act |
| --- | --- | --- | --- |
| `deny` | refused, nothing loaded | cleared | refused |
| `read` | yes | yes | refused (`browser_site_denied`) |
| `ask` | yes (the gate reviewed the call) | only if the caller asked for that origin this session | yes (the gate reviewed the call) |
| `act` | yes | yes | yes |

- `navigate` and `tabs new` record their target's origin as asked for.
- Every top-level request (a link, a form, a script moving the tab, a popup's first load) is screened before it is sent. One the policy does not allow is aborted, so its address, and anything a page put into it, never reaches the network; the tab stays on its page and the result says what was blocked.
- A server redirect is not screened by Playwright's routing, so every committed main-frame navigation is checked when it lands. A page that may not stay is cleared to `about:blank` and the result says so.
- Internal error pages from failed loads are cleared silently, so the next successful navigation carries no clearance notice from those failures. Identical policy clearance notices appear once per result.
- Non-web schemes (`file:`, `chrome:`, `data:`), cloud metadata addresses and error pages never stay. A `blob:` document is judged by the origin inside it.
- Before every `browser_act`, the call's `origin` must equal the live page's canonical origin (`browser_origin_mismatch` otherwise), and that origin must be at `ask` or `act`.

Screening every request through Playwright's routing turns off the browser's HTTP cache for the session.

## A person is needed

After every navigation and every action, the host reads the page and `classifyHumanRequired` decides whether it needs a person. All of it is read by the host; nothing the model says reaches the classifier.

The exported `BrowserPageSignals` type carries optional `status`, `wwwAuthenticate` and `proxyAuthenticate` fields for the main document response. The host reads the two challenge headers from that response. It uses Chromium's document loader ID to keep those signals on the current document through a failed navigation, a history command with no destination, or a same-document URL change. A new document response replaces them; a back-forward cache restore reuses the signals recorded for that document. If a page moves without a new response and the restored document cannot be identified, the host fails the call rather than reporting successful access.

| Reason | Signal |
| --- | --- |
| `http-auth` | the main document returned 401 with a non-empty `WWW-Authenticate` header, or 407 with a non-empty `Proxy-Authenticate` header |
| `captcha` | a visible frame (at least 30×30) served from `challenges.cloudflare.com`, `hcaptcha.com`, `arkoselabs.com`, `funcaptcha.com`, `recaptcha.net` or `google.com/recaptcha/`; an invisible-badge frame (`size=invisible`) is not |
| `bot-block` | the title is a known interstitial ("Just a moment...", "Attention Required! \| Cloudflare", "Access denied", …), anchored so a page about access control does not match |
| `two-factor` | a second-factor address (`/two-factor`, `/2fa`, `/mfa`, `/otp`, `github.com/sessions/two-factor`), or a visible one-time-code field on a sign-in address or bare HTTP 401 page |
| `sign-in` | a sign-in address (`/login`, `/signin`, `/sign-in`, `/auth`, `/sso`, `/oauth/authorize`, `accounts.google.com`, `login.microsoftonline.com`, `github.com/login`, …, plus `signInAddresses`), or a visible password field on a bare HTTP 401 page |

The call throws `BrowserHumanRequiredError` (`code: 'browser_human_required'`) with the reason, the origin, the profile and `loginCommand` (`namzu browser login <profile> <origin><path>`, query dropped). The SDK tool turns it into a failed result carrying `data.handoff = { kind: 'human-required', reason, detail: { origin, profile, loginCommand } }`. The page is left as it is, so a person at a headed window can finish the sign-in there.

When Chromium rejects a navigation with `ERR_INVALID_AUTH_CREDENTIALS` before the page loads, the host also reports `http-auth`. The handoff uses the requested address for its origin and login command.

`peekHumanRequired()` runs the same classifier on the page that is already open and answers `still-required`, `cleared` or `unknown` (the browser is not running, no page is open, or the page cannot be read). It starts nothing, never navigates, types or clicks, and reads no cookies or storage; a host application uses it to notice that a person has finished a sign-in.

Password and one-time-code inputs on an ordinary content page do not alone trigger a page-wide handoff. This lets the host read and navigate component galleries and settings pages that display credential controls. The host refuses actions targeting those controls, button clicks in forms that contain them, Enter keys and `type` submission in those forms, and keys sent without a ref while the focus is on a credential field. Unrelated page controls remain usable. These structural checks do not prevent arbitrary page JavaScript from submitting stored values after an allowed click. A page-created dialog can be accepted or dismissed by the agent. Refusals on an ordinary content page are ordinary tool errors, not a sign-in handoff. A site with an unusual sign-in address can be added through `signInAddresses`. Unless `signInDetection` is `'address'` the path patterns above are not evidence by themselves (the host list and `signInAddresses` still are), and `signInNotice(signals, options, loginCommand)` gives the once-per-address message for a page that shows a credential field without stopping the call.

A bare 401 or 407 does not prove that a password prompt exists. If the page has an independent sign-in, second-factor, CAPTCHA or bot-check signal, that handoff still wins. On a bare 401, a visible password or one-time-code field is such a signal. Otherwise the host fails the call with the HTTP status and says that access was denied or the response is incomplete; it does not hand the user to a password prompt or return the denial page as a successful navigation. Chromium may reject a 407 before it loads the page (`ERR_UNEXPECTED_PROXY_AUTH`); the host reports that as an HTTP 407 proxy access failure as well. The SDK tool carries those host errors as failed tool results, without `data.handoff`.

**Credential fields.** `click`, `hover`, `type`, `fill_form`, `press` and `upload` refuse a target that is `type=password`, has `autocomplete` `current-password`, `new-password` or `one-time-code`, or is named like a one-time code (`otp`, `totp`, `2fa`, `verification code`, …), before anything is typed, whatever the gate allowed. A `fill_form` that includes one fills nothing. A `press` without a ref takes only Escape, Enter, Tab, Shift+Tab, PageDown, PageUp, Home, End or Space and first reads the focus in every frame (through open shadow roots and same-origin frames): any such key is refused while the focus is on a credential field, Enter is refused while it is on a field of a form that holds one, and Enter and Space are refused when the focus sits on an element that is not a control, frame or tab stop, which is what a host with a closed shadow root looks like from outside. Any other key needs a ref, and a ref is checked as before.

## Snapshots

`snapshot` takes `page.ariaSnapshotJSON({ mode: 'ai', boxes: true })` and renders it one element per line:

```text
- heading "Example Domain" [level=1] [ref=e3]
- paragraph [ref=e4]: This domain is for use in documentation examples without needing permission.
- link "Learn more" [ref=e6]:
  - /url: https://iana.org/domains/example
```

Refs are Playwright's. They stay the same across snapshots for an element that stays, and after a navigation they may carry a frame prefix (`f2e17`). An action resolves a ref with Playwright's `aria-ref=` selector, and only a ref the latest snapshot showed is accepted; anything else is `browser_stale_ref`.

A control's line carries what it holds: a text field its text (a textbox with nothing in it ends `[empty]`), a slider its position, and a native select its chosen option(s) as the value with the options listed beneath it, the chosen ones marked `[selected]`:

```text
- combobox "Plan" [ref=e7]: Gold
  - option "Free"
  - option "Gold" [selected]
```

The browser reports a select's options with empty boxes, which the filter below would read as invisible, so an option under a combobox or listbox is never dropped for its size. A select with more than 40 options lists the chosen ones and the first others up to 40, and says how many were left.

Left out of the text:

- `aria-hidden` subtrees (`display: none` and `visibility: hidden` are already outside the accessibility tree);
- the own text of an element nobody can see: at most 1 pixel wide or high (the "visually hidden" pattern), entirely outside the document, fully transparent (itself or through an ancestor), text smaller than 2 px, or text in a transparent colour. Visible children of such an element are kept.

The value of a password or one-time-code field the host can identify is shown as `[value hidden: password or one-time code]`: the accessibility tree carries an input's value as its text, and an autofilled profile would otherwise hand the model the password. Closed shadow roots and page-drawn text are outside this DOM-based redaction.

Screenshots mask the `input` and `textarea` elements that Playwright can locate in the page and child frames, including screenshots of one element, and that the credential classifier names a password or one-time-code field (a field that cannot be asked is masked too, up to 200 inputs per screenshot); other inputs stay readable. This includes ordinary DOM and open shadow roots, but not controls inside a closed shadow root or credential text drawn elsewhere. A screenshot is therefore not a complete secret-redaction boundary; the model may still see page pixels outside those locatable controls.

The page-reading scripts run in the page's own JavaScript world, so a hostile page can defeat the invisibility filter. It is hygiene; the boundary is the gate, the origin check, the credential refusal and the untrusted envelope the SDK wraps around every snapshot.

A snapshot longer than a page (`snapshotMaxChars`, at most 20 000) is cut at a line boundary and returns `nextCursor`; `snapshot` with that cursor returns the next page. A cursor from an older snapshot is refused. At most 400 000 characters are kept, with a note at the end. `snapshot` with `ref` returns that element's subtree, cut from a whole-page snapshot so the other refs stay valid.

## Waiting for the page, and what an action did

Nothing waits a fixed time. After an action, a navigation and a `wait_for` with `stable`, the host waits until the page is quiet: no change to the document (a mutation clock started on every new document) and no document, script, stylesheet, `fetch` or XHR request in flight for 250 ms, counted from the start of the wait so an event the browser has not announced yet (a popup, a download, a dialog) has that long to arrive. The wait is capped, at 2 s after an action and 5 s after a navigation (`wait_for` with `stable` takes `timeMs`, default 5 s); a page that animates or polls forever hits the cap, and the result says the page was still changing. The wait is `waitUntilQuiet` in `src/settle.ts`, written over an injected clock and probe so its tests move a fake clock and never wait. A `navigate` also waits for the `load` event (up to the cap) first, and says so when the page has nothing to read yet. When it has something to read, the result is the page's snapshot (the full view, paged like any snapshot), so the model does not spend a request to read what it just opened; an unreadable page returns the header only.

Around each `browser_act` the host reads the tree before and after (the same capture a snapshot uses, so credential values stay hidden) and `diffLines` compares them as a multiset of trimmed lines. The host compares each action ref in the live tree with the role and accessible name shown for that ref in the current tab and navigation. Internal reads used to compute an effect do not replace those observed bindings. The action is refused before dispatch if a ref no longer matches. From the moment an action starts until its settle wait ends the tab records the requests the page starts, counting only resource types `fetch`, `xhr` and `document` (a navigation or form post; `ping`, image, media, font, stylesheet, script, websocket, event stream and other are ignored). When the tree and address show no change and no new tab opened, `buildEffect` puts the first three as `{ method, path }` (path only, query and fragment dropped) and the total in `requestCount` on `BrowserEffect`; otherwise it leaves them out, because the page's own changed lines already say the action worked. When a dialog holds the page, the action result includes its type and message. The effect reports dispatch and the pending dialog without waiting to compare the page trees. Dispatch and settle state are still reported if the host cannot read the tree. A `delta` snapshot compares against the whole-page tree last shown to the model for that tab.

## Reaching elements

`click` and `hover` aim by what the element is (see [Reaching the element](browser-tools.md#reaching-the-element)). A trial action (`trial: true`) runs first; if it fails, nothing was done and the error is `browser_no_effect` with the cause in a clause (another element covers it, not visible, disabled, still moving, left the page, not ready in time). A failure of the real action is `browser_no_effect` only when it is a timeout whose call log never reached Playwright's "performing … action" line; any other failure is `browser_outcome_unknown`. Typing with `keys` is always unknown once it has started, even when the timeout's log shows no input line, because part of the text may already be in the field (a retry with `append` would repeat it).

What the engine does for the cases that are hard to reach, recorded by `src/__tests__/e2e/reach.test.ts` (`pnpm --filter @namzu/browser test:e2e:reach`):

| Case | What happens |
| --- | --- |
| Cross-origin iframe | The snapshot includes the frame's content with `f<N>e<M>` refs, and click and type by ref work inside it. Lookup by role, name or text covers the main frame only, so it finds nothing in the frame. |
| Button in an open shadow root | It has a ref, and role/name lookup finds it. A closed root is not in the tree at all. |
| Control drawn on a canvas | Nothing appears in the snapshot: no ref, no name, no text. Namzu has no coordinate click, so it cannot be addressed; the model should say so. |
| Link that opens a tab | The new tab is adopted (`t2`) and announced in the result, the old tab stays active, and `tabs select` moves to it. Refs are cleared by the switch. |
| Covered control | Click and hover fail the trial and report `browser_no_effect`. |

## Tabs, dialogs, downloads

- Tabs are `t1`, `t2`, … A popup becomes a tab the host owns and does not become active; the result says it opened. A popup whose first load the policy stops never opens.
- A `beforeunload` prompt is accepted so the approved navigation proceeds, and the result says so. Any other dialog pauses the page: the result says one is open, a snapshot shows its type and text, and every other `browser_act` is refused until `browser_act dialog` answers it. `accept: true` accepts an alert or a confirm, and accepts a prompt with `promptText` (empty when omitted); `accept: false` dismisses it. A prompt whose message asks for a password, passcode or one-time code is refused when `promptText` is given (`asksForCredential(message)` is the check), with a result that says nothing was typed and leaves the dialog open; `promptText` on a dialog that is not a prompt is refused the same way. A second dialog that opens while one is held is dismissed, and a navigation dismisses the held one.
- Downloads are cancelled (`acceptDownloads: false`; the Windows engine refuses them in the browser) and reported by file name.
- `upload` sets a file input directly, or answers the file chooser a click on the element opens.
- `back`, `forward` and `reload` return when the navigation commits, after waiting at most 5 seconds for the document: a page restored from the back-forward cache fires no `domcontentloaded`.

## Errors

| Error | When |
| --- | --- |
| `BrowserUnavailableError` (`browser_unavailable`) | the plan is unavailable, the browser binary is missing (the message names `namzu browser install`), or it could not start |
| `ProfileBusyError` (`browser_profile_busy`) | another holder has the profile |
| `BrowserOriginMismatchError`, `BrowserStaleRefError`, `BrowserHumanRequiredError`, `BrowserSiteDeniedError`, `BrowserOutcomeUnknownError` | the SDK's structural refusals; the tools recognise them by shape |

An action that fails after it started (a click that timed out after the pointer went down, a form half filled) is `browser_outcome_unknown` with `retrySafety: 'unsafe'`. Everything that can refuse — the ref, a credential field, whether the element can be clicked — is checked first, so a refusal means nothing happened.

## The Playwright pin

`playwright-core` is pinned exactly, at `1.63.0` (`PLAYWRIGHT_CORE_VERSION`), whose Chromium is build 1243. The ai-mode snapshot is public API in that version; the `aria-ref=` selector is not documented. A unit test fails when the installed version differs from the constant, and the E2E contract test resolves a ref through the selector, so an upgrade has to pass through both. The fallback, should the selector go, is CDP `Accessibility.getFullAXTree` and `DOM.resolveNode`, behind `src/snapshot.ts`. Two behaviours of this version are relied on: a snapshot of one element replaces the page's ref table, and a snapshot waits forever while a dialog is open.

## Tests

`pnpm --filter @namzu/browser test` runs the unit tests: the classifier over the fixture pages' signals, the quiet-page wait over a fake clock, the policy, detection over injected environments (WSL networking mode, interop socket, mount root, Edge), profiles and leases, snapshot rendering and paging, the pin, the bridge's command-line encoding and line framing (an 8 MB line in odd-sized chunks), the bridge's process protocol against a stand-in, and the relay's refusals. `NAMZU_BROWSER_E2E=1` adds the end-to-end suite, headless, against a local fixture server with two origins (`127.0.0.1` allowed, `localhost` not); it needs the Chromium build in the Playwright cache and downloads nothing. `NAMZU_BROWSER_E2E_HEADED=1` with a display adds a headed run. `NAMZU_BROWSER_E2E_PANE=1` runs the same host suite through a pane channel. The on-demand web benchmark is separate: `scripts/bench-web/bench.mjs` drives the real terminal app through scored tasks against `packages/browser/test/fixtures/bench-site/` (a site that scores each step from its own event log) and two public pages, through a recording proxy that alone reads the API key; it calls a real model, costs money and never runs in CI. `NAMZU_BROWSER_WSL_E2E=1` (`pnpm --filter @namzu/browser test:e2e:wsl`) runs the Windows engine on a real WSL machine: the bridge relaying 5 MB and nine-frame messages through PowerShell, headless Chrome through the fixture server (reached through WSL's localhost forwarding), downloads refused, two holders sharing one browser, the bridge killed with and without `keepOpen`, and Edge when installed; `NAMZU_BROWSER_WSL_E2E_HEADED=1` adds a visible window. Its profiles are `namzu-test-e2e-*` and are deleted afterwards.
