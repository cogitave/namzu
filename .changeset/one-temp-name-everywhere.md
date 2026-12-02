---
'@namzu/sdk': minor
'@namzu/sandbox': patch
'@namzu/desktop': patch
'@namzu/cli': patch
---

`@namzu/sdk` now exports `temporaryPathFor(path)`, the scratch name a write-then-rename uses (pid, a counter and random bytes, in the same folder as `path`). Hook-module store writes, Desktop's model-list and engine-update caches, and the sandbox's restart marker and image record used the process id alone, so two writes in one process shared one scratch file and one rename could fail or publish half a write; they now use it, as do six more CLI stores that built their own name. Nothing to do on upgrade.
