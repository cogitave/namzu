---
'@namzu/sdk': patch
---

A copy or move into a directory now names the file it writes there, not only the directory. `shellPathAccess` reports that file — the target directory joined to each source's base name — as a further write use marked `ShellPathUse.candidate`, so a `deny` rule or a protected name that matches the file is no longer bypassed by naming the directory instead: `cp .envrc work/` is judged by `work/.envrc`, and `cp -t skills SKILL.md` by `skills/SKILL.md`. Only the spellings that say "directory" on their own are followed: the value of `-t`/`--target-directory` (in every spelling GNU accepts) and a destination written with a trailing slash or a final `.`/`..`. The path is derived, never read from the disk, so a caller checks it as a write without treating its absence as proof that nothing was written; a source whose base name is decided at run time names no file, and a destination that spells a file derives nothing, leaving an ordinary `cp a.txt b.txt` unchanged.
