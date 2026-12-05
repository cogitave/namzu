---
"@namzu/sdk": patch
---

Sandboxed commands on macOS can use `mktemp` and other tools that rely on `TMPDIR`. Seatbelt gives each sandbox a writable temporary directory and removes it at teardown. Linux bwrap commands default to their private `/tmp`.
