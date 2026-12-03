---
'@namzu/desktop': patch
---

A window opened or split right after the start no longer stops with a React error ("Maximum update depth exceeded"). The conversation listing kept answering with a new, identical catalogue while it waited for the first project's list, so the page rendered again without end.
