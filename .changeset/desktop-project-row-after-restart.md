---
'@namzu/desktop': patch
---

Clicking a project's name in the sidebar right after the app starts no longer leaves a second empty conversation behind. The row is drawn a moment before the project's conversations are listed, and a click in that moment did not see the empty conversation kept from before the restart and made a new one; the click now waits for the list and reuses it.
