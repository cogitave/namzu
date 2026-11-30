---
'@namzu/cli': patch
---

Saving a permission answer no longer fails with "changed while this was being saved" when several Namzu processes save in the same folder at once. A writer that found the folder's lock released a moment later could remove a lock another writer had just taken, so two writers saved together and one was refused. Nothing to change on your side.
