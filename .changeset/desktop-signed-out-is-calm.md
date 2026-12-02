---
'@namzu/desktop': patch
---

A freshly installed Desktop with nobody signed in no longer shows "Couldn’t load your Pals. Retry" in the sidebar: a sign-in refusal of the Pal list or the scheduled job list reads as an empty list, and is not logged as a failure. A network or engine fault is still shown.
