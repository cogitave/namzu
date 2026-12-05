---
'@namzu/cli': patch
---

A conversation name chosen while its reply is running is now kept on disk as well, so closing Namzu before the reply ends no longer loses it: it is written when the reply ends, when the conversation closes, or at the next start.
