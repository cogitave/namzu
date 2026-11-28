---
"@namzu/cli": minor
"@namzu/computer-use": minor
---

A setting you turned on is no longer ignored because a run is in the background. `computerUse.enabled: true` now mounts the computer tool in `namzu exec`, `namzu -p`, `exec --json`, `namzu drain`, scheduled runs and a plain `namzu acp` client, as the terminal and Desktop already did. With the setting off (the default) nothing changes: no tool, no tokens. A run with nobody to ask never waits and never approves by itself: the permission mode and your rules decide each call, a screen question is refused at once with a plain reason that says it needs a person and to run it in the terminal app, and browser windows stay look-only. A scheduled run still obeys its job's own tool policy on top. `--bare` leaves computer use out.

`namzu drain` and scheduled runs now run your saved hooks (drain did not before; scheduled runs already did) and take the settings they used to drop: `workflow`, `effort`, `outputStyle`, `closingSummary`, `attribution`, `decision`, `codeAnalysis`, `permissionSettings`, `toolResultScreens`, `learningObservations`, `disableMcpSkills`, `disableSkillShellExecution`, `additionalDirectories` (drain) and the computer-use app list. To keep the old behaviour of the hooks, set `disableAllHooks` (or `hooksManagedOnly`); to keep any other setting out of those runs, unset it in the file they read. A scheduled run keeps its job's own `limits`, `sandbox`, `web` and `additionalDirectories`; `drain` keeps `handBack` off.

New flag `--browser` for `namzu exec`, `namzu -p` and `exec --json`: it mounts the browser tools for that one run, headless, behind your `browser.sites` rules; a sign-in page is not put to anyone and a site the rules would ask about is refused. It is off otherwise: the saved `browser` setting is not read as a reason to start a browser in a script.

The start line says what computer use really is: `computer-use off`, `on`, `unavailable (<reason>)` or `not in this run (<why>)`, where it used to say `no` for all of them. Anything that reads that line by the word `no` should read `off` or `not in this run`. The Desktop host now reads browser windows and the image-generation switch on every turn, so a change in Settings applies at once, not at the next conversation.

`@namzu/computer-use`: a foreground approver may answer `{ kind: 'refused', reason }`, which stops the burst at once with that reason instead of parking; the new answer is additive, an approver that returns the old three strings behaves as before.
