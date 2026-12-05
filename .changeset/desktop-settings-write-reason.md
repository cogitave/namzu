---
'@namzu/cli': patch
---

When a setting cannot be saved on Windows (for example the "Turn on computer use?" card), Namzu now says why and what to do instead of "Run with --debug for details": it asks Windows again when it did not answer, waits out a file another program is holding, clears a read-only mark once, and names access it cannot remove together with the way out (an administrator, or `NAMZU_HOME` inside your own profile).
