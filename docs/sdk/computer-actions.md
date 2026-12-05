---
type: Reference
title: The computer_use tool
description: What createComputerUseTool shows the model and accepts — fitted, numbered screenshots and the coordinate contract, a screenshot after every action, batches, zoom, wait, windows, a window's controls by ref (ui_snapshot, ui_act), read-only classification, asking once per session before the screen is shared, provider gating, and exact per-host action declarations.
resource: packages/sdk/src/tools/builtins/computer-use.ts
tags: [sdk, computer-use, tools, capabilities]
generated: { by: human:bahadirarda, at: 2026-09-24T00:00:00Z }
---

# The computer_use tool

`createComputerUseTool(host, options?)` turns a
[`ComputerUseHost`](computer-use-host.md) into the `computer_use` tool. The
host owns physical pixels and input events; the tool owns everything the
model sees: how big a screenshot is, what a coordinate means, when the screen
is shown again.

## Screenshots and the coordinate contract

A model answers in the pixels of the image it was shown. Send it a native
3440x1440 capture and the provider shrinks it first (Anthropic's API refuses
an oversized computer-use tool result outright; OpenAI's `auto` detail may
pick a 512-pixel view), so every coordinate comes back in a space the host
never saw and clicks land systematically off target.

So every capture is fitted before the model sees it, to the largest
aspect-preserving size within `screenshotLimits`. The size rule is Anthropic's
published reference implementation (`screenshotTargetSize`), ported exactly:
neither side, padded to a multiple of 28, above `maxLongEdge`, and no more
than `maxTiles` 28-pixel patches.

| Limits | Long edge | Patches | 3440x1440 becomes | 1920x1080 becomes |
| --- | --- | --- | --- | --- |
| `STANDARD_SCREENSHOT_LIMITS` (default) | 1568 | 1568 | 1568x656 | 1456x819 |
| `HIGH_RES_SCREENSHOT_LIMITS` | 2576 | 4784 | 2576x1078 | unchanged |

The standard limits are taken unchanged by every current vision model: they
are Anthropic's standard tier, and inside OpenAI's `detail: "high"` budget
(2048 px, 2 500 32-pixel patches). The high-resolution limits are for a model
known to take them: Anthropic's 4.7 and later models. A standard-tier model
rejects such an image in a tool result, OpenAI shrinks anything over 2048 px,
and a request carrying more than 20 images caps each at 2000 px.

`screenshotLimits` is either one set of limits or a function returning them,
asked before every capture. `screenshotLimitsForModel(model)` is the rule the
CLI uses: the high tier for an Anthropic model of version 4.7 or later (a vendor
prefix, a `.` or `-` separator and a dated suffix are all read), the standard
tier for every other model and for one it does not know, because a wrong
"high" costs a rejected result and a wrong "standard" only costs detail. The
CLI passes `() => screenshotLimitsForModel(turnModel)`, so Auto routing or
`/model` changes the tier with the model. A 3840x2160 display is shown at
1568x882 on the standard tier and 2576x1449 on the high one: about 1.6 times
the pixels on each side, at roughly three times the image tokens (1 568 versus
4 784 patches at most), which is why the tier follows the model and is not a
default.

Each screenshot is numbered (`s1`, `s2`, …) and its tool result starts with
one line of text before the image:

```text
Screenshot s3: 1568x656 pixels, showing the 3440x1440 display. Send coordinates in this image's pixels (x 0–1567, y 0–655); the tool maps them onto the display.
```

When the display is at least twice as large as the image (a 5120×1440 ultrawide
fitted to 1568×441, a 3.3 times shrink), the line ends with a sentence saying
so: `The display is 3.3 times larger than this image, so small text is hard to
read here.` On a host that captures a single window it adds a pointer to a
window screenshot of the application in use (`list_windows`, then `screenshot`
with its `window_id`), which is close to full size, in place of a pointer to
`zoom`. A smaller shrink adds nothing.

Every x/y the model sends is a pixel of the latest screenshot (or of the one
named in `screenshot_id`), never a screen pixel. The tool maps image pixel
`x` to display pixel `floor((x + 0.5) × displayWidth / imageWidth)` — the
centre of the area that pixel showed — and the reverse mapping returns the
same image pixel, so a click lands within one screenshot pixel of what the
model saw. A coordinate past the image's far edge is refused, not clamped:
it was read off some other image, and acting on it would click somewhere the
model never looked. Before the first screenshot, an action that takes
coordinates, `cursor_position`, `type_text` or `key` (which go to whichever
window has focus after a display capture) is not sent. The tool takes the display
screenshot and returns it as the result of that call, with a line that says
plainly that no screenshot had been taken yet, so nothing was clicked or typed,
and that the model should choose the target on the screenshot that follows and
send the action again. The model gets the frame without a separate screenshot
call, and never clicks on coordinates it chose without seeing the screen. In a
batch, the actions before the first such input run, the screenshot is taken after
them, and the result says which actions ran and which did not. The old refusal
("take a screenshot first") remains only where the host has no display screenshot
to take. `cursor_position` reports in screenshot pixels.

The latest screenshot's size is also pinned into the turn's working memory
(`computer_use.screenshot`), so it survives compaction when older images are
cleared.

