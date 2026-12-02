---
'@namzu/desktop': patch
---

Asking for the sizes of a conversation's output files while the conversation is not open in the host (a window closing, or a conversation not loaded yet) no longer logs `Open this conversation first.` as an error in the app's own log. It answers with no sizes, and the window asks again when the conversation's file list changes. A conversation that was removed still refuses.

Clicking a project's row twice before its new conversation has been made no longer leaves a second empty conversation: the clicks share the one being made.
