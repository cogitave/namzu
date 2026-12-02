---
'@namzu/cli': patch
---

Files the CLI writes by write-then-rename now take their scratch name from one helper, so two writers of the same file, in one process or in two, no longer share a scratch file. Several stores named it with the process id alone, which two writes in one process could collide on. Scratch files are still in the same folder as the file they replace. Nothing to do on upgrade.