On a host with `windowCapture`, `list_windows` then
`screenshot {window_id:"…"}` captures pixels for that named window. Its frame id binds
the PNG, PID and window handle together. Pixel actions from that frame map
from the fitted model image back to the driver's exact window PNG, then use
window-scoped input. This matters when the driver already shrank the window
and the SDK fits it a second time. The tool refuses an older window frame,
and the host refuses one after the window moves, is minimized, is replaced,
or its driver session restarts. On top of that, the tool checks the window list
just before a click, drag or scroll on a window screenshot and refuses when the window moved,
was resized, was minimized or closed; this check is best effort (a list that fails lets the
click through, and a click on a display screenshot is not checked against moved windows). A window id may be written however the model has it
(`0x2b040a`, `2819082`, a bare number, or an object such as `{ "hwnd": 2819082 }`):
the tool remembers a window by its number, so a read of its controls, a screenshot
and a click agree whichever spelling each used. Post-action screenshots of a window frame
capture that same window. A plain `screenshot` captures the display only when
the host offers display screenshots. A window-only host requires `window_id`
and can still offer scoped clicks, dragging, text and keys. Neither a failed
window capture nor a stale action silently falls back to full-desktop input
or capture.

The PNG work uses [`fast-png`](https://github.com/image-js/fast-png) and
[`pica`](https://github.com/nodeca/pica) (Lanczos-3, pure JavaScript with a
bundled WASM kernel; both MIT), loaded only when a capture has to change size.
Neither needs a native build. A 3440x1440 capture takes about 190 ms to
decode, resize and encode; one that already fits is passed through untouched.

## A screenshot after every action

An action that changes something — a click, a drag, a scroll, typing, a key,
`focus_window` — and `wait` return a new screenshot after `settleMs` (500 ms
by default), so the model does not spend a round trip asking for one. The
wait is the host's: a host that can tell when the window stopped changing
(`ComputerUseHost.settle`) ends it early, one that cannot waits the full
`settleMs`, and the description tells the model to add no `wait` of its own
after an action. A pixel click, drag or scroll whose result picture is
identical to the one before it adds `No visible change: …` to the text (and
`noVisibleChange` to the data). The line compares the whole batch's start and
end and only says the screen looks the same, so the model checks with a fresh
look; it does not tell the model to avoid repeating a click. `screenshotAfterActions: false` turns this off. If only that screenshot fails,
the action still reports success and the text says to take one.

## Actions

| Action | Fields | Returns a screenshot |
| --- | --- | --- |
| `screenshot` | `window_id` (optional; only on a host with window capture) | itself |
| `zoom` | `region: { x, y, width, height }` | a closer view, not a new coordinate space |
| `cursor_position` | — | no |
| `mouse_move` | `to` | yes |
| `mouse_click` | `at`, `button` (left when omitted), `count` (1 to 3 clicks in a row, 1 when omitted; only on a host that declares `maxClickCount`) | yes |
| `mouse_drag` | `from`, `to`, `button` (left when omitted) | yes |
| `scroll` | `at`, `direction`, `amount` | yes |
| `type_text` | `text`, optional `delivery_mode` on a window screenshot | yes |
| `key` | `keys`, optional `delivery_mode` on a window screenshot | yes |
| `wait` | `ms` (at most `maxWaitMs` per call, 10 000 by default; a batch's waits share it) | yes |
| `list_windows` | — | no |
| `focus_window` | `window_id` | yes |
| `ui_snapshot` | `window_id` (optional; the window in front without it), `root` (a region's ref), `offset`, `query` | no — the window's controls as text |
| `wait_for` | `until`, `match`, `role`, `window_id`, `timeout_ms` | no — the window's controls as text, as `ui_snapshot` |
| `ui_act` | `ref`, `action`, `value` (for `set_value`), `intent` (only with an advisor) | yes |
| `ui_do` | `target`, `action`, `value` (for `set_value`), `window_id` (only with an advisor that acts) | yes |
| `batch` | `actions` | one, at the end |

Coordinate actions, `type_text`, `key`, `zoom` and `batch` take an optional
`screenshot_id`. For text and keys, the id selects whether input targets a
captured window or the display's focused window.

`zoom` crops a display region at full physical resolution (through
`captureRegion` when the host declares `regionCapture`, otherwise from a
fresh full capture). For a window frame, it crops the captured window PNG
without taking another driver snapshot, which preserves its capture token.
Both paths fit the crop without enlarging it. Coordinates still refer to the
screenshot it came from; zoom never starts a new coordinate space. The tool
description presents `zoom` as the way to read small text that the window's
controls (`ui_snapshot`) do not name, not as a step before acting. Likewise it
no longer asks for a screenshot before the first pixel click: an action that
changes something already returns one, and a coordinate sent before any
screenshot exists is still refused with that reason.

`list_windows` and `focus_window` are offered only when the host declares
`windows` and implements both methods. The list gives each window's id,
title, application, pid, focus and where it sits on the latest display screenshot,
inside an untrusted-content frame (`<namzu-untrusted-<nonce> kind="desktop-windows">`,
the real closing tag bound to a per-render nonce nothing in the title can
predict — see [Cross-session peer messaging](peer-messaging.md#the-real-delimiter-is-a-per-render-nonce-not-a-fixed-keyword)
for why): a title is whatever the application shows, a web page's title in a
browser window included. `focus_window` fails when the window in front
afterwards is not the one asked for, and says which one is.

After a window screenshot, `list_windows` omits display-relative positions:
there is no whole-display image to place the other windows on. The same
applies to UI-tree `@(x, y)` annotations until a display screenshot is taken.

Window-scoped `type_text` and `key` target the captured PID/HWND; the tool
refuses terminal windows, editors and browsers ([Application tiers](#application-tiers)).
The driver cannot safely bind a
single foreground focus-and-type action to that window, so these actions do
not accept an `at` point. Text and keys default to background delivery. In an
application that takes them, `delivery_mode: "foreground"` on a window
screenshot makes the Windows driver
recheck the PID/HWND and briefly bring that exact window to the front to
send the input. `delivery_mode` on a display screenshot is refused. A
background keyboard action that the driver refuses has not sent the input;
use a fresh window screenshot before a foreground retry. `mouse_move` and
`cursor_position` require a display
screenshot because the Windows driver has no real OS cursor move in window
scope. If a browser permission bubble is drawn outside its native window,
the window capture may not show it; the capture result says so when the driver
reports that limitation. The pinned driver can also fall back to a screen
region when native window capture fails, and does not expose whether that
region was covered by another window. If the image is blank or shows another
window, stop pixel actions, focus the target and capture it again. A deliberate
plain screenshot gives the broader display view when it is needed.

Hosts that set `windowScroll: false` refuse scoped pixel scrolling before a
batch starts. A host that can deliver it safely may leave the flag unset or
set it to `true`.

`count` makes a double-click (2) or a triple-click (3). A host declares how many
clicks in a row one `mouse_click` may make with `maxClickCount` (1, 2 or 3);
absent means 1. The tool offers `count` to the model only above 1, and refuses a
`count` above the cap with a message naming it before the host is reached, so a
host that only clicks once never receives a multi-click. A `count` above 1 needs
the left button; right and middle are refused. The tool sends `count` to the host
only when it is above 1, in a batch item as well, so a single click is the same
action it always was.

The pinned Windows driver uses only background pointer delivery for scoped
clicks and drags. Foreground pointer events do not prove which window is
under the cursor when an overlay covers the point. If the driver refuses a
window click or drag, inspect a fresh image or use a UI control ref; take a
deliberate display screenshot before display input if needed. The driver
(version 0.38 and later) scrolls a window itself, by posting the scroll to it,
so scoped pixel scrolling works in the background and `windowScroll` is `true`.
The point of `at` is sent to the driver only when the scroll runs in the
foreground, where it picks a nested scrolling surface; in the background the
whole window scrolls. `amount` is in ticks, split into calls of at most 50. On
a browser page the tool only looks (see [Application tiers](#application-tiers)).
`focus_window` followed
by automatic capture returns pixels for that window on a host with window capture.

## A window's controls

When the host declares `uiTree` and implements `uiSnapshot` and `uiAct`,
the tool offers `ui_snapshot`, `ui_act` and `wait_for`, and tells the model to
work tree-first: `list_windows`, then `ui_snapshot`, then `ui_act` by ref,
confirming by the action's own read-back, by `wait_for`, or by a window
screenshot. This reaches a window behind others, does not move the user's
pointer or take their screen, and does not depend on coordinates; several
`ui_act` steps fit in one batch. Coordinates are for a window whose tree has
no usable controls. The first `mouse_click` in a captured window gets a
reminder appended to its result (once per window, never a refusal): that the
window has controls with refs, or that it has not been read yet.

`ui_snapshot { window_id }` reads one window's accessibility tree and shows
it as indented text, one control per line:

```text
UI snapshot u2 of window 0x3c40f70: 51 controls shown, 36 with a ref you can pass to ui_act. A ref names its control and stays usable after later snapshots; if the control has gone or several fit, ui_act says so (STALE_REF, AMBIGUOUS_TARGET) and nothing is sent.
@(x, y) is a control's centre on screenshot s2, for a click when ui_act cannot reach it.
<namzu-untrusted-7f3a9c21 kind="desktop-ui" window="0x3c40f70">
…
Application "ApplicationFrameHost"
Window "Hesap Makinesi"
  Text "İfade değeri 125 × 8="
  [e43] Text "Ekran değeri 1,000" [invoke] @(81, 71)
  [e65] Button "Beş" [invoke] @(64, 188)
  [e72] Button "Sıfır" (disabled) [invoke] @(64, 236)
</namzu-untrusted-7f3a9c21>
```

- Only a control the host can act on gets a ref, and a region an outline left
  unexpanded. A ref names its control: the same host ref keeps its number in
  every later snapshot, a number is never given to another control, and a ref
  no snapshot showed is refused. Whether the control is still there is the
  host's answer when `ui_act` runs: it finds the control again by its evidence
  or fails with `STALE_REF` (gone) or `AMBIGUOUS_TARGET` (several fit), in both
  cases sending nothing, and the step's text starts with that code.
- A nameless control nothing can be done with is left out and its children
  move up a level. Names and values are cut to one line of 64 characters.
- `@(x, y)` is the control's centre on the latest display screenshot, for
  the rare control `ui_act` cannot reach; it is omitted after a window-only
  screenshot or before the first display screenshot.
- Everything the application wrote sits inside an untrusted-content frame;
  the header, refs and positions are the tool's. A name cannot close the
  frame early.
- A large window comes back as an outline: the top levels, with each region
  that was left out marked `(+N more inside)` and given a ref.
  `ui_snapshot { root: "e12" }` reads just that region (a long one in pages:
  the text ends with `ui_snapshot {root, offset}` for the next), and every ref
  outside it stays valid. `ui_snapshot { query: "text" }` lists only the
  controls whose text matches, with the elements above them;
  `ui_snapshot { role: "Button" }` does the same by control type (several
  roles joined with a comma, and it combines with `query`). `ui_act` on a
  region is refused with how to open it. The header says how many controls were
  shown out of how many the window holds.
- A window read before comes back as what changed since that read, by default:
  `+` lines for controls that appeared, `~` for ones whose text, value or state
  changed, `-` for ones that went, or `no change since u3` when nothing did.
  Refs from the earlier read are used while the host still has them. `ui_snapshot { full: true }`
  lists the whole tree; a region, a filtered read, a read that was cut, and a
  window that mostly changed (the diff would not be shorter than the tree) are
  shown whole. The tool keeps the last whole read of each window for this.
- The text ends with the control that has focus (a `focused` state, when the
  host reports it) and any text selected in the window (`UiSnapshot.selectedText`),
  inside the same untrusted frame.
- The first window screenshot of a window nobody has read carries its controls
  in the same result, ahead of the picture, so the model starts from names. A
  host that cannot read the tree, or a read that fails, leaves the screenshot
  alone.
- The text is cut at 24 000 characters (about 7 000 tokens); the line that says
  so tells the model to drill into the region it needs. A host that stopped its
  own walk sets `truncated` and the text says so.

`ui_act { ref, action, value }` acts on one control: `invoke` (press a
button, open a menu item), `set_value` (replace a field's text with `value`),
`toggle`, `select`, `expand`, `collapse`, `focus`, `scroll_into_view`. An
action the control does not list, or `set_value` without `value`, is refused
before anything runs; in a batch that refuses the whole batch. The host's
refusal comes back in its own words (`that control is from an older UI
snapshot; take a new one`). It normally returns a screenshot afterwards.

### Naming a control in words: the advisor

`ComputerUseToolOptions.advisor` takes a `ComputerUseAdvisor`, a fast second opinion on which control an
intent names (a host runs a small decision model behind it). The tool never depends on it: one that
fails, is slow or is unsure is the same as none, and with no advisor the tool has neither field below.

- With any advisor, `ui_act` accepts `intent`, a few words on what the action is for. The advisor is asked
  `pick({ intent, candidates, chosen })` about the controls the latest reading of that window showed,
  where `chosen` is the ref the model itself used, and the tool does not wait for the answer or use it.
- With an advisor whose `acts` is true, the tool also offers `ui_do { target, action, value, window_id }`.
  It first looks for a unique exact name among the controls in the window's latest `ui_snapshot`
  that offer the action. It ignores case, surrounding whitespace and accelerator marks such as the
  ampersand in “Save &As”. When the target includes a role, as in “the Save As button”, the role
  must agree. The result says “ui_do chose <ref> by exact name”.
  If no control or several controls match exactly, the tool asks `pick({ intent: target, candidates })`.
  The advisor's best control must have a confidence of 0.85 or more and lead the next by 0.4 or more.
  Otherwise nothing is sent and the failure (`Not delivered`, safe to retry) lists the closest controls.
  Both paths act as `ui_act` on the chosen ref, including its checks for stale or ambiguous controls.
  Refused with no snapshot taken, with no control offering the action, and for `set_value` without `value`.

The advisor sees control refs, kinds and names (cut), never a screenshot. The CLI builds one from its
[`pick` decision point](../cli/decision-points.md#pick), which is on by default once a decision model is configured (`decision.points.pick: off` removes `ui_do`). Without a decision model the tool has no advisor, and the model acts by ref with `ui_act`.

### What an action reports about itself

A call that returned is not proof that its effect happened, so a step says
which of three things is known, and `data.steps[]` carries the same as
`delivery` and `retrySafety` (plus `readBack` when the host read one):

| Result text | `delivery` | `retrySafety` | Meaning |
| --- | --- | --- | --- |
| `done, verified (reads "Ada")` | `delivered_verified` | `safe` for an idempotent `set_value`, else `unsafe` | The host read the state back and it matches. |
| `sent, no effect seen. …` | `delivered_unverified` | `safe` | The window provably did not react: it never changed, no window opened, the text control held the same text. Sending it again is safe. The host has already sent it once more on the screen when the first try was a background one (see [the foreground ladder](foreground-ladder.md#an-input-that-had-no-effect)), so this is the answer after both tries. |
| `sent, not confirmed` | `delivered_unverified` | `unsafe` | The input went out (or may have) and nothing checked it. The model looks before repeating, because repeating can act twice. A failed read-back lands here, never in `not_delivered`. |
| failure, `Not delivered: …` | `not_delivered` | `safe` | The action was refused before any input, or a read-back proved nothing changed. Trying again, or another way, is safe. |

The driver cannot confirm a background input, so the host also reads the
window before and after it and judges by what the window shows. Typed text is
verified when that text (folded for case, spaces and operator glyphs, so `7*6=`
matches `7 × 6=`) is shown more often than before; a text of under three
characters counts only when the window shows it as a text of its own, and a
classic edit control must hold the text more often than before (a change
elsewhere in it, or growth alone, is not evidence); a press or a key is verified
when the window changed after it and then held still, and was not changing by
itself before it, or when a control only changed state (selected, disabled). The
evidence is the read-back (`reads "…"`). A change that does not show the typed
text, or a window that changes by itself, leaves the step `sent, not confirmed`
(a change that cannot be tied to the input says that sending it again could do it
twice): an unrelated change is never reported as the effect. `expand` and `collapse` are judged on their own, because the driver reports no
expanded state for a control: they are `done, verified` only when the window shows
what opened (a new window of the program, or controls that were not there) and shows
it again a moment later; a menu that opened and closed again, or a click after which
nothing showed, is `sent, not confirmed` with what was seen. The check is of the window's controls,
not of the clicked control's own state, so a control that appears for another reason in those
moments can read as opened; the screenshot after the step is the check. A window that never
changed at all is `sent, no effect seen`, and is the only unconfirmed result that
is safe to send again. For a classic edit control the host reads the control's own text.

A timeout or a lost reply after input went out is `delivered_unverified` /
`unsafe`, never `not_delivered`. A host that does not classify keeps the
plain `done`. `UiActResult` carries `delivery`, `retrySafety` and `readBack`;
`executeWindow` may return a `WindowInputResult`; a display action may
return `{ type: 'ok', delivery, retrySafety, detail }`. All are optional.

### wait_for

`wait_for { until, match, role?, window_id?, timeout_ms? }` replaces a fixed
`wait` when the model knows what it is waiting for. `until` is
`element_appears` / `element_gone` (a control whose name contains `match`,
optionally of `role`), `text_appears` / `text_gone` (a name or value contains
`match`) or `window_appears` / `window_closed` (a window title contains
`match`; needs `list_windows`). Matching is case-insensitive. The tool reads
the window every 500 ms until the condition holds and then returns the
window's controls as a fresh `ui_snapshot`, so the refs are usable at once.
`timeout_ms` defaults to 10 000 and never exceeds `maxWaitMs`. Running out of
time is a failure that says nothing was changed and shows the last read; a read
that itself fails is tried again, not taken as an answer. It is its own call
(not allowed in a batch) and is read-only.
On a window-only host, refs work even before the first image: the tool
captures the window named by `ui_snapshot` after acting when it has a window
id. If the host reports no window id, it returns the action result without
an image; take a new `ui_snapshot` to inspect the change.

`ComputerUseTool.describeUiRef(ref)` (experimental) names the control a ref
points at in the latest snapshot — `Button "Beş" (e65)` — for a host that
shows a person the call before it runs; the activity line uses it too
(`6 desktop actions: Press Button "Bir" (e25) · …`).

## Batches

`{ "type": "batch", "actions": [...] }` runs up to `maxBatchActions` (20)
actions in order and ends with the result of the window it worked in. Every action is
checked first — capability, button, a coordinate on the screenshot — and a
batch with one bad action runs none of them. At run time it stops at the
first action that fails and reports which:

```text
Batch stopped at action 2 of 3; 1 not run.
1. Click left at (700, 300): done
2. Type "hello": failed — SendInput returned 0
3. Press ENTER: not run
Screenshot s5: 1568x656 pixels, …
```

When the window the batch acted on has had its controls read (`ui_snapshot`,
or the first window screenshot), and every step that ran was `ui_act`,
`ui_do`, `type_text` or `key`, the end is that window's controls as a diff
(`+`, `~`, `-` or `no change`) with no picture, and any window that opened
during the batch is named with its id. Otherwise, and always after a pixel
step, a `wait`, a failure, or when a screenshot id is given, it is a screenshot as
before. A step that fails its element check (`STALE_REF`, `AMBIGUOUS_TARGET`,
a control that cannot be found) stops the batch there; nothing after it runs.
If the window is gone when the batch ends, the text says the action closed it
(`windowClosed` in the data) and shows the display instead of failing the
screenshot.

A click, drag or scroll on a window screenshot first checks that the window is
still open, not minimized and the same size and place as when the picture was
taken. If not, nothing is sent and the step fails as not delivered (safe to
retry) with a request for a fresh look, since the coordinates would hit a
different control.

The description tells the model that every call costs a round trip and to
batch the steps it can already predict, but to end a batch at any step that
should bring up a new window and look before typing into it. On a Windows
host it says a shell command is the surest way to start a program: the Start
menu matches display names in the system language and turns an unmatched
`ENTER` into a web search in the browser (on a Turkish Windows a model typed
"Calculator" into Start and opened Bing in the operator's Edge). With
`uiTree`, the first screenshot's text points at `list_windows`, `ui_snapshot`
and `ui_act`.

## Application tiers

How far the tool works in a window depends on the kind of application, by
`WindowInfo.app` (case, a path and a trailing `.exe` ignored). The table is in
`computer-use.ts` (`appTier`).

| Kind | Examples | The tool may |
| --- | --- | --- |
| Browser | `chrome`, `msedge`, `firefox`, `brave`, `safari`, `chromium` | look only by default (`browserWindows: 'look'`): screenshots, zoom, tree reads, scroll, `focus_window`. With `browserWindows: 'act'`, or `'ask'` once a person allowed that window for the conversation through `askBrowserWindow` (the question carries `windowId`), a browser is worked like any other application (`ask` with no `askBrowserWindow` stays look only). The tool exposes `browserGrants()` and `revokeBrowserGrant(app)`. When `browserAttachedToWindow` reports the browser tool attached to that window, the action is declined with a pointer to the browser tool; otherwise an allowed window is acted in directly. A click, drag, `ui_act`, `ui_do`, `type_text` or a `key` that is not a page-moving key (`PAGE_UP`, `PAGE_DOWN`, `HOME`, `END`, arrows, `SPACE`) is refused until the window is allowed, with *<app> window <id> … No action ran*, and a look-only setting names itself. |
| Terminal or editor | `WindowsTerminal`, `konsole`, `Code`, `idea64`, `devenv`, `sublime_text` | look and click. `type_text`, `key` and a `set_value` are refused with a pointer to the shell tool (a command) or the edit tools (a file). |
| Anything else | `notepad`, `gnome-calculator` | everything the host offers. |

The names are a best-effort match on the reported process name or window class,
not a registry. The kind is read from the window a screenshot was taken of; a
call with no window of its own reads a fresh window list first, and a call it
cannot place goes on to the checks below. For a display
screenshot, typing and keys read the window in front first, as for terminals.
`deniedApps` stays the person's own list on top: it is checked first, so a
listed browser says it is off limits, and an application the table allows is
still refused when listed.

The description also tells the model to look at the screen before stating an
application's state and to prefer a connected tool or a command line to the screen when one does the job. The
terminal session's system prompt says a desktop browser window that is already
open is looked at only under `computerUse.browserWindows: look`; under `ask` (the default) or `act` it keeps the open window as the target after the browser tools load, acts there by computer use when the browser tool is not attached to that window, and says which route it used ([Computer use settings](../cli/computer-use-settings.md#browser-windows)).

## Nothing is typed into a terminal

With a host that lists windows, `type_text` and `key` read the window in
front first and refuse — before anything is sent — when it is a terminal
(`WindowsTerminal`, `conhost`, `cmd`, `powershell`, `pwsh`, `mintty`,
`wezterm`, `alacritty`, `kitty`, `iTerm2`, `Terminal`, `gnome-terminal`,
`konsole`, `xterm` and the like, by `WindowInfo.app`): that is usually the
terminal running the agent or one the user is typing in, and `ENTER` there
runs or sends whatever was typed. The read happens before the first keyboard
step of a call and again after any step other than typing that may have moved
focus, so a batch that focuses Notepad and types into it reads the front
once. In a real session a batch of `WIN+R`, `notepad`, `ENTER` ran while the
user's own terminal was in front and the Run dialog did not open: the letters
and the `ENTER` went into that terminal and submitted the half-written
message there. The model is told to bring the window it means to the front
first, or to use a shell for commands. A host without a window list cannot
say what is in front, and only the description's advice applies.

The screenshot is still taken when an earlier action changed the screen or
the failed one's outcome is unknown. A batch cannot contain `screenshot`,
`zoom`, `ui_snapshot` or another batch; all its coordinates refer to the screenshot current
when it starts (or `screenshot_id`). A cancelled turn stops the batch between
actions.

## Classification and presentation

`screenshot`, `zoom`, `cursor_position`, `wait`, `list_windows` and
`ui_snapshot` are read-only, as is a batch made only of them; anything else is
not. `mouse_click`, `mouse_drag`, `scroll`, `type_text`, `key` and `ui_act`
are destructive, and a batch is destructive when any of its actions is.
`mouse_move` and `focus_window` are neither.

The tool also declares which calls send the screen to the model provider
(`ToolDefinition.capturesScreen`): `screenshot`, `zoom`, `list_windows` and
`ui_snapshot`, and every action that returns a screenshot afterwards (all but
`cursor_position`, unless `screenshotAfterActions` is off). A tool mounted as
a diagnostic declares none.

## Sharing the screen: asked once per session

A screenshot changes nothing, so every rule that approves reads would let it
run unasked — and it is the one read that sends whatever is on the screen,
the operator's mail and chats included, to the model provider.
`createReviewHandler` takes a consent record, `screenConsent: { sessions }`,
and a `capturesScreen(name, input)` predicate (default: the tool's own
declaration, read from `registry`). With them, the first batch in a session
holding a call that captures the screen is put to a person as a
`ToolReviewRequest` with `screenConsent: true`, even when it only reads:

| Mode | First screen capture in a session | Later ones |
| --- | --- | --- |
| `prompt`, `accept-edits` | asked once | run as the reads they are |
| `plan` | asked once; refused when nobody can be asked | run; clicks and typing are still refused |
| `strict` | refused unless a rule allowed the call | refused unless a rule allowed the call |
| `auto` | not asked | not asked |

A yes adds the session id to `sessions` and also answers that batch: nobody
is asked twice for one batch. A no refuses the batch with
`SCREEN_CONSENT_DECLINED_FEEDBACK`; with no person to ask the batch is
refused with `SCREEN_CONSENT_UNATTENDED_REFUSAL`. A call a rule allowed is
never asked about — but the gate's read-only rule (`allowReadOnlyTools`) steps
aside for a call that captures the screen, so the first screenshot reaches the
policy instead of running unasked. Clicks, typing and `ui_act` keep being
reviewed as before.
The host keeps one record for as long as its sessions live, so a mode switch
keeps the answer and a new session is asked again.

A call is presented as one activity line (`Click left at (812, 403)`;
a batch as `3 desktop actions: Click left at (812, 403) · Type "…" · Press ENTER`).
A successful action's result row is hidden — the call row already says it —
while screenshots, zooms, window lists and failures stay visible.

## What a host shows a person

A host that draws computer work for a person (the Desktop application) reads three things from the tool, none of which change what the model is given:

- `ComputerUseToolOptions.onObservation` is told after each call that returned a screenshot: the picture made small (720 pixels on its longest edge), the screenshot id, the call's words, the application, and where a click landed as fractions of the picture. A throw in it is ignored.
- `ComputerUseTool.appOf(input)` is the application a call works on, before it runs: the window a `window_id` or a window screenshot names, the window under a click on a display screenshot (needs `listWindows`), or the window in front for keys and text. Undefined when the host cannot say. `ComputerUseTool.appsOf(input)` lists every application a call reaches, in order (a batch can act in several); `appOf` is its first.
- `ComputerUseTool.consequence(input)` is why a call should be put to a person even where its application was allowed: a key that closes or deletes (Alt+F4, Ctrl+Q, Ctrl+W, Delete and the like) or a control whose name or intent says delete, discard, don't save, send, submit, close or pay (English and Turkish). It reads the call's words, not the screen.

The first call that works in an application also carries `data.firstUseOf` and presents as "Using <application>", so a conversation lists the applications it used. The permission request of the ACP bridge carries `computer: { app, consequence }` on such a call (`AcpRequestPermissionParams`).

## Providers that cannot show the model a screenshot

The screenshot reaches the model only as an image in a tool result. A driver
that declares `supportsToolResultImages: false` (OpenAI Chat Completions,
Bedrock, OpenRouter, LM Studio, Ollama and the generic HTTP driver today)
would replace it with a line of text while every click reported success.
`computerUseUnavailableReason(provider)` returns why such a provider cannot
drive the tool, and passing that as `options.unavailableReason` mounts the
tool as a diagnostic: its description says why and every call is refused
without touching the host. An undeclared capability keeps the permissive
default.

The Codex (OpenAI Responses) driver sends tool-result images with
`detail: "high"` instead of `auto`, which could pick the 512-pixel `low`
view. `high` is accepted by every Responses model and keeps an image within
2048 px and 2 500 patches at its own size; `original` would too, but only
gpt-5.4 and later accept it. User attachments keep `auto`.

## In the namzu CLI

The interactive session checks its provider before it starts the desktop
host. With a provider that cannot carry tool-result images, `computer_use` is
mounted unavailable, the host is never initialised, and the session notices
say `Computer use is unavailable in this session: …`. The check reads the
first provider of the chain.

A reviewed `computer_use` call lists its actions one per line, in order, with
the text to be typed shown whole, the screenshot the coordinates belong to,
and for `ui_act` the control by the name its application gives it
(`Press Button "Beş" (e65)`, from `describeUiRef`); an action or field the
formatter does not know opens the exact view first.

In `prompt`, `accept-edits` and `plan` the first screen capture of a session
opens a box titled `Share your screen`: `namzu will see your screen and send
it to <provider> for this session: screenshots, the titles of open windows
and the controls of the windows it reads.` The answers are `Yes, share my
screen for this session` and `No, and tell Namzu what to do differently`;
there is no "allow all tools" on it, and an "allow all" given on another
prompt never settles it. The answer lasts until the session ends: a mode
switch keeps it, `/new`, `/clear` or `/model` (a new session or provider)
ask again. The box is the SDK's consent request; the record is kept by the
interactive session (`packages/cli/src/tui/agent.ts`).

## Applications put off limits

`options.deniedApps` is a list of application names the tool never acts in, compared as the
host's window list names them with case, surrounding spaces and a trailing `.exe` ignored. The check
runs in `execute`, before the host is touched, so it holds in every host and does not depend on the
model following a prompt. After reading a fresh window list it refuses a call whose window is a
listed application: a window id the call names, the window a screenshot was taken of, and, for a
click, key or text, the window under the point or the one in front. A look at the whole display is
not aimed at one application and is not refused; `list_windows` is not either. A `ui_snapshot` or a
`wait_for` on a control or text that names no window reads the window in front (or the one an earlier
tree read or a ref bound it to), so it is checked against that window. A window id the fresh list does
not contain is refused as unplaceable, and so is a call that names or reads a window when the list
could not be read. The refusal reads
`computer_use does not act in <app>: the person put it off limits. Nothing was done.` When the host
cannot list windows the tool cannot tell where an action would land, so while the list is not empty
it refuses every acting call (looks still work). Absent or empty, nothing changes.

The CLI fills it from `computerUse.deniedApps` ([Computer use settings](../cli/computer-use-settings.md)).

## Host action declarations

`ComputerUseCapabilities.supportedActions` optionally declares an exact action
subset. It refines the broad screenshot, mouse, keyboard and cursor flags;
it cannot enable a disabled broad capability. An absent subset preserves the
existing broad-flag interpretation for custom hosts, while an empty subset
means no action is available. `zoom` and `wait` follow `screenshot`, and
`batch` is offered when any action it may carry is.

`mouseClickButtons` and `mouseDragButtons` optionally restrict each gesture's
buttons separately. Empty button lists disable that gesture. Missing lists
leave button validation to the host. `maxClickCount` is the most clicks in a
row one `mouse_click` may make; absent means 1. Shipped adapters freeze their action lists
after probing; availability still depends on OS permissions and a live desktop.

The model schema is one flat object (no root `anyOf`, which some custom-tool
wires reject) listing only the available actions, with the batch items'
action list narrowed the same way. The runtime schema still understands every
action, so an unsupported call receives a capability error. A wholly
unavailable host retains the general schema for diagnostic calls, avoiding an
invalid empty enum on provider transports, and refuses all execution.

| Adapter | Action limits |
| --- | --- |
| Windows / WSL | Screenshot, cursor, move, click, drag, scroll, text and keys, every button. With the cua-driver backend a click may be a double or triple click (`maxClickCount: 3`, left button) and a window scrolls in the background. With the cua-driver backend also `windows` (list and focus) and `uiTree` (UI Automation); no region capture. |
| X11 | Screenshot depends on maim; input and cursor depend on xdotool. |
| Wayland | Screenshot depends on grim; mouse actions on ydotool; keyboard on wtype or ydotool. Cursor position is unavailable. Daemon permissions are checked by the underlying operation, not established by binary detection. |
| macOS | Screenshot (main display, physical pixels) and keyboard use system tools. Move, drag and cursor require cliclick; scroll is unavailable without the helper app. Without cliclick only left clicks are supported; with it left/right clicks are supported. Drag supports only the left button. Pointer coordinates are converted from the capture's pixels to points at the adapter, so a Retina click lands where the screenshot showed. With the helper app built (see [The macOS helper](computer-use-host.md#the-macos-helper-windows-the-controls-tree-and-scroll)): windows, window capture and window input, the controls tree and `ui_act`, and scroll. |

macOS middle-click and non-left drag requests are refused even when the adapter
is invoked directly. They must never become a triple click or a left drag. The
[cliclick command reference](https://github.com/BlueM/cliclick#usage) distinguishes
right click, triple click and drag gestures; `tc` is not a middle-click command.

## Windows

`@namzu/computer-use` drives the Windows desktop — natively or from WSL —
through a pinned build of cua-driver (MIT, `github.com/trycua/cua`), one
process for the host's lifetime, and falls back to one `powershell.exe` per
action when that build cannot be downloaded, verified or started. The
package README has the download, the environment it runs with, the
`NAMZU_CUA_DRIVER` switch and the measured latencies. Both backends work in
physical pixels: cua-driver is DPI aware, and the PowerShell scripts make
their process per-monitor DPI aware before reading a bound or moving the
pointer.

What each backend declares:

| Backend | Actions | `windows` | `regionCapture` | `uiTree` | Buttons |
| --- | --- | --- | --- | --- | --- |
| cua-driver | all eight | `true` | `false` | `true` | left, right, middle for click and drag |
| PowerShell | all eight | absent | absent | absent | not declared (all three work) |

The UI tree comes from cua-driver's `get_window_state` (a UI Automation walk
of one window, at most 1 500 controls, no screenshot): its structured records
for the controls it can act on, and its indented text for everything else, so
a calculator's expression line and a status bar's text are in the tree too.
A control's ref is cua-driver's element token, which names its snapshot; the
adapter keeps only the latest snapshot's. `invoke`, `toggle`, `select`,
`expand` and `collapse` go through cua-driver's `click` on the token — UI
Automation's Invoke in the background, with no pointer move and no change of
foreground; `set_value` through `set_value`. A field that reports no settable
value (a plain-text editor control) takes its text by window message instead
(see [the foreground ladder](foreground-ladder.md#text-sent-to-a-classic-edit-control)):
read back with the control's own text, and `not_delivered` with a reason when
the program has higher rights. The adapter never types into it through the
driver as a fallback, since the driver's report of that typing is not
trustworthy. `focus` and `scroll_into_view` are not offered.

The driver reports its effect as unverifiable for nearly every background
action, including ones that did nothing, so the adapter reads the control
back instead. After `set_value`, `toggle` or `select` it reads the window
again, finds the control by its evidence (automation id when unique, else
role, name and position among equals) and compares: a field that now holds
the value is verified; a field that still holds its old value after the driver
said ok is first tried with the keyboard in the foreground (the control is
focused, the option typed and confirmed, through the ladder, then read back),
and is `not_delivered` only when that does not change it either, with the
advice to use the browser tool (a web page's drop-down list is the known case); a
toggle whose state flipped is verified, and one that did not is
`delivered_unverified`. A `select` on a list or tree row that is also
invokable (a file row) is made through the row's selection pattern, never by a
click, because the driver's click on such a row invokes it and opens the item:
the row is found again in the window by role, name, automation id and place, selected,
and verified by reading it back as selected (`The row is selected; it was not
opened.`). Where the pattern cannot be reached (the helper is not running, the
row is gone, two rows match, the row has no selection pattern) nothing is sent
and the result is `not_delivered`, `retrySafety: safe`, saying that a click would
open the row. The read-back gives every other ref of that window the new token of its
control, so refs stay valid; a ref whose control is gone fails as
`not_delivered` with `STALE_REF`. `invoke`, `expand` and `collapse` are
`delivered_unverified`: the model looks.

Every cua-driver input goes to its desktop scope — real input at screen
coordinates. A click there first brings the window under the point to the
front; when Windows refuses, nothing is clicked and the call fails. After a
click cua-driver also checks that the clicked window's process is still in
front, and a click that closed its own window (a dialog's "Don't Save")
fails that check although it happened; the adapter reports such a click as
`delivered_unverified` / `unsafe` (sent, another window in front), neither done
nor failed, so the model looks before it clicks again. Window-scoped type and
key calls whose answer carries a `delivery_failed` escalation are reported the
same way, and a `background_unavailable`, occluded or blocked-by-higher-rights
refusal is `not_delivered` with what to do next.

### Verifying a new cua-driver build

Changing the pinned build means changing the four hashes in
`packages/computer-use/src/adapters/cua-driver/provision.ts` and repeating,
on a real Windows desktop, what was done for 0.28.2 on 2026-09-24 (Windows 10
22H2 from WSL2, one 3440x1440 display at 100 %), acting only on Notepad
windows opened for the purpose:

1. Capture: 3440x1440 PNG, `display` `{ id: 'primary', x: 0, y: 0, scaleFactor: 1 }`.
2. Move to three physical points and read the cursor back: exact each time,
   and the same from a separately started DPI-aware `GetCursorPos`.
3. With another Notepad in front, click the pixel centre of the first one's
   title bar, found in the capture (rows 151–180, centre (3010, 165)):
   `GetForegroundWindow` is that Notepad.
4. Type `Merhaba dünya ığüşöçİ` into it and read the edit control back with
   `WM_GETTEXT`: identical bytes. The key `/` arrives as `/`.
5. `listWindows()` lists it; `focusWindow(id)` from another application in
   front returns `{ ok: true }` and `GetForegroundWindow` agrees.
6. Close it with Alt+F4 and click "Don't Save", found in a capture of the
   dialog: the process exits, no `cua-driver.exe` stays running, and the
   Windows user profile has no `.cua-driver` directory afterwards.
7. Open Calculator and `uiSnapshot` its window: the buttons carry refs, the
   expression and result lines are in the tree. Invoke 1, 2, 5, ×, 8, = by
   ref (about 90 ms for the six, the window never brought to the front) and
   snapshot again: the result reads `1,000`; a ref from the first snapshot is
   refused as stale. Invoke its Close button by ref: the process exits.
8. In a fresh Notepad, `set_value` the editor to `Merhaba dünya ığüşöç İĞ`:
   `set_value` reports no ValuePattern, the adapter sends the text to the edit
   control by window message and reads it back, and the next snapshot's value
   is identical.

These declarations do not add browser element references, remote desktop
allocation or human-control handover. Those remain separate capabilities in
the [framework audit](framework-gap-audit.md).
