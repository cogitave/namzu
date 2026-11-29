---
"@namzu/cli": minor
---

A `deny` rule under `read` (a path, `**`, or the whole tool) now also refuses `edit` and `write` on the same path, new files included, and outranks any `edit` or `write` allow in the same table. A config that denies reading a file but still writes it will start being refused; to keep writing while blocking reads there is no longer a way, so deny `edit` alone if you only meant to stop changes. `allow` and `ask` under `read` are unchanged, and a deny under `edit` still permits reading. New: `--permission-mode`, `/permissions` and `permissions.defaultMode` (not agent files or plugin manifests) also accept `default`, `acceptEdits`, `bypassPermissions` and `dontAsk` (the last means `strict`); the existing names work as before.
