---
'@namzu/cli': minor
---

A question the model asks you is always one card now, and a long answer typed under `Other…` is no longer cut off at the right edge: the text wraps under its number, the cursor moves with `←` and `→` (and `Ctrl+A`, `Ctrl+E`, `Ctrl+D`, `Ctrl+W`), and a pasted answer is inserted where the cursor stands. A single choice has a new `Chat about this` row that answers nothing and tells the model you want to talk the question over first; it is offered only for questions the model asked. After you answer, the conversation shows one block (`Answered Namzu's questions:` and a `question → answer` row for each) instead of an extra `Answered "…"` row beside the call's own result. Nothing to change: the `Something else…` label is now `Other…`, and a single question that used to open a separate chooser and a one-line text prompt now opens the card.
