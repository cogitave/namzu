---
"@namzu/cli": patch
---

Reject unknown options and positional arguments in `namzu history` with exit status 64 so a misspelled `--session` cannot print the latest conversation.
