---
'@namzu/desktop': patch
---

A freshly installed Desktop with nobody signed in no longer shows "Couldn’t load your Pals. Retry" in the sidebar. The cause was the engine (fixed in `@namzu/cli`), and Desktop no longer files a storage or permission fault of the engine's own folders under `authentication-failed` (it is recorded as `storage-permission-denied`, and still shown). A real sign-in refusal of the Pal list or the scheduled job list reads as an empty list and is not logged as a failure; a network, engine or storage fault is shown.
