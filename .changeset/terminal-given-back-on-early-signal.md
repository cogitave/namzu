---
'@namzu/cli': patch
---

A SIGTERM, SIGHUP or SIGINT that reaches the TUI in its first moments no longer leaves the terminal reporting the pointer (clicks and mouse movement typed into the shell afterwards). The terminal's modes are now handed back in the signal's own cleanup, not only after the screen's start-up hold on the checkout has finished. Nothing to change on your side.
