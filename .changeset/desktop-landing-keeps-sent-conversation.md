---
'@namzu/desktop': patch
---

A message sent right after trusting a new project no longer ends up behind an empty conversation. The message box was usable while the project's first conversation was being made, so a message sent in that moment started its own conversation and the app then switched to the empty one, leaving a permission card the agent asked for in a tab nobody was looking at while the agent waited. The message box now stays disabled until the first conversation is in front.
