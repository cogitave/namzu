---
'@namzu/cli': minor
---

Two opt-in terminal display settings, both off unless you set them in your own config. `tui.maxProseWidth` (a whole number, at least 40) wraps paragraphs, headings, lists and quotes to at most that many columns on a wide terminal, in the transcript and in the fullscreen view; tables and code blocks keep the full width. `tui.terminalProgressBar: true` shows the terminal's own progress indicator (OSC 9;4) while a reply runs and clears it afterwards. Nothing changes for anyone who does not set them; project config files cannot set either.
