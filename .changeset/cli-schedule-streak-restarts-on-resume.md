---
'@namzu/cli': patch
---

A scheduled job that was paused for failing several runs in a row, and that you then resume, no longer pauses again at its next failure. The count of failures in a row now starts over from zero whenever you resume, edit or confirm the job (in the terminal, the TUI, a conversation or the Desktop app), so the job needs a whole new streak of `--pause-after-failures` failures to pause itself again. Before, the old failures stayed in the count and one more failure was enough, so a resumed job could stop after a single run. Nothing to change on your side: a job you resumed before this release starts from zero the next time you resume, edit or confirm it, and its history and lifetime failure total are untouched.
