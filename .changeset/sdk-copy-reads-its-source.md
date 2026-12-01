---
'@namzu/sdk': patch
---

`shellPathAccess` now reports the file `cp` copies as a read and only the place it puts the copy as a write. A `deny` or protected-path rule that covers the source — an edit rule on `notes.txt`, say — no longer refuses `cp notes.txt backup.txt`, because nothing about `notes.txt` changes; the destination is still a write, whether it is the last operand, the value of `-t`/`--target-directory`, or attached to them (`-tDIR`). `mv` is unchanged: it removes its sources, so every operand stays a write. A `cp` that links to its source (`-l`, `--link`, `-s`, `--symbolic-link`, alone or in a cluster such as `-al`) keeps the source a write, as before, because an edit through the link changes the source; `--reflink` is an ordinary copy. The target directory is read in every spelling GNU accepts, including unique abbreviations such as `--target=DIR` and `--target-dir DIR`.
