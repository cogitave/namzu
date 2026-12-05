---
"@namzu/sandbox": patch
---

Fix host requirements in the sandbox test suite so macOS skips cases that require Linux guest facilities or unavailable loopback aliases. Use the running Node executable for the API timeout test's successful command.
