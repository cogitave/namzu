---
"@namzu/cli": patch
---

Restore execute permissions for macOS PTY fallback helpers when loading the binding. The update start check now uses the interactive terminal binding and verifies that it can start a process.
