---
'@namzu/cli': major
---

Terminal notices and the terminal progress bar are on by default. With `tui.notifications` unset, Namzu now writes a terminal notice when a reply finishes, when it waits for your approval (only after six quiet seconds) and when a finished turn has waited a minute for your message; before, an unset setting sent nothing. The notice carries no conversation text, and the model's own `push_notification` notice stays off until the list names `agent-message`. With `tui.terminalProgressBar` unset, the progress bar now shows in every interactive terminal except under tmux or screen and on a dumb terminal; before, it showed only in Windows Terminal, ConEmu, iTerm2 and Ghostty. To keep the old behaviour, set `tui.notifications: false` and `tui.terminalProgressBar: false` in your config (or `namzu config set tui.notifications off`).
