---
'@namzu/cli': minor
---

Two terminal display settings. `tui.maxProseWidth` is off unless you set it; the progress bar is on by default only in Windows Terminal, ConEmu, iTerm2 and Ghostty (not under tmux or screen) and `false` turns it off. `tui.maxProseWidth` (a whole number, at least 40) wraps paragraphs, headings, lists and quotes to at most that many columns on a wide terminal, in the transcript and in the fullscreen view; tables and code blocks keep the full width. `tui.terminalProgressBar` shows the terminal's own progress indicator (OSC 9;4) while a reply runs and clears it afterwards. Nothing changes in other terminals; project config files cannot set either.
