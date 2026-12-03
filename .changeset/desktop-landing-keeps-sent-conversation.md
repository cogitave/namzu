---
'@namzu/desktop': patch
---

A message sent right after trusting a new project no longer ends up behind an empty conversation. The message box is usable while the project's first conversation is being made, and when the message was sent in that moment the app then switched to the empty one, so a permission card the agent asked for sat in a tab nobody was looking at and the agent waited for an answer that was never seen. The conversation you started now stays in front.
