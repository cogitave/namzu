---
'@namzu/cli': patch
---

Conversation titles are made from what the person typed in both the terminal and Desktop, so an attached file's wrapper no longer reaches the title model. Desktop now asks again on later messages while a conversation has no title, as the terminal does, and a greeting keeps the first words as its name. `/rename` with no name asks the small model to name the conversation from what was said so far; it opens the editor as before when there is no small model or nothing to name yet.
