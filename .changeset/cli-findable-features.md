---
'@namzu/cli': minor
---

Features that stay off are now easy to find and turn on. The model can ask you to turn on computer use: while it is off and you can answer, it has a `request_computer_use` tool that shows one question, "Turn on computer use?", and only your yes writes `computerUse.enabled: true` into your own config file (a managed file that holds it off still wins, a no is remembered for the conversation, and `exec`, scheduled runs and Pals never get the tool). Settings and `/config` gain a "Start in hypermode" row (off, same as before), and the rows for the decision model, automatic model choice and the model's own notifications say what is needed to set each up. Nothing changes for you unless you answer yes: every default stays as it was.
