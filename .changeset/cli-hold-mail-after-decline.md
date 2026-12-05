---
"@namzu/cli": patch
---

Keep messages from other terminals queued when declining a tool approval ends the turn. The messages are delivered when you send another instruction in that terminal. If you approve and the turn continues, it takes the messages at its next request boundary.
