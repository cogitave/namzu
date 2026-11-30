---
"@namzu/cli": minor
---

Each event a monitor delivers now shows as a dim row in the transcript (`Monitor event: ready on 8765 · <what it watches>`), before the turn it starts; the `Monitor(...)` row counts the events so far, and a long run is folded into one row. A turn that only started a monitor or a background command no longer ends with the line that a command may have changed files. `exec`, `exec --json` and ACP now hear a background command that ended: it is reported once, in a notice that says how long it ran and where its output is (a command still running is not waited for, and a stop you asked for does not start a turn). The messages recorded for these carry the job ids in the session log.
