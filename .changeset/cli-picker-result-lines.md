---
"@namzu/cli": major
---

Choosing hypermode again in the `/effort` picker now keeps it on instead of turning it off, and the lines Namzu writes after a pick are shorter and say which command they answer.

In the picker, Tab flips hypermode without closing it, Enter on a level saves that level together with the state you left the row in, and Enter on the hypermode row means on (it stays on if it already was). To turn hypermode off, press Tab then Enter, type `/hypermode off`, or type `/effort <level> hypermode off`. **Breaking: a bare `/hypermode` used to toggle; it now turns hypermode on and never off.** If a script of yours typed `/hypermode` to turn it off, type `/hypermode off`.

Every effort, hypermode, model, fast-mode and setting pick now writes the command and one result row under it, for example `Hypermode on (this conversation): workflows on every substantial task. Effort stays high.`, `Set effort level to high (this conversation): ...`, `Set model to <model> for this conversation`, `Fast mode on · billed at 2.5 times the standard rate` and `Set Show tips to off`. A level and hypermode changed together are one row. The footer shows `hypermode` after the effort while it is on.
