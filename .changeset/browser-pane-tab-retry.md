---
'@namzu/browser': patch
---

The Browser tool no longer fails with "The browser pane does not let the agent open tabs" when the pane's tab was only briefly unavailable (for example while the person held it). The tab is taken up again when a page is asked for, and when it cannot be used the message says why. Nothing a caller does has to change.
